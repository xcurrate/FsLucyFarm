const axios = require('axios');
const CONSTANTS = require('../constants');
const log = require('../../logger');
const { removeInvisibleChars, accountPrefix, sleep } = require('../utils');

// Pengenal gambar (TooEz2.js) yang diintegrasikan di dalam src/managers.
// Charset huruf kapital + angka; khusus untuk captcha Monster Catcher.
const TooEz2 = require('./TooEz2');

const SENSOR_TRIGGER_TEXT = '6 karakter pada gambar';
const SENSOR_TRIGGER_PATTERNS = [
    /6\s*karakter\s*pada\s*gambar/i,
    /kata\s*6\s*huruf/i,
    /\b6\s*huruf\b/i
];
const isSensorPrompt = (text) => SENSOR_TRIGGER_PATTERNS.some(pattern => pattern.test(text));
const DONE_TRIGGER_TEXT = 'terima kasih';
const DONE_TRIGGER_TEXTS = ['terima kasih', 'memastikan kamu manusia'];
const isDoneText = (text) => DONE_TRIGGER_TEXTS.some(fragment => text.includes(fragment));
const MISMATCH_TRIGGER_TEXT = 'belum cocok';
const ATTEMPT_PATTERN = /\b\d+\s*\/\s*\d+\s*percobaan\b/i;
const REFRESH_TRIGGER_TEXT = 'perlu diperbarui';

const similarLetters = (letter) => {
    for (const group of (TooEz2._internals?.GRUP_MIRIP || [])) {
        if (group.includes(letter)) return group.filter(c => c !== letter);
    }
    return [];
};

const buildCandidates = (code, max = 3) => {
    const base = String(code || '').toUpperCase();
    if (!base) return [];
    const out = [base];
    // Prioritaskan grup konfusi sesuai urutan GRUP_MIRIP (0/O, 1/I, 2/Z, ...).
    for (const group of (TooEz2._internals?.GRUP_MIRIP || [])) {
        for (let i = 0; i < base.length && out.length < max; i++) {
            if (!group.includes(base[i])) continue;
            for (const alt of group) {
                if (alt === base[i]) continue;
                if (out.length >= max) break;
                out.push(base.slice(0, i) + alt + base.slice(i + 1));
            }
        }
    }
    return [...new Set(out)];
};

const parseAttempts = (text) => {
    const match = String(text || '').match(/\b(\d+)\s*\/\s*(\d+)\s*percobaan\b/i);
    return match ? { used: Number(match[1]), max: Number(match[2]) } : null;
};

const STATUS = {
    IDLE: 'IDLE',
    PAUSED: 'PAUSED',
    PROCESSING: 'PROCESSING',
    WAITING_RETRY: 'WAITING_RETRY',
    RESUMING: 'RESUMING'
};

const PHASE = {
    IDLE: 'idle',
    AWAITING_VERDICT: 'awaitingVerdict',
    AWAITING_REFRESH: 'awaitingRefresh',
    AWAITING_NEW_SENSOR: 'awaitingNewSensor'
};

const toNonNegativeInt = (value, fallback) => {
    const num = parseInt(value, 10);
    return Number.isFinite(num) && num >= 0 ? num : fallback;
};

const DEFAULT_LUCY_DM_CHANNEL_ID = '1557002545556230195';

const normalizeMonsterCatcherSettings = (raw = {}) => ({
    enabled: raw.enabled === true,
    autoPauseLoops: raw.autoPauseLoops !== false,
    retryWaitMs: Math.max(1000, toNonNegativeInt(raw.retryWaitMs, 60000)),
    maxRetries: toNonNegativeInt(raw.maxRetries, 0),
    // Channel DM khusus Bot Lucy. Diambil dari pesan sensor secara dinamis;
    // setting ini menjadi pembatas eksplisit + fallback tujuan reply.
    dmChannelId: String(raw.dmChannelId || DEFAULT_LUCY_DM_CHANNEL_ID).trim()
});

// Kumpulkan teks dari komponen/embed seperti manager Lucy lain.
const collectTexts = (node, texts = []) => {
    if (!node || typeof node !== 'object') return texts;
    for (const [key, value] of Object.entries(node)) {
        if (typeof value === 'string' && ['content', 'title', 'description', 'name', 'value', 'label', 'text', 'url'].includes(key)) texts.push(value);
        else if (value && typeof value === 'object') collectTexts(value, texts);
    }
    return texts;
};

const extractImageUrl = (msg) => {
    const candidates = [];
    for (const attachment of (msg?.attachments?.values?.() || [])) if (attachment?.url) candidates.push(attachment.url);
    candidates.push(msg?.content || '');
    candidates.push(...collectTexts(msg?.components || []));
    for (const embed of (msg?.embeds || [])) candidates.push(embed.url || '', embed.thumbnail?.url || '', embed.image?.url || '');
    const isImageUrl = (url) => /\.(png|jpe?g|webp)(?:\?.*)?$/i.test(url) || /cdn\.discordapp\.com\/attachments\//i.test(url);
    for (const candidate of candidates) {
        for (const raw of (String(candidate).match(/https?:\/\/[^\s<>\])"']+/gi) || [])) {
            const url = raw.replace(/[),.;]+$/g, '').replace(/&amp;/g, '&');
            if (isImageUrl(url)) return url;
        }
    }
    return null;
};

const messageText = (msg) => removeInvisibleChars([
    msg?.content || '',
    ...collectTexts(msg?.components || []),
    ...collectTexts(msg?.embeds || [])
].join('\n')).toLowerCase();

const parseWaitTimeMs = (text) => {
    if (!text) return 0;
    const seconds = text.match(/(\d+)\s*detik/i);
    if (seconds) return Math.max(1000, parseInt(seconds[1], 10) * 1000);
    const minutes = text.match(/(\d+)\s*menit/i);
    if (minutes) return Math.max(1000, parseInt(minutes[1], 10) * 60000);
    const ts = text.match(/<t:(\d+)(?::[a-zA-Z])?>/i);
    if (ts) {
        const remainingMs = parseInt(ts[1], 10) * 1000 - Date.now();
        if (remainingMs > 0) return remainingMs;
    }
    return 0;
};

module.exports = function createMonsterCatcherManager(state, configManager, loopManager, commandSender, options = {}) {
    const decoder = options.decoder || (buffer => TooEz2.decodeBuffer(buffer));
    // `downloadImage` dideklarasikan dengan `const` di bawah; gunakan akses
    // lambat agar const di atas tidak mengevaluasi binding pada TDZ saat init.
    const getDownloader = () => options.downloader || downloadImage;
    const mc = state.monsterCatcher = state.monsterCatcher || {
        active: false,
        processing: false,
        status: STATUS.IDLE,
        phase: PHASE.IDLE,
        retryCount: 0,
        channelId: '',
        lastCode: null,
        lastTriggerAt: 0,
        retryTimer: null,
        verdictTimer: null,
        candidates: [],
        candidateIndex: 0,
        attemptUsed: 0,
        attemptMax: 3,
        processedMessageIds: new Set(),
        history: []
    };

    const settings = () => (configManager.getMonsterCatcherSettings
        ? configManager.getMonsterCatcherSettings()
        : normalizeMonsterCatcherSettings(state.config?.settings?.monsterCatcher));

    const prefix = () => `${accountPrefix(state)}🐾 Monster Catcher: `;

    const markHandled = (msg) => {
        if (!msg?.id) return false;
        if (mc.processedMessageIds.has(msg.id)) return true;
        mc.processedMessageIds.add(msg.id);
        if (mc.processedMessageIds.size > 1500) mc.processedMessageIds.delete(mc.processedMessageIds.values().next().value);
        return false;
    };

    const clearRetryTimer = () => {
        if (mc.retryTimer) clearTimeout(mc.retryTimer);
        mc.retryTimer = null;
    };

    // Channel DM tujuan: prioritaskan channel pesan sensor terakhir, lalu setting eksplisit.
    const resolveDmChannelId = () => mc.channelId || settings().dmChannelId || '';

    const getDmChannel = async (msg = null) => {
        const channelId = resolveDmChannelId() || msg?.channel?.id || '';
        if (!channelId || !state.client?.isReady()) return null;
        return state.client.channels.cache.get(channelId) || state.client.channels.fetch(channelId).catch(() => null);
    };

    let dmPollTimer = null;
    let dmPollSince = 0;
    let dmPollChannelId = null;

    const stopDmPoll = () => {
        if (dmPollTimer) clearInterval(dmPollTimer);
        dmPollTimer = null;
    };

    // Ambil channel DM Lucy sendiri (bukan channel tujuan kirim kode).
    const getLucyDmChannel = async () => {
        if (dmPollChannelId) {
            const cached = state.client?.channels?.cache?.get(dmPollChannelId);
            if (cached) return cached;
        }
        if (!state.client?.users?.createDM) return null;
        try {
            const dm = await state.client.users.createDM(CONSTANTS.LUCY_BOT_ID);
            if (dm) dmPollChannelId = dm.id;
            return dm;
        } catch (error) {
            log.warn(`${prefix()}Gagal mendapatkan DM channel Lucy: ${error.message || error}`);
            return null;
        }
    };

    const checkDm = async () => {
        if (!settings().enabled || !state.client?.isReady()) {
            stopDmPoll();
            return;
        }
        const dm = await getLucyDmChannel();
        if (!dm) return;
        try {
            const messages = await dm.messages.fetch({ limit: 5 });
            for (const msg of messages.values()) {
                if (String(msg.author?.id) !== CONSTANTS.LUCY_BOT_ID) continue;
                const created = Number(msg.createdTimestamp) || 0;
                if (created && created < dmPollSince - 60_000) continue;
                await handle(msg);
            }
        } catch (error) {
            log.warn(`${prefix()}Poll DM gagal: ${error.message || error}`);
        }
    };

    const startDmPoll = () => {
        if (dmPollTimer || !settings().enabled || !state.client?.isReady()) return;
        dmPollSince = Date.now();
        const interval = Number(state.monsterCatcherDmPollIntervalOverrideMs) > 0
            ? Number(state.monsterCatcherDmPollIntervalOverrideMs)
            : 30_000;
        dmPollTimer = setInterval(() => { checkDm().catch(() => { }); }, interval);
        if (typeof dmPollTimer.unref === 'function') dmPollTimer.unref();
        log.info(`${prefix()}Poll DM aktif (interval ${Math.round(interval / 1000)}s).`);
    };

    const sendDm = async (text) => {
        if (!state.client?.isReady()) return false;
        if (commandSender?.send) {
            return commandSender.send(text, 'Monster Catcher', resolveDmChannelId(), {
                allowWhilePaused: true,
                allowDuringMonsterCatch: true,
                allowDuringRest: true
            });
        }
        const channel = await getDmChannel();
        if (!channel || typeof channel.send !== 'function') return false;
        try {
            await channel.send(text);
            return true;
        } catch (error) {
            log.error(`${prefix()}Gagal mengirim ke DM Lucy: ${error.message}`);
            return false;
        }
    };

    const downloadImage = async (url) => {
        const response = await axios.get(url, {
            responseType: 'arraybuffer',
            timeout: 20000,
            maxContentLength: 8 * 1024 * 1024
        });
        return Buffer.from(response.data);
    };

    const recordHistory = (entry) => {
        mc.history.unshift({ at: Date.now(), ...entry });
        if (mc.history.length > 50) mc.history.length = 50;
    };

    const pauseLoops = () => {
        if (!settings().autoPauseLoops) return;
        if (mc.active) return;
        mc.active = true;
        if (loopManager && typeof loopManager.pauseMonsterCatch === 'function') {
            loopManager.pauseMonsterCatch();
        } else if (loopManager && typeof loopManager.stopAll === 'function') {
            loopManager.stopAll();
        }
        log.warn(`${prefix()}Semua loop command djeda; sisa delay tersimpan.`);
    };

    const resumeLoops = () => {
        if (!settings().autoPauseLoops) return;
        if (!mc.active) return;
        if (loopManager && typeof loopManager.resumeMonsterCatch === 'function') {
            loopManager.resumeMonsterCatch();
        }
        mc.active = false;
        log.success(`${prefix()}Loops dilanjutkan dengan sisa delay masing-masing.`);
    };

    const clearVerdictTimer = () => {
        if (mc.verdictTimer) clearTimeout(mc.verdictTimer);
        mc.verdictTimer = null;
    };

    const scheduleVerdictTimeout = () => {
        clearVerdictTimer();
        const timeout = Number(state.monsterCatcherVerdictTimeoutOverrideMs) > 0
            ? Number(state.monsterCatcherVerdictTimeoutOverrideMs)
            : 90_000;
        mc.verdictTimer = setTimeout(async () => {
            mc.verdictTimer = null;
            if (!mc.active) return;
            log.warn(`${prefix()}Tidak ada verdict captcha; resume loop.`);
            await finishCatch({ stopped: true, reason: 'verdict-timeout' });
        }, timeout);
        if (typeof mc.verdictTimer.unref === 'function') mc.verdictTimer.unref();
    };

    const sendNextCandidate = async () => {
        if (!Array.isArray(mc.candidates) || mc.candidateIndex + 1 >= mc.candidates.length) return false;
        mc.candidateIndex += 1;
        mc.lastCode = mc.candidates[mc.candidateIndex];
        log.warn(`${prefix()}Captcha salah; coba kandidat ${mc.candidateIndex + 1}/${mc.candidates.length}: ${mc.lastCode}`);
        await sleep(850);
        const sent = await sendDm(mc.lastCode);
        if (sent) scheduleVerdictTimeout();
        return sent;
    };

    const beginCatch = async (msg) => {
        mc.status = STATUS.PAUSED;
        mc.channelId = String(msg.channel?.id || msg.channelId || '');
        mc.lastTriggerAt = Date.now();
        pauseLoops();
        return processSensor(msg);
    };

    const processSensor = async (msg) => {
        const imageUrl = extractImageUrl(msg);
        if (!imageUrl) {
            log.warn(`${prefix()}URL gambar sensor tidak ditemukan.`);
            startRetry();
            return false;
        }

        mc.status = STATUS.PROCESSING;
        mc.processing = true;
        clearRetryTimer();
        try {
            log.info(`${prefix()}Mengunduh sensor: ${imageUrl}`);
            const buffer = await getDownloader()(imageUrl);
            log.info(`${prefix()}Memproses gambar dengan TooEz2.js...`);
            const code = decoder(buffer);
            if (!code) {
                log.warn(`${prefix()}TooEz2.js tidak mengenali gambar sensor.`);
                recordHistory({ type: 'decode-failed', url: imageUrl });
                startRetry();
                return false;
            }
            mc.lastCode = code;
            mc.candidates = buildCandidates(code, 3);
            mc.candidateIndex = 0;
            mc.attemptUsed = 1;
            mc.attemptMax = 3;
            mc.phase = PHASE.AWAITING_VERDICT;
            recordHistory({ type: 'code', code, url: imageUrl });
            log.success(`${prefix()}Kode terdeteksi: ${code}. Mengirim ke DM Lucy...`);
            const sent = await sendDm(code);
            if (!sent) {
                startRetry();
                return false;
            }
            scheduleVerdictTimeout();
            return true;
        } catch (error) {
            log.error(`${prefix()}Gagal memproses sensor: ${error.message}`);
            recordHistory({ type: 'error', message: error.message });
            startRetry();
            return false;
        } finally {
            mc.processing = false;
        }
    };

    const startRetry = async () => {
        mc.retryCount += 1;
        // Flow baru Lucy tidak menerima "ulang" dan tidak memberi percobaan
        // berikutnya; jangan menahan loop. Resume dan tunggu sensor berikutnya.
        log.warn(`${prefix()}Captcha gagal; flow baru tanpa "ulang"/percobaan berikutnya. Resume loop.`);
        recordHistory({ type: 'gave-up', retryCount: mc.retryCount });
        await finishCatch({ stopped: true, reason: 'captcha-failed' });
        return 'gave-up';
    };

    const handleRefreshNotice = async (msg) => {
        const text = messageText(msg);
        const waitMs = parseWaitTimeMs(text) || settings().retryWaitMs;
        clearRetryTimer();
        log.info(`${prefix()}Lucy minta menunggu ${Math.round(waitMs / 1000)} detik; flow baru tanpa "ulang", resume loop.`);
        recordHistory({ type: 'refresh', waitMs });
        await finishCatch({ stopped: true, reason: 'refresh' });
        return 'waiting';
    };

    const finishCatch = async (reason = {}) => {
        clearVerdictTimer();
        clearRetryTimer();
        mc.status = STATUS.RESUMING;
        recordHistory({ type: 'done', ...reason });
        resumeLoops();
        mc.status = STATUS.IDLE;
        mc.phase = PHASE.IDLE;
        mc.retryCount = 0;
        mc.lastCode = null;
        mc.channelId = '';
        mc.candidates = [];
        mc.candidateIndex = 0;
        mc.attemptUsed = 0;
        mc.attemptMax = 3;
        log.success(`${prefix()}Proses catch selesai; loop kembali normal.`);
        return true;
    };

    async function handle(msg) {
        const cfg = settings();
        if (!cfg.enabled || !msg || !state.client?.isReady()) return false;
        if (String(msg.author?.id || '') !== CONSTANTS.LUCY_BOT_ID) return false;

        const isDM = !msg.guild || msg.channel?.type === 'DM' || msg.channel?.type === 1;
        if (!isDM) return false;

        const text = messageText(msg);
        if (!text) return false;

        // DM Lucy bisa punya channel id berbeda per akun; jangan menolak sensor
        // hanya karena berbeda dari dmChannelId config. Pakai channel aktual.
        const incomingChannelId = String(msg.channel?.id || msg.channelId || '');
        if (incomingChannelId) mc.channelId = incomingChannelId;
        if (!mc.active && isSensorPrompt(text) && cfg.dmChannelId && incomingChannelId && incomingChannelId !== cfg.dmChannelId) {
            log.info(`${prefix()}DM channel berbeda dari config (${incomingChannelId} ≠ ${cfg.dmChannelId}); tetap diproses.`);
        }

        // Konfirmasi selesai selalu diproses, apapun statusnya.
        if (isDoneText(text)) {
            if (markHandled(msg)) return false;
            await finishCatch({ confirmed: true });
            return true;
        }

        if (text.includes(MISMATCH_TRIGGER_TEXT) || ATTEMPT_PATTERN.test(text)) {
            if (mc.active && !markHandled(msg)) {
                clearVerdictTimer();
                const attempts = parseAttempts(text);
                if (attempts) {
                    mc.attemptUsed = attempts.used;
                    mc.attemptMax = attempts.max;
                } else {
                    mc.attemptUsed = Math.max(mc.attemptUsed, 0) + 1;
                }
                if (mc.attemptMax && mc.attemptUsed >= mc.attemptMax) {
                    log.warn(`${prefix()}Percobaan captcha habis (${mc.attemptUsed}/${mc.attemptMax}); resume loop.`);
                    await finishCatch({ stopped: true, reason: 'attempts-exhausted' });
                    return true;
                }
                const sentNext = await sendNextCandidate();
                if (!sentNext) {
                    log.warn(`${prefix()}Tidak ada kandidat captcha berikutnya; resume loop.`);
                    await finishCatch({ stopped: true, reason: 'no-candidate' });
                }
                return true;
            }
            return false;
        }

        if (text.includes(REFRESH_TRIGGER_TEXT)) {
            if (mc.active && mc.status === STATUS.WAITING_RETRY && !markHandled(msg)) {
                await handleRefreshNotice(msg);
                return true;
            }
            return false;
        }

        if (isSensorPrompt(text)) {
            const imageUrl = extractImageUrl(msg);
            if (!imageUrl) return false;
            if (markHandled(msg)) return false;
            if (mc.active) {
                return processSensor(msg);
            }
            return beginCatch(msg);
        }

        return false;
    }

    return {
        handle,

        async start() {
            // Poll DM sebagai fallback bila event MESSAGE_CREATE DM terlewat.
            startDmPoll();
        },

        stop() {
            stopDmPoll();
            clearVerdictTimer();
            clearRetryTimer();
            if (mc.active && loopManager && typeof loopManager.resumeMonsterCatch === 'function') {
                loopManager.resumeMonsterCatch();
                mc.active = false;
            }
            mc.status = STATUS.IDLE;
            mc.phase = PHASE.IDLE;
        },

        getStatus() {
            return {
                enabled: settings().enabled,
                autoPauseLoops: settings().autoPauseLoops,
                retryWaitMs: settings().retryWaitMs,
                maxRetries: settings().maxRetries,
                dmChannelId: resolveDmChannelId(),
                status: mc.status,
                phase: mc.phase,
                active: !!mc.active,
                processing: !!mc.processing,
                retryCount: mc.retryCount,
                lastCode: mc.lastCode,
                lastTriggerAt: mc.lastTriggerAt,
                channelId: mc.channelId,
                history: mc.history.slice(0, 10)
            };
        }
    };
};

module.exports.normalizeMonsterCatcherSettings = normalizeMonsterCatcherSettings;
module.exports.extractImageUrl = extractImageUrl;
module.exports.messageText = messageText;
module.exports.parseWaitTimeMs = parseWaitTimeMs;
module.exports.CONSTANTS = { SENSOR_TRIGGER_TEXT, DONE_TRIGGER_TEXT, MISMATCH_TRIGGER_TEXT, REFRESH_TRIGGER_TEXT, STATUS, PHASE };
