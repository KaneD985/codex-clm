/**
 * Transparent HTTP + SSE CLM Proxy for OpenAI Codex CLI & Desktop App.
 *
 * Supports both:
 * - ChatGPT subscription backend (`/backend-api/...` -> `chatgptUpstream`)
 * - Standard OpenAI / custom Responses API (`/v1/...` or `/responses` -> `apiUpstream`)
 *
 * Non-responses endpoints (models, auth, telemetry, etc.) are streamed through
 * completely unmodified. Local control endpoints (`/__clm/status`, `/__clm/steer`,
 * `/__clm/reset`) allow live inspection and In-Context Steering from any terminal.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { SessionBudgetTracker } from './budget.js';
import { cleanupMirrorFiles, loadPersistedOverlays, readMirrorFile, resolveMirrorLocation, savePersistedOverlays, writeMirrorFile, } from './mirror.js';
import { applyPlannedOverlay, planOverlaySync, projectInputWithOverlays, renderEditableMirror, } from './overlay-engine.js';
import { buildCodexClmInstructions } from './prompt.js';
import { estimateRequestTokens, extractContentText, inferModelContextWindow, sha256Hex, } from './responses-types.js';
import { sendUpstreamRequest } from './upstream.js';
const CLM_INSTRUCTIONS_MARKER = '## Live Context Management (Codex CLM — Context as a File)';
const HOP_BY_HOP_REQUEST_HEADERS = new Set([
    'host',
    'connection',
    'content-length',
    'transfer-encoding',
    'keep-alive',
    'proxy-connection',
    'te',
    'trailer',
    'upgrade',
]);
const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
    'connection',
    'transfer-encoding',
    'keep-alive',
    'proxy-connection',
    'te',
    'trailer',
    'upgrade',
]);
function decodeRequestBody(rawBody, contentEncoding) {
    const enc = contentEncoding.trim().toLowerCase();
    if (!enc || enc === 'identity')
        return rawBody;
    if (enc === 'gzip' || enc === 'x-gzip')
        return zlib.gunzipSync(rawBody);
    if (enc === 'deflate')
        return zlib.inflateSync(rawBody);
    if (enc === 'br')
        return zlib.brotliDecompressSync(rawBody);
    if (enc === 'zstd') {
        const zstdFn = zlib.zstdDecompressSync;
        if (typeof zstdFn === 'function')
            return zstdFn(rawBody);
    }
    throw new Error(`Unsupported request content-encoding: ${enc}`);
}
function isResponsesPostPath(pathname) {
    return pathname === '/responses'
        || pathname === '/v1/responses'
        || pathname === '/backend-api/codex/responses'
        || pathname.endsWith('/responses');
}
function readRequestBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}
function resolveUpstreamUrl(urlPath, config) {
    const normalizedPath = urlPath.startsWith('/') ? urlPath : `/${urlPath}`;
    if (normalizedPath.startsWith('/backend-api/') || normalizedPath === '/backend-api') {
        return `${config.chatgptUpstream}${normalizedPath}`;
    }
    return `${config.apiUpstream}${normalizedPath}`;
}
/** Derive a stable per-conversation session ID from Codex headers, cache key, or first user message. */
export function deriveSessionId(headers, body) {
    const headerCandidates = [
        headers['session_id'],
        headers['x-codex-session-id'],
        headers['x-session-id'],
        headers['conversation_id'],
    ];
    for (const val of headerCandidates) {
        if (typeof val === 'string' && val.trim().length > 0) {
            return val.trim();
        }
    }
    if (typeof body.prompt_cache_key === 'string' && body.prompt_cache_key.trim().length > 0) {
        return body.prompt_cache_key.trim();
    }
    if (Array.isArray(body.input) && body.input.length > 0) {
        for (const item of body.input) {
            if (item.role === 'user') {
                const text = extractContentText(item.content).trim();
                if (text.length > 0 && !text.startsWith('<environment_context>')) {
                    return `conv_${sha256Hex(text).slice(0, 12)}`;
                }
            }
        }
        return `conv_${sha256Hex(JSON.stringify(body.input[0])).slice(0, 12)}`;
    }
    return 'default';
}
/** Extract `usage.input_tokens` from SSE `response.completed` or JSON response payloads. */
function extractUsageInputTokens(payloadText) {
    // Fast check before JSON parsing to keep SSE streaming overhead near zero.
    if (!payloadText.includes('"usage"') || !payloadText.includes('"input_tokens"')) {
        return null;
    }
    const match = /"input_tokens"\s*:\s*(\d+)/.exec(payloadText);
    if (!match)
        return null;
    const parsed = Number(match[1]);
    return Number.isFinite(parsed) ? parsed : null;
}
/**
 * Extract the workspace directory from Codex's `<environment_context><cwd>...</cwd>` block.
 * Allows a single persistent `codex-clm proxy` daemon to serve multiple projects in Codex Desktop.
 */
export function extractWorkspaceFromInput(items) {
    const limit = Math.min(items.length, 10);
    for (let i = 0; i < limit; i += 1) {
        const item = items[i];
        if (!item || item.type !== 'message')
            continue;
        const text = extractContentText(item.content);
        if (!text.includes('<environment_context>'))
            continue;
        const match = /<cwd>\s*([^<\r\n]+?)\s*<\/cwd>/.exec(text);
        if (!match)
            continue;
        const candidate = match[1].trim();
        if (!path.isAbsolute(candidate))
            continue;
        try {
            if (fs.statSync(candidate).isDirectory())
                return candidate;
        }
        catch {
            // Ignore unreachable or nonexistent paths.
        }
    }
    return undefined;
}
export class ClmProxyServer {
    config;
    server = null;
    listeningPort = 0;
    sessions = new Map();
    globalSteeringOverride;
    constructor(config) {
        this.config = config;
    }
    get port() {
        return this.listeningPort;
    }
    get baseUrl() {
        return `http://${this.config.host}:${this.listeningPort}`;
    }
    async start() {
        if (this.server !== null) {
            return { host: this.config.host, port: this.listeningPort, baseUrl: this.baseUrl };
        }
        this.server = http.createServer((req, res) => {
            void this._handleRequest(req, res).catch((error) => {
                const message = error instanceof Error ? error.message : String(error);
                if (this.config.verbose) {
                    process.stderr.write(`[codex-clm] proxy error (${req.method} ${req.url}): ${message}\n`);
                }
                if (!res.headersSent) {
                    res.writeHead(502, { 'content-type': 'application/json' });
                    res.end(JSON.stringify({ error: { message: `codex-clm proxy error: ${message}` } }));
                }
                else {
                    res.end();
                }
            });
        });
        // Reject WebSocket upgrade attempts immediately so Codex falls back cleanly to HTTPS SSE.
        this.server.on('upgrade', (req, socket) => {
            if (this.config.verbose) {
                process.stderr.write(`[codex-clm] rejecting WebSocket upgrade (${req.url}) -> HTTP SSE fallback\n`);
            }
            socket.write('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n');
            socket.destroy();
        });
        await new Promise((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(this.config.port, this.config.host, () => {
                const addr = this.server.address();
                this.listeningPort = addr.port;
                resolve();
            });
        });
        return { host: this.config.host, port: this.listeningPort, baseUrl: this.baseUrl };
    }
    async stop() {
        if (this.config.cleanupOnExit) {
            for (const state of this.sessions.values()) {
                cleanupMirrorFiles(state.location, false);
            }
        }
        if (this.server === null)
            return;
        const srv = this.server;
        this.server = null;
        await new Promise((resolve, reject) => {
            srv.close(err => (err ? reject(err) : resolve()));
        });
    }
    setSteering(instruction, sessionId) {
        const trimmed = instruction?.trim();
        const value = trimmed && trimmed.length > 0 ? trimmed : undefined;
        if (sessionId) {
            const st = this.sessions.get(sessionId);
            if (st)
                st.steeringOverride = value;
            return;
        }
        this.globalSteeringOverride = value;
        for (const st of this.sessions.values()) {
            st.steeringOverride = value;
        }
    }
    getStatus() {
        return {
            host: this.config.host,
            port: this.listeningPort,
            workspaceDir: this.config.workspaceDir,
            editGate: this.config.editGate,
            defaultSteering: this.globalSteeringOverride ?? this.config.steeringInstruction,
            sessions: [...this.sessions.values()].map(s => ({
                sessionId: s.sessionId,
                mirrorPath: s.location.absolutePath,
                displayPath: s.location.displayPath,
                model: s.lastModel,
                steering: s.steeringOverride ?? this.globalSteeringOverride ?? this.config.steeringInstruction,
                stats: { ...s.stats },
                budget: s.lastBudgetSnapshot,
            })),
        };
    }
    _getOrCreateSession(sessionId, detectedWorkspace) {
        let state = this.sessions.get(sessionId);
        if (state !== undefined)
            return state;
        const effectiveWorkspace = !this.config.explicitWorkspace && detectedWorkspace
            ? detectedWorkspace
            : this.config.workspaceDir;
        const location = resolveMirrorLocation(effectiveWorkspace, this.config.mirrorDir, sessionId);
        const persisted = this.config.persistOverlays ? loadPersistedOverlays(location) : [];
        state = {
            sessionId,
            location,
            overlays: persisted,
            snapshot: null,
            budget: new SessionBudgetTracker(),
            steeringOverride: this.globalSteeringOverride,
            stats: {
                requestsSeen: 0,
                editsApplied: 0,
                editsRejected: 0,
                tokensSaved: 0,
                lastProviderInputTokens: null,
                lastEstimatedTokens: 0,
                overlayCount: persisted.length,
            },
            lastModel: undefined,
            lastBudgetSnapshot: null,
        };
        this.sessions.set(sessionId, state);
        return state;
    }
    async _handleRequest(req, res) {
        const urlObj = new URL(req.url ?? '/', `http://${this.config.host}:${this.listeningPort || 80}`);
        const pathname = urlObj.pathname;
        // Local CLM control plane endpoints.
        if (pathname.startsWith('/__clm/')) {
            await this._handleControlRequest(req, res, pathname);
            return;
        }
        const method = (req.method ?? 'GET').toUpperCase();
        const rawBody = method === 'GET' || method === 'HEAD' ? undefined : await readRequestBody(req);
        const contentType = String(req.headers['content-type'] ?? '');
        const contentEncoding = String(req.headers['content-encoding'] ?? '');
        let forwardBody = rawBody;
        let bodyRewritten = false;
        let activeSession;
        if (method === 'POST'
            && isResponsesPostPath(pathname)
            && rawBody !== undefined
            && rawBody.length > 0
            && contentType.includes('application/json')) {
            try {
                const decoded = decodeRequestBody(rawBody, contentEncoding);
                const parsed = JSON.parse(decoded.toString('utf8'));
                const transformed = this._processResponsesRequest(req.headers, parsed);
                activeSession = transformed.session;
                forwardBody = Buffer.from(JSON.stringify(transformed.body), 'utf8');
                bodyRewritten = true;
            }
            catch (error) {
                if (this.config.verbose) {
                    process.stderr.write(`[codex-clm] pass-through on JSON parse/transform error (${contentEncoding || 'plain'}): ${String(error)}\n`);
                }
            }
        }
        const upstreamUrl = resolveUpstreamUrl(`${pathname}${urlObj.search}`, this.config);
        const forwardHeaders = {};
        for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined)
                continue;
            const lower = key.toLowerCase();
            if (HOP_BY_HOP_REQUEST_HEADERS.has(lower))
                continue;
            if (bodyRewritten && lower === 'content-encoding')
                continue;
            forwardHeaders[lower] = value;
        }
        if (activeSession !== undefined) {
            // Request uncompressed SSE stream on intercepted Responses requests so usage sniffing is exact.
            forwardHeaders['accept-encoding'] = 'identity';
        }
        const upstreamRes = await sendUpstreamRequest({
            url: upstreamUrl,
            method,
            headers: forwardHeaders,
            body: forwardBody,
        });
        const statusCode = upstreamRes.statusCode ?? 502;
        if (this.config.verbose) {
            process.stderr.write(`[codex-clm] ${method} ${pathname}${bodyRewritten ? ' [CLM]' : ''} -> ${statusCode}\n`);
        }
        const outHeaders = {};
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
            if (value === undefined)
                continue;
            if (HOP_BY_HOP_RESPONSE_HEADERS.has(key.toLowerCase()))
                continue;
            outHeaders[key] = value;
        }
        res.writeHead(statusCode, outHeaders);
        const decoder = new TextDecoder();
        let sseCarry = '';
        await new Promise((resolve, reject) => {
            upstreamRes.on('data', (chunk) => {
                res.write(chunk);
                if (activeSession !== undefined) {
                    const textChunk = decoder.decode(chunk, { stream: true });
                    const combined = sseCarry + textChunk;
                    const lines = combined.split('\n');
                    sseCarry = lines.pop() ?? '';
                    for (const line of lines) {
                        const tokens = extractUsageInputTokens(line);
                        if (tokens !== null) {
                            activeSession.stats.lastProviderInputTokens = tokens;
                        }
                    }
                }
            });
            upstreamRes.on('end', () => {
                if (activeSession !== undefined && sseCarry.length > 0) {
                    const tokens = extractUsageInputTokens(sseCarry);
                    if (tokens !== null)
                        activeSession.stats.lastProviderInputTokens = tokens;
                }
                res.end();
                resolve();
            });
            upstreamRes.on('error', (err) => {
                res.end();
                reject(err);
            });
        });
    }
    _processResponsesRequest(headers, body) {
        const rawItems = Array.isArray(body.input)
            ? body.input
            : typeof body.input === 'string'
                ? [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: body.input }] }]
                : [];
        const sessionId = deriveSessionId(headers, body);
        const detectedWorkspace = this.config.explicitWorkspace ? undefined : extractWorkspaceFromInput(rawItems);
        const state = this._getOrCreateSession(sessionId, detectedWorkspace);
        state.stats.requestsSeen += 1;
        state.lastModel = body.model;
        // 1. Replay prior overlays onto Codex's resent full input array.
        let projectedItems = projectInputWithOverlays(rawItems, state.overlays);
        const modelWindow = inferModelContextWindow(body.model);
        const rawBudget = this.config.contextBudgetTokens > 0 ? this.config.contextBudgetTokens : modelWindow;
        const effectiveLimit = rawBudget > 0 ? Math.max(1, rawBudget - this.config.reserveTokens) : 0;
        // 2. Detect and apply any new mirror edits made by the agent (or user) since last request.
        let editNote = null;
        if (state.snapshot !== null) {
            const onDisk = readMirrorFile(state.location);
            if (onDisk !== null && onDisk.sha256 !== state.snapshot.sha256) {
                const plan = planOverlaySync(state.snapshot, onDisk.text, projectedItems);
                if (plan.kind !== 'noop') {
                    const applied = applyPlannedOverlay({
                        plan,
                        projectedItems,
                        instructions: body.instructions,
                        config: this.config,
                        effectiveLimitTokens: effectiveLimit,
                        fileName: state.location.fileName,
                    });
                    if (applied.status === 'applied' && applied.rule !== undefined) {
                        state.overlays.push(applied.rule);
                        state.stats.editsApplied += 1;
                        state.stats.overlayCount = state.overlays.length;
                        state.stats.tokensSaved += Math.max(0, applied.rule.tokensBefore - applied.rule.tokensAfter);
                        projectedItems = applied.projectedItems;
                        editNote = applied.note ?? null;
                        if (this.config.persistOverlays) {
                            savePersistedOverlays(state.location, state.overlays);
                        }
                        if (this.config.verbose) {
                            process.stderr.write(`[codex-clm] ${editNote}\n`);
                        }
                    }
                    else if (applied.status === 'rejected') {
                        state.stats.editsRejected += 1;
                        editNote = applied.note ?? null;
                        // Roll back disk mirror to last valid snapshot.
                        writeMirrorFile(state.location, state.snapshot.text);
                        if (this.config.verbose) {
                            process.stderr.write(`[codex-clm] ${editNote}\n`);
                        }
                    }
                }
            }
        }
        // 3. Re-render the current projected editable items to disk for the next turn.
        const nextSnapshot = renderEditableMirror(projectedItems, this.config.protectInitialUser);
        const existingOnDisk = readMirrorFile(state.location);
        if (existingOnDisk === null || existingOnDisk.sha256 !== nextSnapshot.sha256) {
            writeMirrorFile(state.location, nextSnapshot.text);
        }
        state.snapshot = nextSnapshot;
        // 4. Build static CLM instructions and inject into `body.input` (leaving `body.instructions` byte-for-byte untouched).
        const clmInstructions = buildCodexClmInstructions({
            mirrorDisplayPath: state.location.displayPath,
            effectiveBudgetTokens: effectiveLimit,
            config: this.config,
        });
        const nextBody = { ...body };
        const alreadyHasClmPrompt = projectedItems.some(it => it.type === 'message' && extractContentText(it.content).includes(CLM_INSTRUCTIONS_MARKER));
        const outboundItems = [...projectedItems];
        if (!alreadyHasClmPrompt) {
            // Insert after leading system/developer messages to maximize prefix KV cache stability.
            let insertIdx = 0;
            while (insertIdx < outboundItems.length) {
                const role = outboundItems[insertIdx]?.role?.toLowerCase();
                if (role === 'system' || role === 'developer') {
                    insertIdx += 1;
                }
                else {
                    break;
                }
            }
            outboundItems.splice(insertIdx, 0, {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: clmInstructions }],
            });
        }
        // 5. Evaluate token usage & build transient feedback/gauge/steering tail notice.
        const estimatedTokens = estimateRequestTokens(outboundItems, nextBody.instructions);
        state.stats.lastEstimatedTokens = estimatedTokens;
        const { snapshot: budgetSnap, gauge, nudge } = state.budget.evaluate(estimatedTokens, modelWindow, this.config, state.location.displayPath);
        state.lastBudgetSnapshot = budgetSnap;
        const noticeLines = [];
        if (editNote)
            noticeLines.push(editNote);
        const dynamicSteering = (state.steeringOverride ?? this.globalSteeringOverride)?.trim();
        if (dynamicSteering && dynamicSteering !== this.config.steeringInstruction) {
            noticeLines.push(`[CLM STEERING POLICY] ${dynamicSteering}`);
        }
        if (this.config.showContextGauge && nextSnapshot.turns.length > 0) {
            noticeLines.push(gauge);
        }
        if (nudge)
            noticeLines.push(nudge);
        if (noticeLines.length > 0) {
            outboundItems.push({
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: noticeLines.join('\n') }],
            });
        }
        nextBody.input = outboundItems;
        // 6. If any overlay rewrote history, strip `previous_response_id` so upstream uses our rewritten input.
        if (state.overlays.length > 0 && 'previous_response_id' in nextBody) {
            delete nextBody.previous_response_id;
        }
        return { body: nextBody, session: state };
    }
    async _handleControlRequest(req, res, pathname) {
        if (pathname === '/__clm/status' && req.method === 'GET') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(this.getStatus(), null, 2));
            return;
        }
        if (pathname === '/__clm/steer' && req.method === 'POST') {
            const buf = await readRequestBody(req);
            const parsed = JSON.parse(buf.toString('utf8') || '{}');
            this.setSteering(parsed.instruction, parsed.sessionId);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, steering: parsed.instruction ?? '' }));
            return;
        }
        if (pathname === '/__clm/reset' && req.method === 'POST') {
            const buf = await readRequestBody(req);
            const parsed = JSON.parse(buf.toString('utf8') || '{}');
            if (parsed.sessionId) {
                const st = this.sessions.get(parsed.sessionId);
                if (st) {
                    st.overlays = [];
                    st.stats.overlayCount = 0;
                    cleanupMirrorFiles(st.location, true);
                }
            }
            else {
                for (const st of this.sessions.values()) {
                    st.overlays = [];
                    st.stats.overlayCount = 0;
                    cleanupMirrorFiles(st.location, true);
                }
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unknown CLM control endpoint' }));
    }
}
//# sourceMappingURL=proxy.js.map