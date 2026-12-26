const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldReconnect, shouldRestartGateway, shouldRestartForRecovery, nextReconnectDelay, MAX_RETRY_MS, MAX_AUTO_RELOGIN_ATTEMPTS, autoReloginEnabled } = require('../src/core/client');

test('watchdog: reconnect bila client belum ada', () => {
    assert.equal(shouldReconnect({}, 1000), true);
});

test('watchdog: tidak reconnect bila client ready', () => {
    const state = { client: { isReady: () => true } };
    assert.equal(shouldReconnect(state, 1000), false);
});

test('watchdog: reconnect bila client tidak ready lebih dari 2 menit', () => {
    const state = { client: { isReady: () => false }, clientCreatedAt: 0 };
    assert.equal(shouldReconnect(state, 60_000), false);
    assert.equal(shouldReconnect(state, 120_000), true);
});

test('watchdog: tidak reconnect saat clientDeleted atau dalam backoff', () => {
    assert.equal(shouldReconnect({ clientDeleted: true }, 999_999), false);
    assert.equal(shouldReconnect({ clientNextReconnectAt: 2_000 }, 1_000), false);
});

test('watchdog: acuan terakhir ready memakai clientReadyAt', () => {
    const state = { client: { isReady: () => false }, clientCreatedAt: 0, clientReadyAt: 100_000 };
    assert.equal(shouldReconnect(state, 150_000), false);
    assert.equal(shouldReconnect(state, 220_000), true);
});

test('BUILD_TAG tersedia untuk verifikasi versi di hosting', () => {
    const CONSTANTS = require('../src/constants');
    assert.ok(typeof CONSTANTS.BUILD_TAG === 'string' && CONSTANTS.BUILD_TAG.length > 0);
});


test('gateway watchdog restart saat grinding aktif tapi tidak ada event >3 menit', () => {
    const now = 1_000_000;
    const state = {
        client: { isReady: () => true },
        config: { botStatus: { running: true, paused: false } },
        lastLucyCommandAt: now - 60_000,
        clientReadyAt: now - 300_000,
        clientLastEventAt: now - 200_000
    };
    assert.equal(shouldRestartGateway(state, now), true);
});

test('gateway watchdog tidak restart saat idle/paused/event baru', () => {
    const now = 1_000_000;
    const base = {
        client: { isReady: () => true },
        config: { botStatus: { running: true, paused: false } },
        lastLucyCommandAt: now - 60_000,
        clientReadyAt: now - 300_000,
        clientLastEventAt: now - 200_000
    };
    assert.equal(shouldRestartGateway({ ...base, lastLucyCommandAt: now - 20 * 60_000 }, now), false);
    assert.equal(shouldRestartGateway({ ...base, config: { botStatus: { running: true, paused: true } } }, now), false);
    assert.equal(shouldRestartGateway({ ...base, client: { isReady: () => false } }, now), false);
    assert.equal(shouldRestartGateway({ ...base, clientLastEventAt: now - 10_000 }, now), false);
    assert.equal(shouldRestartGateway({ ...base, clientDeleted: true }, now), false);
});


test('restart sesi saat probe linv tidak dibalas >60s dan tidak ada event', () => {
    const now = 1_000_000;
    const base = {
        client: { isReady: () => true },
        emergencyRecoveryActive: true,
        emergencyRecoveryPending: { channelId: 'c1', requestedAt: now - 70_000 },
        clientLastEventAt: now - 80_000
    };
    assert.equal(shouldRestartForRecovery(base, now), true);
    assert.equal(shouldRestartForRecovery({ ...base, emergencyRecoveryActive: false }, now), false);
    assert.equal(shouldRestartForRecovery({ ...base, emergencyRecoveryPending: null }, now), false);
    assert.equal(shouldRestartForRecovery({ ...base, clientLastEventAt: now - 10_000 }, now), false);
    assert.equal(shouldRestartForRecovery({ ...base, emergencyRecoveryPending: { channelId: 'c1', requestedAt: now - 10_000 } }, now), false);
});


test('backoff auto re-login eksponensial dengan batas 1 jam', () => {
    assert.equal(nextReconnectDelay(1), 300_000);
    assert.equal(nextReconnectDelay(2), 600_000);
    assert.equal(nextReconnectDelay(3), 1_200_000);
    assert.equal(nextReconnectDelay(4), 2_400_000);
    assert.equal(nextReconnectDelay(5), MAX_RETRY_MS);
    assert.equal(nextReconnectDelay(99), MAX_RETRY_MS);
    assert.equal(MAX_AUTO_RELOGIN_ATTEMPTS, 6);
});

test('auto re-login berhenti saat disabled', () => {
    const now = 2_000_000;
    const base = { clientDeleted: false, client: null, clientReadyAt: now - 999_999 };
    assert.equal(shouldReconnect({ ...base, clientAutoReloginDisabled: true }, now), false);
    assert.equal(shouldReconnect({ ...base, clientAutoReloginDisabled: false }, now), true);
});


test('toggle autoRelogin: default aktif, false mematikan', () => {
    assert.equal(autoReloginEnabled({}), true);
    assert.equal(autoReloginEnabled({ config: { settings: {} } }), true);
    assert.equal(autoReloginEnabled({ config: { settings: { autoRelogin: true } } }), true);
    assert.equal(autoReloginEnabled({ config: { settings: { autoRelogin: false } } }), false);
});
