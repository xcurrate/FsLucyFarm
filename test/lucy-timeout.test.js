const test = require('node:test');
const assert = require('node:assert/strict');

const CONSTANTS = require('../src/constants');
const createCommandSender = require('../src/managers/command');

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const LUCY_ID = CONSTANTS.LUCY_BOT_ID;
const SELF_USERNAME = 'Tester';

function createSender({ timeoutMs = 300 } = {}) {
    const original = CONSTANTS.RESPONSE_TIMEOUT_MS;
    CONSTANTS.RESPONSE_TIMEOUT_MS = timeoutMs;

    let emit = null;
    let emitUpdate = null;
    let pausedReason = null;

    const state = {
        accountId: 'acc-test',
        accountUsername: SELF_USERNAME,
        config: { botStatus: { running: true, paused: false }, otherCommands: [] },
        nextAt: {},
        loops: {},
        otherCommandDelays: {},
        rest: { active: false },
        monsterCatchPaused: false,
        client: {
            isReady: () => true,
            user: { id: 'self', username: SELF_USERNAME, tag: `${SELF_USERNAME}#0001` },
            channels: { cache: new Map() },
            guilds: { cache: new Map() },
            on: (evt, fn) => {
                if (evt === 'messageCreate') emit = fn;
                if (evt === 'messageUpdate') emitUpdate = fn;
            },
            removeListener: () => {}
        },
        persistConfig: () => {}
    };
    state.client.channels.cache.set('c1', {
        id: 'c1',
        sendTyping: async () => {},
        send: async () => {}
    });

    const emergencyHandler = { pause: (reason) => { pausedReason = reason; } };
    const sender = createCommandSender(state, emergencyHandler);

    const lucyMsg = (over = {}) => ({
        author: { id: LUCY_ID },
        channel: { id: 'c1' },
        content: '',
        embeds: [],
        createdTimestamp: Date.now(),
        ...over
    });

    return {
        state,
        sender,
        lucyMsg,
        get emit() { return emit; },
        get emitUpdate() { return emitUpdate; },
        get pausedReason() { return pausedReason; },
        restore: () => { CONSTANTS.RESPONSE_TIMEOUT_MS = original; }
    };
}

test('Lucy message containing our server nickname cancels the 40s timeout', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.ok(state.lucyResponseTimeout, 'timeout armed after send');

        ctx.emit(ctx.lucyMsg({ content: `öh kamu **${SELF_USERNAME}**! ada minta?` }));
        await wait(20);
        assert.equal(state.lucyResponseTimeout, null, 'nickname in message clears the timeout');
        assert.equal(state.config.botStatus.paused, false);
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('Lucy embed containing our account username cancels the timeout', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.ok(state.lucyResponseTimeout, 'timeout armed');

        ctx.emit(ctx.lucyMsg({ embeds: [{ description: `Inventory ${SELF_USERNAME}` }] }));
        await wait(20);
        assert.equal(state.lucyResponseTimeout, null, 'username in embed clears the timeout');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('Lucy message in another channel does NOT cancel the timeout', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.ok(state.lucyResponseTimeout, 'timeout armed');

        ctx.emit(ctx.lucyMsg({ channel: { id: 'channel-lain' }, content: SELF_USERNAME }));
        await wait(20);
        assert.ok(state.lucyResponseTimeout, 'timeout still armed: wrong channel');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('Lucy message without our username does NOT cancel the timeout', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.ok(state.lucyResponseTimeout, 'timeout armed');

        ctx.emit(ctx.lucyMsg({ content: 'hai teman-teman semua!' }));
        await wait(20);
        assert.ok(state.lucyResponseTimeout, 'timeout still armed: no username in message');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('no Lucy response within timeout pauses only this account', async () => {
    const ctx = createSender({ timeoutMs: 150 });
    const { state, sender, restore } = ctx;
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.ok(state.lucyResponseTimeout, 'timeout armed');
        await wait(300);
        assert.equal(ctx.pausedReason, 'TIMEOUT 0.15s (Lucy No Response)', 'emergency pause fires');
        assert.equal(state.lucyResponseTimeout, null, 'timeout cleared after firing');
    } finally {
        restore();
    }
});

test('Other Command timeout does not register a Lucy retry action', async () => {
    const { state, sender, restore } = createSender();
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.equal(state.lucyCooldownLastAction, undefined);
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('pair lb/lh (Other Command 4/5) berjalan berurutan di antrian aksi Lucy, tanpa retry cooldown', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    try {
        // Simulasikan lb lalu lh masuk ke antrian yang sama (serial), bukan tumpang tindih.
        const order = [];
        const p1 = sender.runLucyAction(async () => { order.push('lb-start'); await wait(60); order.push('lb-end'); }, { skipRetry: true });
        const p2 = sender.runLucyAction(async () => { order.push('lh-start'); await wait(10); order.push('lh-end'); }, { skipRetry: true });
        await Promise.all([p1, p2]);
        assert.deepEqual(order, ['lb-start', 'lb-end', 'lh-start', 'lh-end'], 'aksi berjalan satu per satu (serial)');

        // Kirim pair lewat sender.send -> harus lewat runLucyAction dengan skipRetry,
        // sehingga cooldownLastAction TIDAK diisi (mencegah retry duplikat lh).
        await sender.send('lb', 'Other Command 4', 'c1');
        assert.equal(state.lucyCooldownLastAction, undefined, 'pair tidak mendaftarkan retry action');
        await sender.send('lh', 'Other Command 5', 'c1');
        assert.equal(state.lucyCooldownLastAction, undefined, 'pair tidak mendaftarkan retry action');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('nama in-game di Gems -> Account Name membatalkan timeout', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    state.config.settings = { gems: { accountName: 'neo' } };
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.ok(state.lucyResponseTimeout, 'timeout armed');

        ctx.emit(ctx.lucyMsg({ content: '**🌱 | neo**, hunt diperkuat oleh ...' }));
        await wait(20);
        assert.equal(state.lucyResponseTimeout, null, 'nama in-game membatalkan timeout');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('nickname server dari members.me membatalkan timeout', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');

        ctx.emit(ctx.lucyMsg({
            content: '**🌱 | neo**, hunt diperkuat oleh ...',
            guild: { members: { me: { displayName: 'neo' } } }
        }));
        await wait(20);
        assert.equal(state.lucyResponseTimeout, null);
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('fetch member fallback membatalkan timeout saat nickname belum cache', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');

        ctx.emit(ctx.lucyMsg({
            content: '**🌱 | neo**, halo semua',
            guild: { members: { fetch: async () => ({ displayName: 'neo' }) } }
        }));
        await wait(30);
        assert.equal(state.lucyResponseTimeout, null);
        assert.equal(state.ownServerDisplayName, 'neo');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('global display name membatalkan timeout', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    state.client.user.globalName = 'neo';
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');

        ctx.emit(ctx.lucyMsg({ content: '**🌱 | neo**, hunt diperkuat oleh ...' }));
        await wait(20);
        assert.equal(state.lucyResponseTimeout, null);
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('nama in-game "neo" cocok longgar dengan username nnneozen', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    state.client.user.username = 'nnneozen';
    state.client.user.tag = 'nnneozen#0001';
    state.accountUsername = 'nnneozen';
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.ok(state.lucyResponseTimeout, 'timeout armed');

        ctx.emit(ctx.lucyMsg({ content: '**🌱 | neo**, hunt diperkuat oleh ...' }));
        await wait(20);
        assert.equal(state.lucyResponseTimeout, null, 'nama in-game cocok longgar');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('pesan Lucy kosong tidak membatalkan timeout dan tidak error', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.ok(state.lucyResponseTimeout, 'timeout armed');

        ctx.emit(ctx.lucyMsg({ content: '' }));
        await wait(20);
        assert.ok(state.lucyResponseTimeout, 'timeout tetap aktif untuk pesan kosong');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('getOwnServerUsername tidak menghasilkan duplikat', () => {
    const ctx = createSender();
    ctx.state.client.user.username = 'nnneozen';
    ctx.state.client.user.tag = 'nnneozen#0001';
    ctx.state.accountUsername = 'nnneozen';
    const names = ctx.sender.getOwnServerUsername({});
    assert.equal(new Set(names).size, names.length);
});

test('teks Lucy di components (type 10) membatalkan timeout', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.ok(state.lucyResponseTimeout, 'timeout armed');

        ctx.emit(ctx.lucyMsg({
            content: '',
            components: [{ type: 17, components: [{ type: 10, content: '**🌱 | Tester**, hunt diperkuat ...' }] }]
        }));
        await wait(20);
        assert.equal(state.lucyResponseTimeout, null, 'teks components membatalkan timeout');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('pesan matchmaking Lucy tanpa nama membatalkan timeout', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.ok(state.lucyResponseTimeout, 'timeout armed');

        ctx.emit(ctx.lucyMsg({ content: '## ⚔️ mencari lawan... -# mencari lawan yang sepadan untuk **sekian, terimakasih** **tim kamu** • lv.82' }));
        await wait(20);
        assert.equal(state.lucyResponseTimeout, null, 'pola matchmaking membatalkan timeout');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('timeout dibatalkan via REST jika balasan Lucy ada di channel', async () => {
    const ctx = createSender({ timeoutMs: 200 });
    const { state, sender, restore } = ctx;
    const channel = state.client.channels.cache.get('c1');
    channel.messages = {
        fetch: async () => new Map([
            ['m1', {
                id: 'm1',
                author: { id: LUCY_ID },
                createdTimestamp: Date.now(),
                content: '**🌱 | Tester**, hunt diperkuat oleh ...',
                embeds: [],
                components: []
            }]
        ])
    };
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        await wait(350);
        assert.equal(state.lucyResponseTimeout, null);
        assert.equal(ctx.pausedReason, null, 'tidak pause karena balasan ditemukan via REST');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});

test('istirahat: command biasa ditahan, Huntbot2 dengan allowDuringRest tetap terkirim', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    state.rest = { active: true };
    try {
        const blocked = await sender.send('!minta', 'Other Command 1', 'c1');
        assert.equal(blocked, false, 'command biasa harus ditahan saat istirahat');

        const allowed = await sender.send('lhb 1D', 'Huntbot2', 'c1', { allowDuringRest: true });
        assert.equal(allowed, true, 'Huntbot2 harus tetap terkirim saat istirahat');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});


test('messageUpdate (edit Lucy) juga membatalkan timeout', async () => {
    const ctx = createSender();
    const { state, sender, restore } = ctx;
    try {
        await sender.send('!minta', 'Other Command 1', 'c1');
        assert.ok(state.lucyResponseTimeout, 'timeout armed');

        ctx.emitUpdate(null, ctx.lucyMsg({ content: `**🌱 | ${SELF_USERNAME}**, hunt diperkuat ...` }));
        await wait(20);
        assert.equal(state.lucyResponseTimeout, null, 'edit Lucy membatalkan timeout');
    } finally {
        if (state.lucyResponseTimeout) clearTimeout(state.lucyResponseTimeout);
        restore();
    }
});
