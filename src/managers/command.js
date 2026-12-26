const CONSTANTS = require('../constants');
const log = require('../../logger');
const { sleep, randomInt, accountPrefix, looksLikeLucyReply } = require('../utils');
const statsService = require('../services/stats');

// Lucy sering mengirim teks di Components V2 (type 10), bukan di `content`.
const collectComponentTexts = (node, output = []) => {
    if (!node || typeof node !== 'object') return output;
    if (node.type === 10 && typeof node.content === 'string') output.push(node.content);
    for (const value of (Array.isArray(node) ? node : Object.values(node))) {
        collectComponentTexts(value, output);
    }
    return output;
};

module.exports = (state, emergencyHandler) => ({
    async runLucyAction(action, options = {}) {
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        // Aksi "idleOnly" (mis. rutinitas lhb Huntbot2) menunggu antrian diam dulu,
        // supaya command utama (Custom Command, Adventure, Gems, ...) tetap
        // didahulukan; setelah itu barulah masuk antrian normal (berurutan).
        if (options.idleOnly) await this.waitForLucyQueueIdle(options.idleMs, options.maxWaitMs);
        const previous = state.lucyActionQueue || Promise.resolve();
        let release;
        state.lucyActionQueue = new Promise(resolve => { release = resolve; });
        state.lucyActionPending = Number(state.lucyActionPending || 0) + 1;
        await previous;
        try {
            const remaining = (state.lucyCooldownUntil || 0) - Date.now();
            if (remaining > 0) await wait(remaining + 1500);
            if (!options.skipRetry) state.lucyCooldownLastAction = action;
            return await action();
        } finally {
            state.lucyActionPending = Math.max(0, Number(state.lucyActionPending || 0) - 1);
            release();
        }
    },

    // Klik tombol (interaction) tidak perlu menunggu cooldown command teks
    // ("Pelan-pelan dan coba lagi command-nya"), jadi pakai antrian terpisah.
    // Tetap berurutan antar-klik agar tidak menumpuk.
    async runLucyClick(action) {
        const previous = state.lucyClickQueue || Promise.resolve();
        let release;
        state.lucyClickQueue = new Promise(resolve => { release = resolve; });
        await previous;
        try {
            return await action();
        } finally {
            release();
        }
    },

    // Menunggu antrian aksi Lucy kosong selama `idleMs` berturut-turut. Dipakai
    // aksi prioritas rendah agar tidak menyerobot command utama yang sedang jalan.
    waitForLucyQueueIdle(idleMs = 800, maxWaitMs = 90000) {
        const grace = Math.max(0, Number(idleMs) || 0);
        const deadline = Date.now() + Math.max(0, Number(maxWaitMs) || 0);
        return new Promise(resolve => {
            let quietSince = null;
            const tick = () => {
                if (Number(state.lucyActionPending || 0) === 0) {
                    if (quietSince === null) quietSince = Date.now();
                    if (Date.now() - quietSince >= grace) return resolve(true);
                } else {
                    quietSince = null;
                }
                if (Date.now() >= deadline) return resolve(false);
                setTimeout(tick, 250);
            };
            tick();
        });
    },

    async handleLucyCooldownMessage(msg) {
        if (String(msg?.author?.id || '') !== CONSTANTS.LUCY_BOT_ID) return false;
        const embeds = (msg.embeds || []).flatMap(embed => [embed.title, embed.description, ...(embed.fields || []).flatMap(field => [field.name, field.value])]);
        const components = msg.components || [];
        const text = [msg.content || '', ...embeds, JSON.stringify(components)].join('\n');
        const match = text.match(/Pelan-pelan dan coba lagi command-nya\s*<t:(\d+):R>/i);
        if (!match) return false;
        const timestamp = Number(match[1]) * 1000;
        const remaining = timestamp - Date.now();
        if (!Number.isFinite(timestamp) || remaining <= 0) return false;
        state.lucyCooldownUntil = Math.max(state.lucyCooldownUntil || 0, timestamp);
        if (state.lucyCooldownTimer) clearTimeout(state.lucyCooldownTimer);
        const retryAction = state.lucyCooldownLastAction;
        if (typeof retryAction === 'function') {
            const delay = Math.max(0, state.lucyCooldownUntil - Date.now()) + 1500;
            log.warn(`${accountPrefix(state)}⏱️ Lucy cooldown terdeteksi. Mengulang aksi setelah ${Math.ceil(delay / 1000)} detik.`);
            state.lucyCooldownTimer = setTimeout(async () => {
                state.lucyCooldownTimer = null;
                try {
                    await this.runLucyAction(retryAction);
                } catch (error) {
                    log.error(`${accountPrefix(state)}❌ Retry aksi Lucy gagal: ${error.message || error}`);
                }
            }, delay);
        }
        return true;
    },

    async send(cmd, type = '', targetChannelId = '', options = {}) {
        const sendAction = () => this.sendRaw(cmd, type, targetChannelId, options);
        // Pair Command Tetap (lb/lh): harus berurutan dalam antrian aksi Lucy agar
        // tidak bertabrakan dengan Adventure/Gems; TANPA retry cooldown (agar tidak
        // mengirim duplikat lh saat Lucy meminta "pelan-pelan").
        if (type === 'Other Command 4' || type === 'Other Command 5') {
            return this.runLucyAction(sendAction, { skipRetry: true });
        }
        if (/^(Adventure|Gems|Daily|Cookie|Blackjack)/i.test(String(type))) return this.runLucyAction(sendAction);
        // Huntbot2 berbagi antrian aksi Lucy yang sama. Rutinitas startup lhb
        // (idleOnly) menunggu antrian diam dulu agar command utama diprioritaskan,
        // lalu tetap berurutan; tanpa retry cooldown agar lhb tidak terkirim ganda.
        if (String(type) === 'Huntbot2') {
            return this.runLucyAction(sendAction, options.idleOnly
                ? { idleOnly: true, idleMs: options.idleMs, maxWaitMs: options.maxWaitMs, skipRetry: true }
                : {});
        }
        return sendAction();
    },

    async sendRaw(cmd, type = '', targetChannelId = '', options = {}) {
        const allowWhilePaused = options.allowWhilePaused === true;
        if (state.monsterCatchPaused && options.allowDuringMonsterCatch !== true) {
            log.warn(`${accountPrefix(state)}🐾 Command [${cmd}] ditahan: Monster Catcher sedang aktif.`);
            return false;
        }
        if (state.rest?.active && options.allowDuringRest !== true) {
            log.info(`${accountPrefix(state)}😴 Command [${cmd}] ditahan: sedang istirahat.`);
            return false;
        }
        if ((state.config.botStatus.paused || !state.config.botStatus.running) && !state.isStartupReadyRoutine && !allowWhilePaused) return false;
        if (!state.client?.isReady()) return false;

        const requestedChannelId = String(targetChannelId || '').trim();
        if (!requestedChannelId) return false;

        const channel = state.client.channels.cache.get(requestedChannelId);
        if (!channel) return false;

        await channel.sendTyping();
        await sleep(randomInt(CONSTANTS.MIN_TYPING_DELAY, CONSTANTS.MAX_TYPING_DELAY));

        const maxRetries = 2;
        let lastError = null;

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                const sentMessage = await channel.send(cmd);
                statsService.recordCommand(state, cmd, type);
                state.lucyCommandSentAt = Number(sentMessage?.createdTimestamp) || Date.now();
                const dynamicEnabled = state.config?.settings?.lucyControl?.dynamicChannel === true;
                const dynamicId = dynamicEnabled ? String(state.dynamicChannelId || '').trim() : '';
                log.info(`${accountPrefix(state)}📨 Sent: ${cmd} [${type}] ch=${channel.id} msg=${sentMessage?.id || '-'} dynamic=${dynamicEnabled ? (dynamicId || 'empty') : 'off'}`);

                if (String(type).startsWith('Other Command')) {
                    // Simpan channel yang dipakai Custom Command agar recovery linv mengecek server yang sama.
                    state.lastLucyCommandChannelId = channel.id;
                    state.lastLucyCommandAt = Date.now();
                    // Timer 60s: jika Lucy tidak merespons, emergency pause akun ini
                    // lalu probe linv tiap 10 menit akan melanjutkan slot yang sama.
                    this.setLucyResponseTimeout(type);
                }
                return true;
            } catch (e) {
                lastError = e;

                const isRateLimit = e.code === 429 || (e.message && e.message.toLowerCase().includes('rate limit'));
                const isNetworkError = e.code === 'ECONNRESET' || e.code === 'ETIMEDOUT' || e.message?.includes('fetch');

                if (attempt < maxRetries && (isRateLimit || isNetworkError)) {
                    const delay = 1500 * attempt;
                    log.warn(`${accountPrefix(state)}⚠️ Gagal kirim command [${cmd}] (attempt ${attempt}/${maxRetries}). Retrying in ${delay}ms... (${e.message})`);
                    await sleep(delay);
                    continue;
                }

                log.error(`${accountPrefix(state)}❌ Gagal mengirim command [${cmd}] [${type}] setelah ${attempt} percobaan: ${e.message}`, {
                    code: e.code,
                    status: e.status,
                    command: cmd,
                    type: type,
                    stack: e.stack?.split('\n').slice(0, 5).join('\n')
                });
                break;
            }
        }

        return false;
    },

    setLucyResponseTimeout(type) {
        if (state.lucyResponseTimeout) {
            log.warn(`${accountPrefix(state)}⏳ Timeout Lucy masih aktif; timeout baru untuk ${type} dilewati.`);
            return;
        }

        state.lucyTimeoutMismatchLogged = false;
        state.lucyLagLogged = false;

        // Respons yang valid: pesan dari Lucy di channel aktif yang memuat
        // username akun ini (nickname per-server), baik di teks maupun embed.
        // Pesan Lucy lain (chat orang lain, notifikasi, dll.) tidak membatalkan.
        if (state.client?.on && state.lucyMessageTimeoutClient !== state.client) {
            state.lucyMessageTimeoutListener = (msg) => {
                if (String(msg?.author?.id || '') !== CONSTANTS.LUCY_BOT_ID) return;
                const commandChannelId = String(state.lastLucyCommandChannelId || '');
                if (commandChannelId && String(msg.channel?.id || '') !== commandChannelId) return;
                if (!state.lucyResponseTimeout) return;

                const created = Number(msg.createdTimestamp || 0);
                if (!state.lucyLagLogged && created && Date.now() - created > 5000) {
                    state.lucyLagLogged = true;
                    log.warn(`${accountPrefix(state)}⏳ Pesan Lucy diterima ${Math.round((Date.now() - created) / 1000)}s setelah dibuat (gateway lag).`);
                }

                const text = this.messageTextOf(msg);
                // Pesan Lucy tanpa teks (mis. hanya komponen) tidak bisa dicocokkan;
                // jangan log warning palsu untuk pesan kosong.
                if (!text.trim()) return;
                const candidates = this.getOwnServerUsername(msg);
                const replyName = this.extractReplyName(text);
                let matched = candidates.some(username => text.includes(username));
                // Cocok longgar: nama in-game "neo" vs username "nnneozen".
                if (!matched && replyName && replyName.length >= 3) {
                    matched = candidates.some(username => username.includes(replyName) || replyName.includes(username));
                }
                // Balasan seperti matchmaking/reminder tidak memuat nama akun.
                if (!matched && looksLikeLucyReply(text)) {
                    matched = true;
                }
                const receivedAt = Date.now();
                const lagMs = created ? receivedAt - created : null;
                if (state.config?.settings?.debugLucyMessages === true) {
                    log.info(`${accountPrefix(state)}🔎 Lucy msg ch=${msg.channel?.id || '-'} created=${created || '-'} recv=${receivedAt} lag=${lagMs === null ? '-' : lagMs + 'ms'} match=${matched} text="${text.slice(0, 120)}"`);
                }
                if (matched) {
                    this.clearLucyResponseTimeout();
                    return;
                }
                if (!state.lucyTimeoutMismatchLogged) {
                    state.lucyTimeoutMismatchLogged = true;
                    log.warn(`${accountPrefix(state)}🔎 Timeout Lucy: balasan Lucy tidak cocok. kandidat=[${candidates.join(', ')}] namaBalasan="${replyName || '-'}" teks="${text.slice(0, 140)}"`);
                }
                // Fallback: nickname server bisa belum ter-cache di members.me.
                const selfId = state.client?.user?.id;
                if (selfId && msg.guild?.members?.fetch) {
                    msg.guild.members.fetch(selfId)
                        .then(member => {
                            const name = String(member?.displayName || '').trim();
                            if (!name) return;
                            state.ownServerDisplayName = name;
                            const lower = name.toLowerCase();
                            const msgText = this.messageTextOf(msg);
                            const loose = replyName && replyName.length >= 3 && (lower.includes(replyName) || replyName.includes(lower));
                            if (msgText.includes(lower) || loose) this.clearLucyResponseTimeout();
                        })
                        .catch(() => {});
                }
            };
            state.client.on('messageCreate', state.lucyMessageTimeoutListener);
            // Lucy mengirim hasil battle sebagai EDIT pesan "Mencari lawan".
            state.client.on('messageUpdate', (_oldMsg, newMsg) => {
                if (newMsg) state.lucyMessageTimeoutListener(newMsg);
            });
            state.lucyMessageTimeoutClient = state.client;
        }

        const armedAt = Date.now();
        state.lucyTimeoutArmedAt = armedAt;
        state.lucyResponseTimeout = setTimeout(() => {
            state.lucyResponseTimeout = null;
            const ws = state.client?.ws;
            const lastEvent = Number(state.clientLastEventAt) || 0;
            log.error(`${accountPrefix(state)}⛔ TIMEOUT ${CONSTANTS.RESPONSE_TIMEOUT_MS / 1000}s - Tidak ada respons dari Lucy untuk ${type}. | ws.ping=${ws?.ping ?? '-'} ws.status=${ws?.status ?? '-'} ch=${state.lastLucyCommandChannelId || '-'} lastEventAge=${lastEvent ? Date.now() - lastEvent : '-'}ms`);
            const finish = () => {
                if (emergencyHandler?.pause) {
                    emergencyHandler.pause(`TIMEOUT ${CONSTANTS.RESPONSE_TIMEOUT_MS / 1000}s (Lucy No Response)`);
                }
            };
            // Gateway kadang tidak mengirim MESSAGE_CREATE; cek balasan via REST.
            const channel = state.client?.channels?.cache?.get(state.lastLucyCommandChannelId);
            if (!channel?.messages?.fetch) {
                finish();
                return;
            }
            channel.messages.fetch({ limit: 10 })
                .then(messages => {
                    let found = null;
                    for (const m of messages.values()) {
                        log.warn(`${accountPrefix(state)}🔎 Timeout fetch id=${m.id} author=${m.author?.id || '-'} created=${m.createdTimestamp || '-'} text="${String(m.content || '').slice(0, 100)}"`);
                        if (String(m.author?.id || '') !== CONSTANTS.LUCY_BOT_ID) continue;
                        if (Number(m.createdTimestamp) < armedAt - 5000) continue;
                        const text = this.messageTextOf(m);
                        if (!text.trim()) continue;
                        const candidates = this.getOwnServerUsername(m);
                        const matched = candidates.some(name => text.includes(name)) || looksLikeLucyReply(text);
                        if (matched && !found) found = m;
                    }
                    if (found) {
                        log.success(`${accountPrefix(state)}✅ Timeout dibatalkan via REST: balasan Lucy ditemukan (id=${found.id}).`);
                        return;
                    }
                    finish();
                })
                .catch(error => {
                    log.warn(`${accountPrefix(state)}🔎 Timeout fetch gagal: ${error.message}`);
                    finish();
                });
        }, CONSTANTS.RESPONSE_TIMEOUT_MS);

        log.info(`${accountPrefix(state)}⏲️ Lucy response timeout aktif untuk ${type}: ${CONSTANTS.RESPONSE_TIMEOUT_MS / 1000}s`);
    },

    clearLucyResponseTimeout() {
        if (state.lucyResponseTimeout) {
            clearTimeout(state.lucyResponseTimeout);
            state.lucyResponseTimeout = null;
            state.lucyTimeoutMismatchLogged = false;
            log.info(`${accountPrefix(state)}✅ Timeout Lucy dibatalkan: respons dari bot Lucy diterima.`);
        }
    },

    extractReplyName(text) {
        const value = String(text || '');
        // **🌱 | neo**, ...  -> "neo"
        const pipe = value.match(/\*\*[^*\n]*\|\s*([^*\n]+?)\*\*/);
        if (pipe && pipe[1]) return pipe[1].trim();
        // **====== Inventaris neo ======** -> "neo"
        const inv = value.match(/inventaris\s+([^\s*]+)/i);
        if (inv && inv[1]) return inv[1].trim();
        return '';
    },

    messageTextOf(msg) {
        const parts = [msg.content || '', ...collectComponentTexts(msg.components || [])];
        for (const embed of msg.embeds || []) {
            parts.push(embed.author?.name || '', embed.title || '', embed.description || '', embed.footer?.text || '');
            for (const field of embed.fields || []) parts.push(field.name || '', field.value || '');
        }
        return parts.join('\n').toLowerCase();
    },

    getOwnServerUsername(msg) {
        const me = msg.guild?.members?.me
            || msg.guild?.members?.cache?.get(state.client?.user?.id);
        const memberName = me?.displayName || me?.nickname;
        const user = state.client?.user;
        // Nama in-game (mis. "neo") bisa diisi di Gems -> Account Name.
        const configuredName = state.config?.settings?.gems?.accountName
            || state.config?.settings?.accountName;
        return [...new Set([memberName, state.ownServerDisplayName, user?.globalName, user?.displayName, user?.username, user?.tag, state.accountUsername, configuredName]
            .map(value => String(value || '').trim().toLowerCase())
            .filter(Boolean))];
    }
});
