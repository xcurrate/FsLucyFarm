const test = require('node:test');
const assert = require('node:assert/strict');
const Huntbot2 = require('../src/managers/Huntbot2');
const LUCY_ID = require('../src/constants').LUCY_BOT_ID;

function setup({ config = {}, ready = true, readyDelayMs, accountTier } = {}) {
    const sent = [];
    const channel = { send: async (cmd) => { sent.push({ cmd, via: 'channel' }); return {}; } };
    const state = {
        huntbotCommandDelayOverrideMs: 0,
        client: {
            isReady: () => ready,
            user: { id: 'me', username: 'neozen', displayName: 'neozen' },
            channels: { cache: { get: () => channel }, fetch: async () => null }
        },
        config: {
            accountTier,
            botStatus: { running: true, paused: false },
            settings: {
                huntbot2: Huntbot2.normalizeSettings({ enabled: true, channelId: 'hb-chan', duration: '1D', ...config })
            }
        }
    };
    const commandSender = {
        send: async (cmd, type, channelId, options) => {
            sent.push({ cmd, type, channelId, options, via: 'sender' });
            return true;
        }
    };
    const manager = Huntbot2(state, commandSender, { readyDelayMs });
    return { state, manager, sent };
}

test('normalizes Huntbot2 settings, free-form duration, and upgrade options', () => {
    assert.deepEqual(Huntbot2.normalizeSettings({ enabled: true, channelId: '123', duration: '5m', sellAnimals: true, upgradeEnabled: true, upgradeGain: '2D' }), {
        enabled: true, channelId: '123', duration: '5M', sellAnimals: true, keepAnimals: false, upgradeEnabled: true, upgradeGain: '2D'
    });
    assert.equal(Huntbot2.normalizeSettings({ duration: '3D' }).duration, '3D');
    assert.equal(Huntbot2.normalizeSettings({ duration: 'not-a-duration' }).duration, '1D');
    assert.equal(Huntbot2.normalizeSettings({ upgradeEnabled: true, upgradeGain: 'invalid gain' }).upgradeEnabled, false);
});
test('parses Lucy Huntbot return time', () => {
    assert.equal(Huntbot2.parseReturnTime('BEEP BOOP. dzula AKU AKAN KEMBALI DALAM 1M DENGAN 1 HEWAN'), '1M');
    assert.equal(Huntbot2.parseReturnTimeMs('BEEP BOOP. neozen AKU AKAN KEMBALI DALAM 12H54M DENGAN 1 HEWAN'), (12 * 60 + 54) * 60 * 1000);
    assert.equal(Huntbot2.parseReturnTimeMs('BEEP BOOP. neozen AKU AKAN KEMBALI DALAM 1M DENGAN 1 HEWAN'), 60 * 1000);
});
test('extracts image URL embedded in component text', () => {
    const msg = { content: '', attachments: { values: () => [] }, components: [{ components: [{ content: '[gambar](https://cdn.discordapp.com/attachments/123/abc.png?x=1)' }] }] };
    assert.equal(Huntbot2.extractImageUrl(msg), 'https://cdn.discordapp.com/attachments/123/abc.png?x=1');
});
test('finds confirmation button by custom id', () => {
    assert.deepEqual(Huntbot2.findButton([{ components: [{ custom_id: 'sac_confirm', disabled: false }] }], 'sac_confirm'), { custom_id: 'sac_confirm', disabled: false });
});

const lucyMessage = (content, overrides = {}) => ({
    id: `msg-${Math.random()}`,
    content,
    embeds: [],
    components: [],
    channel: { id: 'hb-chan' },
    guild: { members: { me: { displayName: 'neozen' } } },
    author: { id: LUCY_ID },
    ...overrides
});

test('trigger "siap berburu" memulai siklus lhb sesuai durasi', async () => {
    const { manager, sent } = setup({ config: { duration: '1D' }, readyDelayMs: 0 });
    const handled = await manager.handle(lucyMessage('Huntbot siap berburu, Tuan neozen!'));
    assert.equal(handled, true);

    // Pengiriman lhb dijadwalkan (bukan langsung), jadi tunggu timer-nya.
    await new Promise(resolve => setTimeout(resolve, 1700));
    assert.ok(sent.some(item => item.cmd === 'lhb 1D'), 'expected lhb 1D to be sent');
});

test('trigger "siap berburu" menunda 10 detik (default) sebelum siklus lhb', async () => {
    // Jeda default berasal dari konstanta CAPTCHA_RESUME_DELAY_MS (10 detik).
    assert.equal(require('../src/constants').CAPTCHA_RESUME_DELAY_MS, 10000);

    const { manager, sent } = setup({ config: { duration: '1D' }, readyDelayMs: 10000 });
    const handled = await manager.handle(lucyMessage('Huntbot siap berburu, Tuan neozen!'));
    assert.equal(handled, true);

    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(sent.some(item => item.cmd === 'lhb 1D'), false, 'lhb belum dikirim sebelum jeda 10 detik');

    manager.stop();
});

test('trigger "siap berburu" pada akun premium tidak menunda siklus lhb', async () => {
    const { manager, sent } = setup({ config: { duration: '1D' }, accountTier: 'premium' });
    const handled = await manager.handle(lucyMessage('Huntbot siap berburu, Tuan neozen!'));
    assert.equal(handled, true);

    // Tanpa jeda: lhb dijadwalkan dengan delay 0 sehingga terkirim hampir segera.
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.ok(sent.some(item => item.cmd === 'lhb 1D'), 'expected lhb 1D to be sent without captcha delay');

    manager.stop();
});

test('trigger "siap berburu" mengabaikan channel lain dan fitur nonaktif', async () => {
    const wrongChannel = setup();
    assert.equal(await wrongChannel.manager.handle(lucyMessage('siap berburu', { channel: { id: 'other' } })), false);

    const disabled = setup({ config: { enabled: false } });
    assert.equal(await disabled.manager.handle(lucyMessage('siap berburu')), false);
});

test('rutinitas startup mengirim lhb walau akun pause', async () => {
    const { manager, sent, state } = setup();
    state.config.botStatus = { running: false, paused: true };
    assert.equal(manager.start({ delayMs: 0 }), true);
    await new Promise(resolve => setTimeout(resolve, 50));
    const startupSend = sent.find(item => item.cmd === 'lhb 1D' && item.via === 'sender');
    assert.ok(startupSend, 'expected startup lhb via commandSender');
    assert.equal(startupSend.options?.allowWhilePaused, true);
    assert.equal(startupSend.options?.idleOnly, true, 'startup lhb should yield to main commands');
    assert.equal(startupSend.type, 'Huntbot2');
    assert.equal(startupSend.channelId, 'hb-chan');
});

test('rutinitas startup dilewati saat fitur nonaktif atau channel kosong', () => {
    assert.equal(setup({ config: { enabled: false } }).manager.start({ delayMs: 0 }), false);
    assert.equal(setup({ config: { channelId: '' } }).manager.start({ delayMs: 0 }), false);
});


test('mode simpan hewan: tidak mengirim lsell/lsac dan lanjut hunt', async () => {
    const { manager, sent } = setup({ config: { keepAnimals: true } });
    assert.equal(await manager.handle(lucyMessage('Beep boop. aku kembali')), true);
    assert.ok(!sent.some(item => item.cmd === 'lsac all' || item.cmd === 'lsell all'), 'tidak boleh sell/sacrifice');
    await new Promise(resolve => setTimeout(resolve, 3500));
    assert.ok(sent.some(item => item.cmd === 'lhb 1D'), 'lanjut hunt berikutnya');
    manager.stop();
});

test('mode simpan hewan: konfirmasi sacrifice/jual diabaikan', async () => {
    const { manager } = setup({ config: { keepAnimals: true } });
    const clicked = [];
    const sacMsg = lucyMessage('Konfirmasi pengorbanan rank', {
        components: [{ components: [{ custom_id: 'sac_confirm', disabled: false }] }],
        clickButton: async (id) => clicked.push(id)
    });
    assert.equal(await manager.handle(sacMsg), false);
    const sellMsg = lucyMessage('Konfirmasi jual rank', {
        components: [{ components: [{ custom_id: 'sell_confirm', disabled: false }] }],
        clickButton: async (id) => clicked.push(id)
    });
    assert.equal(await manager.handle(sellMsg), false);
    assert.deepEqual(clicked, []);
    manager.stop();
});


test('Waktu kembali menjadwalkan siklus lhb berikutnya', async () => {
    const { state, manager, sent } = setup({ config: { duration: '1D' } });
    state.huntbotReturnDelayOverrideMs = 20;
    const handled = await manager.handle(lucyMessage('BEEP BOOP. neozen AKU AKAN KEMBALI DALAM 1M DENGAN 1 HEWAN'));
    assert.equal(handled, true);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(sent.some(item => item.cmd === 'lhb 1D'), 'expected scheduled lhb 1D');
    manager.stop();
});


test('password prompt diproses tanpa bergantung nama in-game', async () => {
    const { manager } = setup();
    const handled = await manager.handle(lucyMessage('ini passwordmu: (tanpa gambar)'));
    assert.equal(handled, false);
    assert.ok(manager.getStatus().scheduledActions >= 1, 'retry password harus terjadwal');
    manager.stop();
});

test('DM huntbot selesai mengirim lucy autohunt', async () => {
    const { manager, sent } = setup();
    const handled = await manager.handle(lucyMessage(
        'huntbot sudah selesai berburu hewan silahkan gunakan command lucy autohunt untuk mengambil hasilnya!',
        { guild: null, channel: { id: 'dm-1', type: 'DM' } }
    ));
    assert.equal(handled, true);
    assert.ok(sent.some(item => item.cmd === 'lucy autohunt'), 'expected lucy autohunt');
    manager.stop();
});


test('Huntbot2 tetap mengirim lhb saat istirahat', async () => {
    const { state, manager, sent } = setup({ config: { duration: '1D' } });
    state.rest = { active: true };
    const handled = await manager.handle(lucyMessage('Huntbot siap berburu, Tuan neozen!'));
    assert.equal(handled, true);
    await new Promise(resolve => setTimeout(resolve, 1700));
    const lhb = sent.find(item => item.cmd === 'lhb 1D');
    assert.ok(lhb, 'lhb harus terkirim saat istirahat');
    assert.equal(lhb.options?.allowDuringRest, true, 'harus memakai allowDuringRest');
    manager.stop();
});


test('Huntbot command delay default 1 detik', () => {
    assert.equal(Huntbot2.COMMAND_DELAY_MS, 1000);
});


test('DM huntbot selesai dengan emoji/backtick tetap mengirim lucy autohunt', async () => {
    const { manager, sent } = setup();
    const handled = await manager.handle(lucyMessage(
        '🎉 **|** huntbot sudah selesai berburu hewan silahkan gunakan command `lucy autohunt` untuk mengambil hasilnya!..',
        { guild: null, channel: { id: 'dm-1', type: 'DM' } }
    ));
    assert.equal(handled, true);
    assert.ok(sent.some(item => item.cmd === 'lucy autohunt'), 'expected lucy autohunt');
});


test('durationMsFromText menghitung durasi lhb', () => {
    assert.equal(Huntbot2.durationMsFromText('1D'), 86400000);
    assert.equal(Huntbot2.durationMsFromText('12H'), 43200000);
    assert.equal(Huntbot2.durationMsFromText('30M'), 1800000);
    assert.equal(Huntbot2.durationMsFromText('bad'), 86400000);
});

test('Poll DM otomatis mengirim lucy autohunt saat event DM terlewat', async () => {
    const { state, manager, sent } = setup();
    state.huntbotDmPollIntervalOverrideMs = 10;
    const done = lucyMessage(
        '🎉 **|** huntbot sudah selesai berburu hewan silahkan gunakan command `lucy autohunt` untuk mengambil hasilnya!..',
        { createdTimestamp: Date.now() }
    );
    const dm = { id: 'dm-1', messages: { fetch: async () => new Map([['done', done]]) } };
    state.client.users = { createDM: async () => dm };
    manager.startDmPoll(1000);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.ok(sent.some(item => item.cmd === 'lucy autohunt'), 'expected lucy autohunt via poll');
    manager.stop();
});
