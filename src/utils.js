const CONSTANTS = require('./constants');

// Balasan Lucy yang tidak selalu memuat nama akun (matchmaking/reminder/rate-limit).
const LUCY_REPLY_PATTERNS = [
    /mencari lawan/i,
    /hunt\/battle sudah siap/i,
    /hunt diperkuat/i,
    /kamu menemukan/i,
    /mendapatkan \*\*\d+xp\*\*/i,
    /inventaris/i,
    /pelan-pelan/i,
    /cooldown/i,
    /sedang sibuk/i,
    /tidak bisa/i
];

const getDiscordUsername = (state) => {
    const user = state?.client?.user;
    if (user?.tag) return user.tag;
    if (user?.username) return user.username;
    return state?.accountUsername || state?.discordUsername || '';
};

const accountPrefix = (state) => {
    if (!state?.accountId) return '';
    const username = getDiscordUsername(state);
    return username
        ? `[account:${state.accountId} user:${username}] `
        : `[account:${state.accountId}] `;
};

// --- UTILITY FUNCTIONS ---
module.exports = {
    sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
    
    randomInt: (min, max) => Math.floor(Math.random() * (max - min + 1)) + min,
    
    removeInvisibleChars: (str) => str.replace(CONSTANTS.INVISIBLE_CHARS_REGEX, ''),

    getDiscordUsername,

    accountPrefix,

    // True bila teks terlihat seperti balasan Lucy (meski tanpa nama akun).
    looksLikeLucyReply: (text) => LUCY_REPLY_PATTERNS.some(pattern => pattern.test(String(text || ''))),
    
    // Jumlah pengiriman Custom Command Lucy: kosong/0 = infinite (0), undefined = fallback.
    normalizeSendCount: (value, fallback = 1) => {
        if (value === undefined) return fallback;
        if (value === null || String(value).trim() === '') return 0;
        const num = parseInt(value, 10);
        return Number.isFinite(num) && num > 0 ? num : 0;
    },

    safeJsonStringify: (obj) => {
        try {
            return JSON.stringify(obj);
        } catch {
            return '';
        }
    },
    
    deepCopy: (obj) => {
        try {
            return JSON.parse(JSON.stringify(obj));
        } catch {
            return obj;
        }
    }
};