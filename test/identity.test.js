const test = require('node:test');
const assert = require('node:assert/strict');
const { buildIdentity, normalizeIdentity, IDENTITIES } = require('../src/identity');

test('identitas default chrome', () => {
    const id = buildIdentity('chrome');
    assert.equal(id.name, 'chrome');
    assert.equal(id.properties.browser, 'Chrome');
    assert.equal(id.properties.os, 'Windows');
    assert.match(id.properties.browser_user_agent, /Chrome\//);
});

test('identitas discord_desktop sesuai token app Windows', () => {
    const id = buildIdentity('discord_desktop');
    assert.equal(id.properties.browser, 'Discord Client');
    assert.equal(id.properties.os, 'Windows');
    assert.equal(id.properties.client_version, '1.0.9275');
    assert.match(id.properties.browser_user_agent, /discord\/1\.0\.9275/);
});

test('identitas android sesuai token HP/Termux', () => {
    const id = buildIdentity('android');
    assert.equal(id.properties.browser, 'Discord Android');
    assert.equal(id.properties.os, 'Android');
});

test('normalizeIdentity fallback ke chrome', () => {
    assert.equal(normalizeIdentity('tidak-ada'), 'chrome');
    assert.equal(normalizeIdentity(''), 'chrome');
    assert.equal(normalizeIdentity(undefined), 'chrome');
    assert.equal(normalizeIdentity('brave'), 'brave');
});

test('superProperties base64 memuat browser/os yang dipilih', () => {
    const id = buildIdentity('firefox');
    const decoded = JSON.parse(Buffer.from(id.superProperties, 'base64').toString('utf8'));
    assert.equal(decoded.browser, 'Firefox');
    assert.equal(decoded.os, 'Windows');
    assert.equal(decoded.browser_user_agent, id.properties.browser_user_agent);
});

test('semua identitas punya label dan field wajib', () => {
    for (const [key, id] of Object.entries(IDENTITIES)) {
        assert.ok(id.label, key);
        assert.ok(id.browser, key);
        assert.ok(id.os, key);
        assert.ok(id.userAgent, key);
    }
});


test('custom UA Chrome Android dideteksi browser/os dengan benar', () => {
    const ua = 'Mozilla/5.0 (Linux; Android 10; Redmi Note 8 Build/QQ3A.200805.001) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/161.0.8219.7 Mobile Safari/537.36';
    const id = buildIdentity('chrome_android', ua);
    assert.equal(id.name, 'custom');
    assert.equal(id.properties.browser, 'Chrome');
    assert.equal(id.properties.os, 'Android');
    assert.equal(id.properties.os_version, '10');
    assert.equal(id.properties.browser_version, '161.0.8219.7');
    assert.equal(id.properties.browser_user_agent, ua);
});
