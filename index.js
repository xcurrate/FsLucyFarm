const fs = require('fs');
const path = require('path');

// Baca proxy dari config dashboard (main/profil) sebelum global-agent bootstrap,
// supaya WebSocket gateway juga lewat proxy yang sama.
try {
    const root = process.env.LUCY_ROOT || process.cwd();
    let proxy = '';
    try {
        const main = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
        const p = main?.settings?.proxy;
        if (p?.enabled && p.url) proxy = String(p.url).trim();
    } catch (_) { }
    if (!proxy) {
        try {
            const dir = path.join(root, 'profiles');
            for (const f of fs.readdirSync(dir)) {
                if (!f.startsWith('config_') || !f.endsWith('.json')) continue;
                const raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
                const p = raw?.settings?.proxy;
                if (p?.enabled && p.url) { proxy = String(p.url).trim(); break; }
            }
        } catch (_) { }
    }
    if (proxy && !process.env.LUCY_PROXY) process.env.LUCY_PROXY = proxy;
} catch (_) { }

require('./src/proxyBootstrap');
const startDashboard = require('./dashboard');
const state = require('./src/state');
const createConfigManager = require('./src/services/config');
const createMultiAccountManager = require('./src/core/multiAccount');

const configManager = createConfigManager(state);
const multiAccountManager = createMultiAccountManager({ rootState: state, configManager });

const initialize = () => {
    state.config = configManager.read() || {};
    state.activeToken = state.config.token || '';

    startDashboard();

    multiAccountManager.start();
};

process.on('unhandledRejection', (reason, promise) => {
    console.log('⚠️ [ANTI-CRASH] Unhandled Rejection dihentikan:', reason.message || reason);
});

process.on('uncaughtException', (error, origin) => {
    console.log('⚠️ [ANTI-CRASH] Uncaught Exception dihentikan:', error.message || error);
});

process.on('uncaughtExceptionMonitor', (error, origin) => {
    console.log('⚠️ [ANTI-CRASH] Uncaught Exception Monitor:', error.message || error);
});

// Start the application
initialize();
