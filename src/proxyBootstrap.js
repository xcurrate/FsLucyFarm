// Route Node's http/https (termasuk WebSocket `ws` di gateway Discord) lewat
// proxy jika LUCY_PROXY di-set. REST/undici tetap memakai http.agent di client.
const proxy = process.env.LUCY_PROXY || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '';

if (proxy) {
    process.env.GLOBAL_AGENT_HTTP_PROXY = process.env.GLOBAL_AGENT_HTTP_PROXY || proxy;
    process.env.GLOBAL_AGENT_HTTPS_PROXY = process.env.GLOBAL_AGENT_HTTPS_PROXY || proxy;
    process.env.GLOBAL_AGENT_NO_PROXY = process.env.GLOBAL_AGENT_NO_PROXY || 'localhost,127.0.0.1';
    require('global-agent/bootstrap');
    console.log('🌐 Proxy global aktif untuk HTTP/HTTPS/WebSocket (LUCY_PROXY).');
}

module.exports = { proxy };
