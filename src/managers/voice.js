const log = require('../../logger');
const { accountPrefix } = require('../utils');

const VOICE_CHANNEL_TYPES = new Set([2, 13, 'GUILD_VOICE', 'GUILD_STAGE_VOICE']);
const VOICE_DISCONNECTED = 4;

// True bila watchdog harus join ulang: akun masih menginginkan VC tetapi
// koneksinya hilang / disconnected.
const shouldRejoinVoice = (state, connection) => {
    if (!state.voiceWantedChannelId) return false;
    if (!state.client?.isReady?.()) return false;
    if (!connection) return true;
    const status = connection.status ?? connection.state?.status;
    if (status === undefined || status === null) return true;
    return status === VOICE_DISCONNECTED || status === 'disconnected' || status === 'destroyed';
};

module.exports = (state, configManager) => ({
    getSettings() {
        const voice = state.config.settings?.voice || {};
        return {
            enabled: voice.enabled === true,
            channelId: voice.channelId ? String(voice.channelId).trim() : '',
            selfMute: voice.selfMute !== false,
            selfDeaf: voice.selfDeaf === true
        };
    },

    ensureConfig() {
        state.config.settings = state.config.settings || {};
        state.config.settings.voice = state.config.settings.voice || { enabled: false, channelId: '', selfMute: true, selfDeaf: false };
        if (state.config.settings.voice.selfMute === undefined) state.config.settings.voice.selfMute = true;
        if (state.config.settings.voice.selfDeaf === undefined) state.config.settings.voice.selfDeaf = false;
        return state.config.settings.voice;
    },

    buildJoinOptions() {
        const { selfMute, selfDeaf } = this.getSettings();
        return { selfMute, selfDeaf };
    },

    isVoiceChannel(channel) {
        return !!channel && VOICE_CHANNEL_TYPES.has(channel.type) && !!channel.guild;
    },

    async resolveVoiceChannel(channelId) {
        if (!channelId) return null;

        let voiceChannel = state.client?.channels?.cache?.get(channelId) || null;
        if (!voiceChannel && state.client?.channels?.fetch) {
            try {
                voiceChannel = await state.client.channels.fetch(channelId);
            } catch (err) {
                log.warn(`${accountPrefix(state)}⚠️ Gagal fetch Voice Channel ${channelId}: ${err.message}`);
            }
        }

        return this.isVoiceChannel(voiceChannel) ? voiceChannel : null;
    },

    currentConnection() {
        return state.voiceConnection || state.client?.voice?.connection || null;
    },

    async join(channelId, options = {}) {
        const targetChannelId = channelId ? String(channelId).trim() : '';
        const { persist = false, source = 'manual' } = options;

        if (!state.client?.isReady()) {
            log.warn(`${accountPrefix(state)}⚠️ Client belum ready, join VC dibatalkan.`);
            return null;
        }

        const voiceChannel = await this.resolveVoiceChannel(targetChannelId);
        if (!voiceChannel) {
            log.error(`${accountPrefix(state)}❌ Voice Channel tidak ditemukan atau ID salah!`);
            return null;
        }

        const existingConnection = this.currentConnection();
        const existingAlive = existingConnection && Number(existingConnection.status) !== VOICE_DISCONNECTED;
        if (existingConnection && existingAlive && state.lastVoiceChannelId === voiceChannel.id) {
            state.voiceConnection = existingConnection;
            state.voiceWantedChannelId = voiceChannel.id;
            state.voiceWantedGuildId = voiceChannel.guild.id;
            this.startVoiceWatchdog();
            return { connection: existingConnection, voiceChannel };
        }
        if (existingConnection) {
            try { existingConnection.disconnect(); } catch (_) { }
        }

        let connection;
        try {
            connection = await state.client.voice.joinChannel(voiceChannel, this.buildJoinOptions());
        } catch (error) {
            log.error(`${accountPrefix(state)}❌ Gagal join VC: ${error?.message || error}`);
            return null;
        }
        state.voiceConnection = connection;
        connection.on('disconnect', () => {
            log.warn(`${accountPrefix(state)}🔊 Voice terputus.`);
        });
        connection.on('error', error => {
            log.warn(`${accountPrefix(state)}🔊 Voice error: ${error?.message || error}`);
        });
        connection.on('failed', reason => {
            log.warn(`${accountPrefix(state)}🔊 Voice gagal: ${reason?.message || reason}`);
        });

        state.lastVoiceChannelId = voiceChannel.id;
        state.lastVoiceGuildId = voiceChannel.guild.id;
        // Target untuk watchdog: kalau koneksi putus diam-diam, join ulang.
        state.voiceWantedChannelId = voiceChannel.id;
        state.voiceWantedGuildId = voiceChannel.guild.id;
        this.startVoiceWatchdog();

        if (persist) {
            const voiceConfig = this.ensureConfig();
            voiceConfig.channelId = voiceChannel.id;
            configManager.save();
        }

        log.success(`${accountPrefix(state)}🔊 Berhasil join VC (${source}): ${voiceChannel.name}`);
        return { connection, voiceChannel };
    },

    async joinConfigured(source = 'auto') {
        const { enabled, channelId } = this.getSettings();
        if (!enabled) {
            return null;
        }

        if (!channelId) {
            log.warn(`${accountPrefix(state)}⚠️ Auto Join VC aktif, tapi Voice Channel ID belum diatur.`);
            return null;
        }

        return this.join(channelId, { persist: false, source });
    },

    // Koneksi voice bisa putus diam-diam (tanpa vleave). Watchdog ini join ulang
    // ke channel terakhir yang diminta selama akun masih menginginkannya.
    startVoiceWatchdog() {
        if (state.voiceWatchdog) return;
        state.voiceWatchdog = setInterval(() => {
            if (!state.voiceWantedChannelId || !state.client?.isReady()) return;
            const connection = this.currentConnection();
            if (!shouldRejoinVoice(state, connection)) return;
            log.warn(`${accountPrefix(state)}🔊 Koneksi voice terputus; mencoba join ulang...`);
            this.join(state.voiceWantedChannelId, { persist: false, source: 'watchdog' })
                .catch(error => log.error(`${accountPrefix(state)}Gagal join ulang VC: ${error.message}`));
        }, 30000);
        if (typeof state.voiceWatchdog.unref === 'function') state.voiceWatchdog.unref();
    },

    stopVoiceWatchdog() {
        if (state.voiceWatchdog) clearInterval(state.voiceWatchdog);
        state.voiceWatchdog = null;
        state.voiceWantedChannelId = null;
        state.voiceWantedGuildId = null;
    },

    rejoinWanted() {
        if (!state.voiceWantedChannelId) return null;
        return this.join(state.voiceWantedChannelId, { persist: false, source: 'reconnect' });
    },

    leave() {
        const connection = this.currentConnection();
        if (!connection) return false;
        try { connection.disconnect(); } catch (_) { }
        state.voiceConnection = null;
        state.lastVoiceChannelId = null;
        state.lastVoiceGuildId = null;
        state.voiceWantedChannelId = null;
        state.voiceWantedGuildId = null;
        return true;
    },

    // vleave bisa dikirim dari DM / guild lain; cukup putuskan koneksi akun ini.
    leaveCurrent() {
        return this.leave();
    },

    leaveAllCachedGuilds() {
        return this.leave() ? 1 : 0;
    }
});

module.exports.shouldRejoinVoice = shouldRejoinVoice;
