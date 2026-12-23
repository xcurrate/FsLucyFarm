const test = require('node:test');
const assert = require('node:assert/strict');
const createSettingsTabs = require('../src/dashboard/ui/settingsTabs');
const createConfigManager = require('../src/dashboard/services/configManager');
const CONSTANTS = require('../src/constants');

function baseConfig() {
    const cm = createConfigManager({
        configPath: 'unused.json',
        fileService: { readJson: () => ({}), writeJson: () => true },
        CONSTANTS
    });
    const config = cm.ensureShape({ token: '', settings: {} });
    config.otherCommands = [];
    config.viewingProfileId = '';
    return config;
}

function render(props = {}) {
    const tabs = createSettingsTabs({ escapeHtml: value => String(value ?? '') });
    return tabs.renderSettingsTabs({
        config: baseConfig(),
        lucyControl: {},
        boss2: {},
        gems: {},
        adventure: {},
        monsterCatcher: {},
        messageDebug: {},
        voice: {},
        viewingProfileName: '',
        ...props
    });
}

test('sidebar dashboard menampilkan build tag dan versi', () => {
    const html = render({ buildTag: '2026-12-21-loose-name', appVersion: '2.0.0' });
    assert.match(html, /class="sidebar-build"/);
    assert.match(html, /2026-12-21-loose-name/);
    assert.match(html, /v2\.0\.0/);
});

test('sidebar build fallback ke unknown bila tag kosong', () => {
    const html = render();
    assert.match(html, /🧩 unknown/);
});

test('dashboard BUILD_TAG sama dengan app BUILD_TAG', () => {
    const appConstants = require('../src/constants');
    const dashboardConstants = require('../src/dashboard/constants');
    assert.equal(dashboardConstants.BUILD_TAG, appConstants.BUILD_TAG);
    assert.ok(dashboardConstants.BUILD_TAG && dashboardConstants.BUILD_TAG !== 'unknown');
});
