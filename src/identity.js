// Profil identitas client. Discord mencabut token bila
// X-Super-Properties.browser / os tidak cocok dengan client asal token
// (lihat discord.py-self issue #954). Pilih sesuai asal token.
const { createSuperProperties, encodeSuperProperties } = require('@trickstarcandina/discordjs-selfbot/src/util/SelfbotDefaults');

const IDENTITIES = {
    chrome: {
        label: 'Chrome (Windows)',
        browser: 'Chrome',
        os: 'Windows',
        osVersion: '10',
        browserVersion: '153.0.0.0',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36'
    },
    brave: {
        label: 'Brave (Windows)',
        browser: 'Brave',
        os: 'Windows',
        osVersion: '10',
        browserVersion: '153.0.0.0',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36'
    },
    edge: {
        label: 'Microsoft Edge (Windows)',
        browser: 'Microsoft Edge',
        os: 'Windows',
        osVersion: '10',
        browserVersion: '153.0.0.0',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Edg/153.0.0.0'
    },
    firefox: {
        label: 'Firefox (Windows)',
        browser: 'Firefox',
        os: 'Windows',
        osVersion: '10',
        browserVersion: '134.0',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:134.0) Gecko/20100101 Firefox/134.0'
    },
    discord_desktop: {
        label: 'Discord Desktop (Windows app)',
        browser: 'Discord Client',
        os: 'Windows',
        osVersion: '10',
        browserVersion: '152.0.7977.169',
        clientVersion: '1.0.9275',
        clientBuildNumber: 673764,
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9275 Chrome/152.0.7977.169 Electron/44.13.2 Safari/537.36'
    },
    android: {
        label: 'Discord Android (app/Termux)',
        browser: 'Discord Android',
        os: 'Android',
        osVersion: '14',
        browserVersion: '247.0',
        clientVersion: '247.0',
        userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.6613.99 Mobile Safari/537.36'
    },
    chrome_android: {
        label: 'Chrome (Android)',
        browser: 'Chrome',
        os: 'Android',
        osVersion: '14',
        browserVersion: '128.0.6613.99',
        userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.6613.99 Mobile Safari/537.36'
    }
};

const normalizeIdentity = (name) => (IDENTITIES[String(name || '')] ? String(name) : 'chrome');

// Deteksi browser/os dari UA asli (dipakai untuk custom user-agent).
function parseUserAgent(ua) {
    const userAgent = String(ua || '').trim();
    if (!userAgent) return null;
    const isAndroid = /Android/i.test(userAgent);
    const isWindows = /Windows/i.test(userAgent);
    const isMac = /Mac OS X/i.test(userAgent);
    const isLinux = /Linux/i.test(userAgent) && !isAndroid;
    const isFirefox = /Firefox\//i.test(userAgent);
    const isEdge = /Edg\//i.test(userAgent);
    const isDiscordDesktop = /discord\//i.test(userAgent);
    const isDiscordAndroid = /Discord-Android/i.test(userAgent);
    const chromeVersion = (/Chrome\/([\d.]+)/i.exec(userAgent) || [])[1] || '';
    const androidVersion = (/Android\s+([\d.]+)/i.exec(userAgent) || [])[1] || '';
    const discordVersion = (/discord\/([\d.]+)/i.exec(userAgent) || /Discord-Android\/([\d.]+)/i.exec(userAgent) || [])[1] || '';
    let browser = 'Chrome';
    if (isDiscordAndroid) browser = 'Discord Android';
    else if (isDiscordDesktop) browser = 'Discord Client';
    else if (isEdge) browser = 'Microsoft Edge';
    else if (isFirefox) browser = 'Firefox';
    let os = 'Windows';
    let osVersion = '10';
    if (isAndroid) {
        os = 'Android';
        osVersion = androidVersion || '14';
    } else if (isMac) {
        os = 'Mac OS X';
        osVersion = '';
    } else if (isLinux) {
        os = 'Linux';
        osVersion = '';
    }
    return { browser, os, osVersion, browserVersion: chromeVersion, clientVersion: discordVersion || undefined, userAgent };
}

function buildIdentity(name, customUserAgent = '') {
    const key = normalizeIdentity(name);
    const custom = parseUserAgent(customUserAgent);
    const id = custom || IDENTITIES[key];
    const properties = {
        ...createSuperProperties(),
        browser: id.browser,
        os: id.os,
        os_version: id.osVersion,
        browser_user_agent: id.userAgent,
        browser_version: id.browserVersion,
        ...(id.clientVersion ? { client_version: id.clientVersion } : {}),
        ...(id.clientBuildNumber ? { client_build_number: id.clientBuildNumber } : {})
    };
    return {
        name: custom ? 'custom' : key,
        properties,
        headers: { 'user-agent': id.userAgent },
        superProperties: encodeSuperProperties(properties)
    };
}

module.exports = { IDENTITIES, normalizeIdentity, parseUserAgent, buildIdentity };
