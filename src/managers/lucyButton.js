// Helper klik tombol pesan Lucy. Resolver `msg.clickButton` fork v14 hanya
// membaca action row top-level, sedangkan tombol Lucy bisa berada di dalam
// Container (type 17). Kalau tombol tidak ditemukan, kirim interaksi langsung.
const { ComponentType } = require('discord-api-types/v10');
const { buildComponentInteraction, createNonce, sendInteraction } = require('@trickstarcandina/discordjs-selfbot/src/util/InteractionSender');
const log = require('../../logger');
const { accountPrefix } = require('../utils');

const NOT_FOUND_RE = /not found on message/i;
const INTERACTION_TIMEOUT_RE = /did not get a response within \d+ms/i;

async function sendDirectInteraction(msg, customId, timeout = 5000) {
    if (!msg || !msg.client?.sessionId || !msg.channelId || !msg.id) {
        throw new Error('Direct interaction tidak tersedia (client/channel/message kosong).');
    }
    const body = buildComponentInteraction({
        applicationId: msg.applicationId ?? msg.author?.id,
        nonce: createNonce(),
        guildId: msg.guildId ?? undefined,
        channelId: msg.channelId,
        messageId: msg.id,
        messageFlags: msg.flags?.bitfield ?? 0,
        sessionId: msg.client.sessionId,
        componentType: ComponentType.Button,
        customId
    });
    return sendInteraction(msg.client, body, timeout);
}

async function clickLucyButton(msg, customId, options = {}) {
    const { state, timeout = 5000, label = customId, directSender = sendDirectInteraction } = options;

    if (typeof msg?.clickButton !== 'function') {
        return directSender(msg, customId, timeout);
    }

    const prefix = state ? accountPrefix(state) : '';
    try {
        return await msg.clickButton(customId);
    } catch (error) {
        const message = String(error?.message || '');
        if (INTERACTION_TIMEOUT_RE.test(message)) {
            log.info(`${prefix}⏳ Interaksi ${label} terkirim (respons timeout, dianggap sukses).`);
            return undefined;
        }
        if (!NOT_FOUND_RE.test(message)) throw error;
        log.info(`${prefix}🔁 Klik langsung ${label} (tombol di Container V2).`);
        try {
            return await directSender(msg, customId, timeout);
        } catch (directError) {
            if (INTERACTION_TIMEOUT_RE.test(String(directError?.message || ''))) {
                log.info(`${prefix}⏳ Interaksi ${label} terkirim (respons timeout, dianggap sukses).`);
                return undefined;
            }
            throw directError;
        }
    }
}

module.exports = { clickLucyButton, sendDirectInteraction };
