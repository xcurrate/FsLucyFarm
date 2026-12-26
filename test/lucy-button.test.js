const test = require('node:test');
const assert = require('node:assert/strict');
const { clickLucyButton } = require('../src/managers/lucyButton');

test('clickLucyButton memakai clickButton normal', async () => {
    const clicks = [];
    const msg = { clickButton: async id => { clicks.push(id); return 'ok'; } };
    const result = await clickLucyButton(msg, 'adv:x', {
        directSender: async () => { throw new Error('should not be used'); }
    });
    assert.equal(result, 'ok');
    assert.deepEqual(clicks, ['adv:x']);
});

test('clickLucyButton fallback interaksi langsung saat tombol tidak ditemukan', async () => {
    const msg = { clickButton: async () => { throw new Error('Button adv:x not found on message 1'); } };
    let directId = null;
    const result = await clickLucyButton(msg, 'adv:x', {
        directSender: async (_msg, id) => { directId = id; return 'direct'; }
    });
    assert.equal(result, 'direct');
    assert.equal(directId, 'adv:x');
});

test('clickLucyButton melempar error selain not-found', async () => {
    const msg = { clickButton: async () => { throw new Error('boom'); } };
    await assert.rejects(
        () => clickLucyButton(msg, 'adv:x', { directSender: async () => 'direct' }),
        /boom/
    );
});

test('clickLucyButton langsung direct bila msg tidak punya clickButton', async () => {
    let directId = null;
    const result = await clickLucyButton({}, 'adv:y', {
        directSender: async (_msg, id) => { directId = id; return 'direct'; }
    });
    assert.equal(result, 'direct');
    assert.equal(directId, 'adv:y');
});


test('clickLucyButton menganggap respons timeout sebagai sukses', async () => {
    const msg = { clickButton: async () => { throw new Error('Interaction 1 did not get a response within 5000ms'); } };
    const result = await clickLucyButton(msg, 'adv:x', {
        directSender: async () => { throw new Error('should not be used'); }
    });
    assert.equal(result, undefined);
});
