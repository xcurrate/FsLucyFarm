const test = require('node:test');
const assert = require('node:assert/strict');
const createVoiceManager = require('../src/managers/voice');
const { shouldRejoinVoice } = createVoiceManager;

test('voice watchdog rejoin saat koneksi hilang/destroyed/disconnected', () => {
    const state = { voiceWantedChannelId: 'vc-1', client: { isReady: () => true } };
    assert.equal(shouldRejoinVoice(state, null), true);
    assert.equal(shouldRejoinVoice(state, { state: { status: 'destroyed' } }), true);
    assert.equal(shouldRejoinVoice(state, { state: { status: 'disconnected' } }), true);
    assert.equal(shouldRejoinVoice(state, { state: { status: 'ready' } }), false);
});

test('voice watchdog tidak rejoin tanpa target / client belum ready', () => {
    assert.equal(shouldRejoinVoice({ voiceWantedChannelId: '', client: { isReady: () => true } }, null), false);
    assert.equal(shouldRejoinVoice({ voiceWantedChannelId: 'vc-1', client: { isReady: () => false } }, null), false);
});

test('stopVoiceWatchdog membersihkan target dan timer', () => {
    const state = {
        voiceWantedChannelId: 'vc-1',
        voiceWantedGuildId: 'g-1',
        voiceWatchdog: setInterval(() => {}, 1000)
    };
    const voice = createVoiceManager(state, { save: () => {} });
    voice.stopVoiceWatchdog();
    assert.equal(state.voiceWatchdog, null);
    assert.equal(state.voiceWantedChannelId, null);
    assert.equal(state.voiceWantedGuildId, null);
});
