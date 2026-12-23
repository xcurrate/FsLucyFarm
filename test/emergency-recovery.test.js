const test = require('node:test');
const assert = require('node:assert/strict');
const createEmergencyManager = require('../src/managers/emergency');
const CONSTANTS = require('../src/constants');

function setup({ gemsAccountName = '', displayName = null, fetchName = null, content = '**====== Inventaris neo ======**', components = [], firstProbeMs = null } = {}) {
    let listener = null;
    let updateListener = null;
    let started = 0;
    const sent = [];
    const state = {
        accountId: 'acc-test',
        accountUsername: 'nnneozen',
        lastLucyCommandChannelId: 'c1',
        config: {
            botStatus: { running: true, paused: false },
            settings: { gems: { accountName: gemsAccountName } }
        },
        client: {
            isReady: () => true,
            user: { id: 'self', username: 'nnneozen', tag: 'nnneozen#0001' },
            channels: { cache: new Map([['c1', { id: 'c1', send: async content => { sent.push(content); } }]]) },
            on: (evt, fn) => {
                if (evt === 'messageCreate') listener = fn;
                if (evt === 'messageUpdate') updateListener = fn;
            },
            removeListener: () => {}
        }
    };
    const loopManager = { stopAll: () => {}, startAll: () => { started += 1; } };
    if (firstProbeMs !== null) state.emergencyFirstProbeMs = firstProbeMs;
    const manager = createEmergencyManager(state, { save: () => {} }, loopManager);
    manager.pause('test');
    state.emergencyRecoveryPending = { channelId: 'c1', requestedAt: 0 };

    const msg = {
        author: { id: CONSTANTS.LUCY_BOT_ID },
        channel: { id: 'c1' },
        content,
        components,
        embeds: [],
        createdTimestamp: Date.now()
    };
    if (displayName) msg.guild = { members: { me: { displayName } } };
    if (fetchName) msg.guild = { members: { fetch: async () => ({ displayName: fetchName }) } };

    return { state, manager, sent, emit: () => listener(msg), emitUpdate: () => updateListener(null, msg), getStarted: () => started };
}

test('recovery linv resume saat nama in-game di Gems -> Account Name cocok', () => {
    const ctx = setup({ gemsAccountName: 'neo' });
    ctx.emit();
    assert.equal(ctx.getStarted(), 1);
    assert.equal(ctx.state.emergencyRecoveryActive, false);
    ctx.manager.cancelRecovery();
});

test('recovery linv resume saat nickname server cocok', () => {
    const ctx = setup({ displayName: 'neo' });
    ctx.emit();
    assert.equal(ctx.getStarted(), 1);
    ctx.manager.cancelRecovery();
});

test('recovery linv fetch nickname fallback saat belum cache', async () => {
    const ctx = setup({ fetchName: 'neo2', content: '**====== Daftar neo2 ======**' });
    ctx.emit();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(ctx.getStarted(), 1);
    assert.equal(ctx.state.ownServerDisplayName, 'neo2');
    ctx.manager.cancelRecovery();
});

test('recovery linv cocok longgar "neo" vs nnneozen', () => {
    const ctx = setup({});
    ctx.emit();
    assert.equal(ctx.getStarted(), 1);
    assert.equal(ctx.state.emergencyRecoveryActive, false);
    ctx.manager.cancelRecovery();
});

test('recovery linv mengabaikan pesan Lucy kosong', () => {
    const ctx = setup({ content: '' });
    ctx.emit();
    assert.equal(ctx.getStarted(), 0);
    assert.equal(ctx.state.emergencyRecoveryActive, true);
    ctx.manager.cancelRecovery();
});


test('recovery linv membaca teks di components (type 10)', () => {
    const ctx = setup({
        content: '',
        components: [{ type: 17, components: [{ type: 10, content: '**====== Inventaris neo ======**' }] }]
    });
    ctx.emit();
    assert.equal(ctx.getStarted(), 1);
    assert.equal(ctx.state.emergencyRecoveryActive, false);
    ctx.manager.cancelRecovery();
});


test('pause mengirim probe linv pertama lebih cepat', async () => {
    const ctx = setup({ firstProbeMs: 20 });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(ctx.sent, ['linv']);
    ctx.manager.cancelRecovery();
});

test('recovery linv resume pada reminder Lucy tanpa nama', () => {
    const ctx = setup({ content: '<:lucy_uwu:1550898849118294016> **|** hunt/battle sudah siap, semangat grindingnya<3' });
    ctx.emit();
    assert.equal(ctx.getStarted(), 1);
    ctx.manager.cancelRecovery();
});


test('recovery linv resume saat balasan datang sebagai edit', () => {
    const ctx = setup({ content: '**====== Inventaris neo ======**' });
    ctx.emitUpdate();
    assert.equal(ctx.getStarted(), 1);
    ctx.manager.cancelRecovery();
});
