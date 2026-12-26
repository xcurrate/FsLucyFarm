const CONSTANTS = require('../constants');
const log = require('../../logger');
const { accountPrefix, looksLikeLucyReply } = require('../utils');
const statsService = require('../services/stats');

// Lucy sering mengirim teks di Components V2 (type 10), bukan di `content`.
const collectComponentTexts = (node, output = []) => {
    if (!node || typeof node !== 'object') return output;
    if (node.type === 10 && typeof node.content === 'string') output.push(node.content);
    for (const value of (Array.isArray(node) ? node : Object.values(node))) {
        collectComponentTexts(value, output);
    }
    return output;
};

const RECOVERY_PROBE_INTERVAL_MS = 10 * 60 * 1000;

module.exports = (state, configManager, loopManager) => {
    const clearRecoveryProbe = () => {
        if (state.emergencyRecoveryTimer) {
            clearInterval(state.emergencyRecoveryTimer);
            state.emergencyRecoveryTimer = null;
        }
        if (state.emergencyRecoveryFirstProbe) {
            clearTimeout(state.emergencyRecoveryFirstProbe);
            state.emergencyRecoveryFirstProbe = null;
        }
        if (state.emergencyRecoveryListener && state.emergencyRecoveryClient) {
            state.emergencyRecoveryClient.removeListener('messageCreate', state.emergencyRecoveryListener);
            if (state.emergencyRecoveryUpdateListener) {
                state.emergencyRecoveryClient.removeListener('messageUpdate', state.emergencyRecoveryUpdateListener);
            }
        }
        state.emergencyRecoveryListener = null;
        state.emergencyRecoveryUpdateListener = null;
        state.emergencyRecoveryClient = null;
        state.emergencyRecoveryPending = null;
    };

    const getOwnServerUsername = (msg) => {
        const me = msg.guild?.members?.me
            || msg.guild?.members?.cache?.get(state.client?.user?.id);
        const memberName = me?.displayName || me?.nickname;
        const user = state.client?.user;
        const configuredName = state.config?.settings?.gems?.accountName
            || state.config?.settings?.accountName;
        return [...new Set([memberName, state.ownServerDisplayName, user?.globalName, user?.displayName, user?.username, user?.tag, state.accountUsername, configuredName]
            .map(value => String(value || '').trim().toLowerCase())
            .filter(Boolean))];
    };

    const messageText = (msg) => {
        const parts = [msg.content || '', ...collectComponentTexts(msg.components || [])];
        for (const embed of msg.embeds || []) {
            parts.push(embed.author?.name || '', embed.title || '', embed.description || '', embed.footer?.text || '');
            for (const field of embed.fields || []) parts.push(field.name || '', field.value || '');
        }
        return parts.join('\n').toLowerCase();
    };

    const extractReplyName = (text) => {
        const value = String(text || '');
        const pipe = value.match(/\*\*[^*\n]*\|\s*([^*\n]+?)\*\*/);
        if (pipe && pipe[1]) return pipe[1].trim();
        const inv = value.match(/inventaris\s+([^\s*]+)/i);
        if (inv && inv[1]) return inv[1].trim();
        return '';
    };

    const resumeAfterRecovery = () => {
        state.emergencyRecoveryActive = false;
        clearRecoveryProbe();
        state.config.botStatus.paused = false;
        state.config.botStatus.running = true;
        statsService.syncBotUptime(state);
        configManager.save();
        log.success(`${accountPrefix(state)}✅ Respons linv Lucy cocok dengan username akun; melanjutkan sesi yang terkena emergency pause.`);
        if (loopManager && typeof loopManager.startAll === 'function') loopManager.startAll();
    };

    const sendRecoveryProbe = async () => {
        if (!state.emergencyRecoveryActive) return;
        if (!state.client?.isReady()) {
            log.warn(`${accountPrefix(state)}⏳ Recovery check linv ditunda: client Discord belum siap.`);
            return;
        }

        const channelId = String(state.lastLucyCommandChannelId || '').trim();
        const channel = channelId ? state.client.channels.cache.get(channelId) : null;
        if (!channel || typeof channel.send !== 'function') {
            log.warn(`${accountPrefix(state)}⚠️ Recovery check linv dilewati: channel aktif tidak tersedia.`);
            return;
        }

        try {
            state.emergencyRecoveryPending = {
                channelId: channel.id,
                requestedAt: Date.now()
            };
            state.emergencyRecoveryMismatchLogged = false;
            await channel.send('linv');
            const lastEvent = Number(state.clientLastEventAt) || 0;
            log.info(`${accountPrefix(state)}🔎 Recovery check: mengirim linv untuk memastikan Lucy sudah merespons. (lastEventAge=${lastEvent ? Date.now() - lastEvent : '-'}ms)`);
        } catch (error) {
            state.emergencyRecoveryPending = null;
            log.warn(`${accountPrefix(state)}⚠️ Gagal mengirim linv untuk recovery: ${error.message}`);
        }
    };

    const ensureRecoveryListener = () => {
        if (!state.client?.on || state.emergencyRecoveryClient === state.client) return;
        if (state.emergencyRecoveryListener && state.emergencyRecoveryClient) {
            state.emergencyRecoveryClient.removeListener('messageCreate', state.emergencyRecoveryListener);
            if (state.emergencyRecoveryUpdateListener) {
                state.emergencyRecoveryClient.removeListener('messageUpdate', state.emergencyRecoveryUpdateListener);
            }
        }

        state.emergencyRecoveryListener = (msg) => {
            const pending = state.emergencyRecoveryPending;
            if (!state.emergencyRecoveryActive || !pending) return;
            if (String(msg.author?.id || '') !== CONSTANTS.LUCY_BOT_ID) return;
            if (String(msg.channel?.id || '') !== pending.channelId) return;
            if (Number(msg.createdTimestamp || 0) < pending.requestedAt) return;

            const text = messageText(msg);
            if (!text.trim()) return;
            const candidates = getOwnServerUsername(msg);
            const replyName = extractReplyName(text);
            let matched = candidates.some(username => text.includes(username));
            if (!matched && replyName && replyName.length >= 3) {
                matched = candidates.some(username => username.includes(replyName) || replyName.includes(username));
            }
            // Balasan seperti inventory/reminder tidak selalu memuat nama akun.
            if (!matched && looksLikeLucyReply(text)) matched = true;
            const receivedAt = Date.now();
            const lagMs = msg.createdTimestamp ? receivedAt - Number(msg.createdTimestamp) : null;
            if (state.config?.settings?.debugLucyMessages === true) {
                log.info(`${accountPrefix(state)}🔎 linv msg ch=${msg.channel?.id || '-'} created=${msg.createdTimestamp || '-'} recv=${receivedAt} lag=${lagMs === null ? '-' : lagMs + 'ms'} match=${matched} text="${text.slice(0, 120)}"`);
            }
            if (matched) {
                resumeAfterRecovery();
                return;
            }
            if (!state.emergencyRecoveryMismatchLogged) {
                state.emergencyRecoveryMismatchLogged = true;
                log.warn(`${accountPrefix(state)}🔎 Recovery linv: balasan Lucy tidak cocok. kandidat=[${candidates.join(', ')}] namaBalasan="${replyName || '-'}" teks="${text.slice(0, 140)}"`);
            }
            // Fallback: nickname server bisa belum ter-cache di members.me.
            const selfId = state.client?.user?.id;
            if (selfId && msg.guild?.members?.fetch) {
                msg.guild.members.fetch(selfId)
                    .then(member => {
                        const name = String(member?.displayName || '').trim();
                        if (!name) return;
                        state.ownServerDisplayName = name;
                        const lower = name.toLowerCase();
                        const msgText = messageText(msg);
                        const loose = replyName && replyName.length >= 3 && (lower.includes(replyName) || replyName.includes(lower));
                        if (msgText.includes(lower) || loose) resumeAfterRecovery();
                    })
                    .catch(() => {});
            }
        };
        state.client.on('messageCreate', state.emergencyRecoveryListener);
        state.emergencyRecoveryUpdateListener = (_oldMsg, newMsg) => {
            if (newMsg) state.emergencyRecoveryListener(newMsg);
        };
        state.client.on('messageUpdate', state.emergencyRecoveryUpdateListener);
        state.emergencyRecoveryClient = state.client;
    };

    return {
        pause(reason) {
            log.error(`${accountPrefix(state)}⛔ ${reason} -> PAUSE.`);
            state.config.botStatus.paused = true;
            state.config.botStatus.running = false;
            statsService.syncBotUptime(state);
            configManager.save();

            if (loopManager && typeof loopManager.stopAll === 'function') {
                loopManager.stopAll();
            } else {
                log.warn(`${accountPrefix(state)}loopManager not available, skipping stopAll`);
            }

            // Recovery probing only verifies Lucy availability; it does not run normal bot commands.
            state.emergencyRecoveryActive = true;
            ensureRecoveryListener();
            if (!state.emergencyRecoveryTimer) {
                state.emergencyRecoveryTimer = setInterval(() => {
                    // Jika pengguna sudah menyalakan bot secara manual, hentikan recovery otomatis.
                    if (state.config.botStatus?.running === true && state.config.botStatus?.paused !== true) {
                        state.emergencyRecoveryActive = false;
                        clearRecoveryProbe();
                        return;
                    }
                    ensureRecoveryListener();
                    sendRecoveryProbe();
                }, RECOVERY_PROBE_INTERVAL_MS);
                log.info(`${accountPrefix(state)}🕒 Recovery check linv dijadwalkan setiap 10 menit selama emergency pause.`);
            }

            // Probe pertama lebih cepat (10 detik) agar tidak menunggu 10 menit.
            if (state.emergencyRecoveryFirstProbe) clearTimeout(state.emergencyRecoveryFirstProbe);
            const firstProbeMs = Number(state.emergencyFirstProbeMs) >= 0 ? Number(state.emergencyFirstProbeMs) : 10000;
            state.emergencyRecoveryFirstProbe = setTimeout(() => {
                state.emergencyRecoveryFirstProbe = null;
                if (!state.emergencyRecoveryActive) return;
                if (state.config.botStatus?.running === true && state.config.botStatus?.paused !== true) return;
                sendRecoveryProbe();
            }, firstProbeMs);
        },

        // Dipakai Control Lucy: melanjutkan akun yang terjeda emergency/timeout
        // secara manual, tanpa menunggu recovery linv.
        resume() {
            state.emergencyRecoveryActive = false;
            clearRecoveryProbe();
            state.config.botStatus.paused = false;
            state.config.botStatus.running = true;
            statsService.syncBotUptime(state);
            configManager.save();
            log.success(`${accountPrefix(state)}✅ Bot dilanjutkan manual melalui Control Lucy.`);
            if (loopManager && typeof loopManager.startAll === 'function') loopManager.startAll();
        },

        // Dipakai tombol START dashboard: hentikan pemantauan linv tanpa
        // menjalankan ulang loop (startAll ditangani runtime).
        cancelRecovery() {
            if (!state.emergencyRecoveryActive && !state.emergencyRecoveryTimer) return false;
            state.emergencyRecoveryActive = false;
            clearRecoveryProbe();
            log.info(`${accountPrefix(state)}🧹 Pemantauan emergency (linv) dihentikan: akun dilanjutkan manual.`);
            return true;
        }
    };
};
