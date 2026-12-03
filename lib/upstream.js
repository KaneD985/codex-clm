/**
 * Zero-dependency upstream HTTP/HTTPS transport with `HTTP_PROXY` / `HTTPS_PROXY`
 * / `ALL_PROXY` / `NO_PROXY` support (including HTTP CONNECT tunneling for TLS).
 */
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
/** Check whether `hostname` matches a standard `NO_PROXY` entry list. */
export function isNoProxyHost(hostname, noProxyRaw) {
    if (!noProxyRaw)
        return false;
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const entries = noProxyRaw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    for (const raw of entries) {
        if (raw === '*')
            return true;
        // Strip optional `:port` suffix.
        const entry = raw.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
        if (!entry)
            continue;
        if (entry.startsWith('.')) {
            const suffix = entry.slice(1);
            if (host === suffix || host.endsWith(entry))
                return true;
        }
        else if (host === entry || host.endsWith(`.${entry}`)) {
            return true;
        }
    }
    return false;
}
/** Resolve the HTTP(S) proxy URL for a target URL from environment variables, or null if direct. */
export function resolveEnvProxyUrl(targetUrl, env = process.env) {
    const noProxy = env.NO_PROXY ?? env.no_proxy;
    if (isNoProxyHost(targetUrl.hostname, noProxy))
        return null;
    const candidate = targetUrl.protocol === 'https:'
        ? (env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy)
        : (env.HTTP_PROXY ?? env.http_proxy ?? env.ALL_PROXY ?? env.all_proxy);
    if (!candidate || candidate.trim().length === 0)
        return null;
    try {
        const parsed = new URL(candidate.includes('://') ? candidate.trim() : `http://${candidate.trim()}`);
        // Only HTTP/HTTPS forward proxies are handled natively here.
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
            return null;
        return parsed;
    }
    catch {
        return null;
    }
}
function buildProxyAuthHeader(proxyUrl) {
    if (!proxyUrl.username && !proxyUrl.password)
        return undefined;
    const user = decodeURIComponent(proxyUrl.username);
    const pass = decodeURIComponent(proxyUrl.password);
    return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}
function openConnectTunnel(proxyUrl, targetHost, targetPort) {
    return new Promise((resolve, reject) => {
        const authority = `${targetHost}:${targetPort}`;
        const connectHeaders = {
            host: authority,
        };
        const auth = buildProxyAuthHeader(proxyUrl);
        if (auth)
            connectHeaders['proxy-authorization'] = auth;
        const proxyPort = proxyUrl.port
            ? Number(proxyUrl.port)
            : (proxyUrl.protocol === 'https:' ? 443 : 80);
        const requestFn = proxyUrl.protocol === 'https:' ? https.request : http.request;
        const connectReq = requestFn({
            hostname: proxyUrl.hostname,
            port: proxyPort,
            method: 'CONNECT',
            path: authority,
            headers: connectHeaders,
        });
        connectReq.once('connect', (res, socket) => {
            if (res.statusCode !== 200) {
                socket.destroy();
                reject(new Error(`Proxy CONNECT ${authority} failed with HTTP ${res.statusCode ?? 0}`));
                return;
            }
            resolve(socket);
        });
        connectReq.once('error', reject);
        connectReq.end();
    });
}
/**
 * Send an upstream HTTP/HTTPS request and resolve with the streaming `IncomingMessage`.
 * Transparently honors `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, and `NO_PROXY`.
 */
export async function sendUpstreamRequest(options) {
    const target = new URL(options.url);
    const isHttps = target.protocol === 'https:';
    const targetPort = target.port ? Number(target.port) : (isHttps ? 443 : 80);
    const proxyUrl = resolveEnvProxyUrl(target, options.env);
    const headers = { ...options.headers };
    headers.host = target.host;
    if (options.body !== undefined) {
        headers['content-length'] = String(options.body.byteLength);
    }
    // Case 1: HTTPS target behind an HTTP/HTTPS proxy -> HTTP CONNECT tunnel + TLS upgrade.
    if (isHttps && proxyUrl !== null) {
        const tunnelSocket = await openConnectTunnel(proxyUrl, target.hostname, targetPort);
        const tlsSocket = tls.connect({
            socket: tunnelSocket,
            servername: target.hostname,
        });
        return new Promise((resolve, reject) => {
            const req = https.request({
                hostname: target.hostname,
                port: targetPort,
                method: options.method,
                path: `${target.pathname}${target.search}`,
                headers,
                createConnection: () => tlsSocket,
            }, resolve);
            req.once('error', (err) => {
                tlsSocket.destroy();
                tunnelSocket.destroy();
                reject(err);
            });
            if (options.body !== undefined && options.body.byteLength > 0) {
                req.write(options.body);
            }
            req.end();
        });
    }
    // Case 2: Plain HTTP target behind an HTTP proxy -> absolute-URI forward request.
    if (!isHttps && proxyUrl !== null) {
        const auth = buildProxyAuthHeader(proxyUrl);
        if (auth)
            headers['proxy-authorization'] = auth;
        const proxyPort = proxyUrl.port
            ? Number(proxyUrl.port)
            : (proxyUrl.protocol === 'https:' ? 443 : 80);
        const requestFn = proxyUrl.protocol === 'https:' ? https.request : http.request;
        return new Promise((resolve, reject) => {
            const req = requestFn({
                hostname: proxyUrl.hostname,
                port: proxyPort,
                method: options.method,
                path: target.toString(),
                headers,
            }, resolve);
            req.once('error', reject);
            if (options.body !== undefined && options.body.byteLength > 0) {
                req.write(options.body);
            }
            req.end();
        });
    }
    // Case 3: Direct connection (no proxy or host matched NO_PROXY).
    const requestFn = isHttps ? https.request : http.request;
    return new Promise((resolve, reject) => {
        const req = requestFn({
            hostname: target.hostname,
            port: targetPort,
            method: options.method,
            path: `${target.pathname}${target.search}`,
            headers,
        }, resolve);
        req.once('error', reject);
        if (options.body !== undefined && options.body.byteLength > 0) {
            req.write(options.body);
        }
        req.end();
    });
}
//# sourceMappingURL=upstream.js.map