const test = require('node:test');
const assert = require('node:assert/strict');
const { startupWaitMs, DEFAULT_STARTUP_DELAY_MS } = require('../src/core/accountRuntime');

test('startupWaitMs menghitung sisa jeda setelah ready', () => {
    const now = 1_000_000;
    assert.equal(DEFAULT_STARTUP_DELAY_MS, 7000);
    assert.equal(startupWaitMs(now - 1000, 7000, now), 6000);
    assert.equal(startupWaitMs(now - 8000, 7000, now), 0);
    assert.equal(startupWaitMs(0, 7000, now), 7000);
    assert.equal(startupWaitMs(now, 0, now), 0);
});

test('startupWaitMs membatasi delay maksimal 60 detik', () => {
    const now = 1_000_000;
    assert.equal(startupWaitMs(now, 999999, now), 60000);
});
