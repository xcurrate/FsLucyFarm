const appConstants = require('../constants');

module.exports = {
    // Ambil dari sumber yang sama agar dashboard & log menampilkan build identik.
    BUILD_TAG: appConstants.BUILD_TAG,
    DEFAULT_PORT: 4002,
    MAX_LOG_LINES: 15,
    LOG_REFRESH_INTERVAL_MS: 1000,
    REDIRECT_DELAY_SECONDS: 1,
    CONFIG_FILE: 'config.json',
    PROFILES_META_FILE: 'profiles/meta.json'
};
