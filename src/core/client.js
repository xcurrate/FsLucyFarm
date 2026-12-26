const { Client, Events } = require('@trickstarcandina/discordjs-selfbot');
const log = require('../../logger');
const { accountPrefix } = require('../utils');
const { buildIdentity } = require('../identity');
const statsService = require('../services/stats');
const CONSTANTS = require('../constants');

const WATCHDOG_MS = 60_000;
const STALE_MS = 120_000;
const RETRY_MS = 300_000;
const MAX_RETRY_MS = 60 * 60_000;
const MAX_AUTO_RELOGIN_ATTEMPTS = 6;
const GATEWAY_STALE_MS = 180_000;
const GATEWAY_ACTIVE_WINDOW_MS = 10 * 60_000;

// True bila client "ready" tapi tidak ada event Discord sama sekali saat
// grinding aktif (indikasi gateway zombie: pesan Lucy tidak masuk, voice putus).
const shouldRestartGateway = (state, now = Date.now()) => {
    if (state.clientDeleted) return false;
    if (state.client?.isReady?.() !== true) return false;
    const status = state.config?.botStatus || {};
    if (status.running !== true || status.paused === true) return false;
    const lastCommand = Number(state.lastLucyCommandAt) || 0;
    if (!lastCommand || now - lastCommand > GATEWAY_ACTIVE_WINDOW_MS) return false;
    const lastEvent = Number(state.clientLastEventAt) || Number(state.clientReadyAt) || 0;
    return lastEvent > 0 && now - lastEvent > GATEWAY_STALE_MS;
};

// Probe linv sudah dikirim >60s tapi tidak ada event Discord sejak probe:
// event stream macet (pesan Lucy tidak masuk) meski client "ready".
const shouldRestartForRecovery = (state, now = Date.now()) => {
    if (state.clientDeleted) return false;
    if (state.client?.isReady?.() !== true) return false;
    if (!state.emergencyRecoveryActive) return false;
    const pending = state.emergencyRecoveryPending;
    if (!pending?.requestedAt) return false;
    const lastEvent = Number(state.clientLastEventAt) || 0;
    return lastEvent < Number(pending.requestedAt) && now - Number(pending.requestedAt) > 60_000;
};

// Toggle dashboard: default aktif; dimatikan user = jangan auto re-login/restart.
const autoReloginEnabled = (state) => state.config?.settings?.autoRelogin !== false;

// Backoff eksponensial: 5m, 10m, 20m, 40m, 60m, ... (maks 1 jam).
const nextReconnectDelay = (attempts) => Math.min(RETRY_MS * 2 ** Math.max(0, Number(attempts) - 1), MAX_RETRY_MS);

// True bila client perlu di-login ulang (belum ada / tidak ready terlalu lama).
const shouldReconnect = (state, now = Date.now()) => {
    if (state.clientDeleted) return false;
    if (state.clientAutoReloginDisabled) return false;
    if (now < (state.clientNextReconnectAt || 0)) return false;
    if (state.client?.isReady?.() === true) return false;
    const lastOk = state.clientReadyAt || state.clientCreatedAt || 0;
    return !state.client || now - lastOk >= STALE_MS;
};

// Jangan pernah log token mentah.
const maskToken = (token) => {
    const value = String(token || '');
    return value ? `len=${value.length}` : 'kosong';
};

const classifyLoginError = (error = {}) => {
    const status = Number(error.status) || 0;
    const code = String(error.code || '').toUpperCase();
    const message = String(error.message || '').toLowerCase();
    if (
        status === 401 ||
        code === 'TOKEN_INVALID' ||
        code === '40001' ||
        message.includes('invalid token') ||
        message.includes('unauthorized')
    ) {
        return 'token invalid/expired — regenerate the token';
    }
    if (status === 403) return 'forbidden (403)';
    if (status === 429) return 'rate limited (429)';
    if (status >= 500) return `Discord server error (${status})`;
    if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNRESET'].includes(code)) {
        return `network (${code})`;
    }
    return 'unknown';
};

const describeDiscordError = (error) => {
    if (!error) return '(tanpa error)';
    const parts = [];
    if (error.name) parts.push(`name=${error.name}`);
    if (error.code !== undefined) parts.push(`code=${error.code}`);
    if (error.status !== undefined) parts.push(`status=${error.status}`);
    if (error.method) parts.push(`method=${error.method}`);
    if (error.path) parts.push(`path=${error.path}`);
    parts.push(`message=${error.message || String(error)}`);
    if (error.body) {
        try { parts.push(`body=${JSON.stringify(error.body).slice(0, 300)}`); } catch { }
    }
    parts.push(`hint=${classifyLoginError(error)}`);
    return parts.join(' | ');
};

module.exports = (state, configManager, messageHandler, voiceManager, huntbot2Manager, dailyManager, cookieManager, blackjackManager) => ({
    initialize({ auto = false } = {}) {
        if (state.clientLoginInFlight) {
            log.info(`${accountPrefix(state)}⏳ Login ulang sedang berjalan; permintaan baru diabaikan.`);
            return false;
        }
        if (!auto) {
            state.clientReconnectAttempts = 0;
            state.clientAutoReloginDisabled = false;
        }
        state.clientLoginInFlight = true;
        state.clientDeleted = false;
        if (state.client) {
            log.warn(`${accountPrefix(state)}🔄 Merestart sesi Discord...`);
            try {
                state.client.destroy();
            } catch (e) { }
            state.client = null;
        }

        try {
            const proxySetting = state.config?.settings?.proxy;
            const proxy = (proxySetting?.enabled && String(proxySetting.url || '').trim())
                ? String(proxySetting.url).trim()
                : (process.env.LUCY_PROXY || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '');
            const identity = buildIdentity(state.config?.settings?.identity || 'chrome', state.config?.settings?.identityUserAgent || '');
            state.client = new Client({
                checkUpdate: false,
                ws: { properties: identity.properties },
                http: { ...(proxy ? { agent: proxy } : {}), headers: identity.headers }
            });
        } catch (error) {
            state.clientLoginInFlight = false;
            throw error;
        }
        state.clientCreatedAt = Date.now();
        state.clientReadyAt = 0;

        state.client.on(Events.ClientReady, () => {
            state.clientReadyAt = Date.now();
            state.clientLastEventAt = Date.now();
            state.clientLoginInFlight = false;
            state.clientReconnectAttempts = 0;
            state.clientAutoReloginDisabled = false;
            state.accountUsername = state.client.user.tag || state.client.user.username || '';
            log.success(`${accountPrefix(state)}✅ Login Sukses: ${state.client.user.tag}`);
            log.info(`${accountPrefix(state)}🧩 Build: ${CONSTANTS.BUILD_TAG || 'unknown'}`);

            state.config.botStatus = state.config.botStatus || { running: false, paused: true };
            if (typeof state.config.botStatus.running !== 'boolean') state.config.botStatus.running = false;
            if (typeof state.config.botStatus.paused !== 'boolean') state.config.botStatus.paused = !state.config.botStatus.running;
            statsService.syncBotUptime(state);
            configManager.save();

            if (voiceManager && state.config.botStatus?.running === true && state.config.botStatus?.paused !== true) {
                voiceManager.joinConfigured('restart').catch(err => log.error(`${accountPrefix(state)}❌ Auto Join VC gagal: ${err.message}`));
            }
            // Rejoin VC yang sebelumnya diminta (mis. vjoin) setelah reconnect.
            if (voiceManager && typeof voiceManager.rejoinWanted === 'function') {
                const rejoin = voiceManager.rejoinWanted();
                if (rejoin && typeof rejoin.catch === 'function') {
                    rejoin.catch(err => log.error(`${accountPrefix(state)}❌ Rejoin VC gagal: ${err.message}`));
                }
            }

            // Rutinitas setiap bot baru startup: Huntbot2 mengirim lhb ke channel
            // huntbot2 (captcha ditangani lewat pesan Lucy), lalu siklus lhb diulang
            // saat Lucy mengirim "siap berburu". Daily & Cookie mengirim sekali saat
            // startup lalu dijadwalkan ulang pukul 00:05 WIB.
            if (huntbot2Manager && typeof huntbot2Manager.start === 'function') {
                huntbot2Manager.start();
            }
            // Sesi baru: izinkan rutinitas startup Daily/Cookie terkirim lagi.
            dailyManager?.markClientReady?.();
            cookieManager?.markClientReady?.();
            if (dailyManager && typeof dailyManager.start === 'function') {
                dailyManager.start();
            }
            if (cookieManager && typeof cookieManager.start === 'function') {
                cookieManager.start();
            }
            if (blackjackManager && typeof blackjackManager.start === 'function') {
                blackjackManager.start().catch(error => log.error(`${accountPrefix(state)}❌ Blackjack gagal dimulai: ${error.message}`));
            }
        });

        state.client.on('messageCreate', (msg) => {
            state.clientLastEventAt = Date.now();
            messageHandler.handle(msg);
        });
        state.client.on('messageUpdate', (_oldMsg, newMsg) => {
            state.clientLastEventAt = Date.now();
            messageHandler.handleUpdate(newMsg);
        });

        if (state.client.ws?.on) {
            state.client.ws.on('shardDisconnect', (event, id) => log.warn(`${accountPrefix(state)}🔌 Shard ${id} disconnect code=${event?.code ?? '-'} reason=${event?.reason || '-'}`));
            state.client.ws.on('shardResume', (id, replayed) => log.info(`${accountPrefix(state)}🔌 Shard ${id} resume replayed=${replayed}`));
            state.client.ws.on('shardError', (error, id) => log.warn(`${accountPrefix(state)}🔌 Shard ${id} error: ${error?.message || error}`));
        }

        if (state.activeToken && state.activeToken.length > 20) {
            state.client.login(state.activeToken).catch(e => {
                state.clientLoginInFlight = false;
                state.clientNextReconnectAt = Date.now() + nextReconnectDelay(state.clientReconnectAttempts || 1);
                log.error(`${accountPrefix(state)}❌ Login gagal: ${describeDiscordError(e)} | token=${maskToken(state.activeToken)} | accountId=${state.accountId || '-'}`);
            });
        } else {
            state.clientLoginInFlight = false;
            log.error(`${accountPrefix(state)}❌ Tidak ada token yang valid di config! token=${maskToken(state.activeToken)} | accountId=${state.accountId || '-'}`);
        }

        this.startWatchdog();
    },

    // Watchdog: kalau sesi Discord mati (mis. setelah pause lama) dan tidak
    // reconnect sendiri, login ulang supaya `lucy start` dari Discord tetap
    // bisa diterima. Berjalan juga saat akun paused.
    startWatchdog() {
        if (state.clientWatchdog) return;
        const autoRestart = (reason) => {
            if (state.clientAutoReloginDisabled) return false;
            const attempts = (state.clientReconnectAttempts || 0) + 1;
            if (attempts > MAX_AUTO_RELOGIN_ATTEMPTS) {
                state.clientAutoReloginDisabled = true;
                log.error(`${accountPrefix(state)}⛔ Auto re-login dihentikan setelah ${MAX_AUTO_RELOGIN_ATTEMPTS} percobaan. Periksa token/config, lalu START manual.`);
                return false;
            }
            state.clientReconnectAttempts = attempts;
            const delay = nextReconnectDelay(attempts);
            state.clientNextReconnectAt = Date.now() + delay;
            log.warn(`${accountPrefix(state)}🔄 ${reason} (percobaan ${attempts}/${MAX_AUTO_RELOGIN_ATTEMPTS}, retry berikutnya ${Math.round(delay / 60_000)} menit)...`);
            return true;
        };
        state.clientWatchdog = setInterval(() => {
            if (state.clientDeleted || state.clientAutoReloginDisabled || !autoReloginEnabled(state)) return;
            if (shouldReconnect(state) && autoRestart('Sesi Discord tidak ready; login ulang otomatis')) {
                try { this.initialize({ auto: true }); }
                catch (error) { log.error(`${accountPrefix(state)}❌ Login ulang otomatis gagal: ${error.message}`); }
                return;
            }
            if (shouldRestartGateway(state, Date.now()) && autoRestart('Tidak ada event Discord >3 menit saat grinding aktif; restart sesi (kemungkinan gateway zombie)')) {
                try { this.initialize({ auto: true }); }
                catch (error) { log.error(`${accountPrefix(state)}❌ Restart sesi (gateway) gagal: ${error.message}`); }
                return;
            }
            if (shouldRestartForRecovery(state, Date.now()) && autoRestart('Probe linv tidak dibalas & tidak ada event Discord >60s; restart sesi')) {
                try { this.initialize({ auto: true }); }
                catch (error) { log.error(`${accountPrefix(state)}❌ Restart sesi (recovery) gagal: ${error.message}`); }
            }
        }, WATCHDOG_MS);
        if (typeof state.clientWatchdog.unref === 'function') state.clientWatchdog.unref();
    },

    // Hentikan watchdog + client (dipakai saat logout/hapus profil).
    stop() {
        state.clientDeleted = true;
        state.clientLoginInFlight = false;
        if (state.clientWatchdog) clearInterval(state.clientWatchdog);
        state.clientWatchdog = null;
        if (state.client) {
            try { state.client.destroy(); } catch (e) { }
            state.client = null;
        }
    }
});

module.exports.shouldReconnect = shouldReconnect;
module.exports.autoReloginEnabled = autoReloginEnabled;
module.exports.nextReconnectDelay = nextReconnectDelay;
module.exports.MAX_RETRY_MS = MAX_RETRY_MS;
module.exports.MAX_AUTO_RELOGIN_ATTEMPTS = MAX_AUTO_RELOGIN_ATTEMPTS;
module.exports.maskToken = maskToken;
module.exports.classifyLoginError = classifyLoginError;
module.exports.describeDiscordError = describeDiscordError;

module.exports.shouldRestartGateway = shouldRestartGateway;

module.exports.shouldRestartForRecovery = shouldRestartForRecovery;
