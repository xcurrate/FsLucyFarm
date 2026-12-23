const test = require('node:test');
const assert = require('node:assert/strict');
const { looksLikeLucyReply } = require('../src/utils');

test('mengenali pola balasan Lucy yang tidak memuat nama akun', () => {
    assert.equal(looksLikeLucyReply('## ⚔️ mencari lawan... -# mencari lawan yang sepadan'), true);
    assert.equal(looksLikeLucyReply('<:lucy_uwu> **|** hunt/battle sudah siap, semangat'), true);
    assert.equal(looksLikeLucyReply('**🌱 | neo**, hunt diperkuat oleh ...'), true);
    assert.equal(looksLikeLucyReply('Kamu menemukan: :bee: :beetle:'), true);
    assert.equal(looksLikeLucyReply('pelan-pelan, cooldown dulu'), true);
    assert.equal(looksLikeLucyReply('hello world'), false);
    assert.equal(looksLikeLucyReply(''), false);
});
