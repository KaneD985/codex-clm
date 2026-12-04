/**
 * Zero-dependency MCP (Model Context Protocol) stdio server for `codex-clm`.
 *
 * Exposes live CLM control-plane tools (`clm_status`, `clm_steer`, `clm_reset`,
 * `clm_setup_guide`) to OpenAI Codex CLI and Codex Desktop without any external
 * runtime dependencies.
 */
import http from 'node:http';
import readline from 'node:readline';
const SERVER_INFO = {
    name: 'codex-clm',
    version: '0.1.0',
};
export const CLM_MCP_TOOLS = [
    {
        name: 'clm_status',
        description: 'Inspect the running local codex-clm proxy: active sessions, LIVE_CTX mirror file paths, token usage, edits applied/rejected, and total tokens saved.',
        inputSchema: {
            type: 'object',
            properties: {
                port: { type: 'integer', description: 'Local codex-clm proxy port (defaults to CODEX_CLM_PORT or 8787).' },
                host: { type: 'string', description: 'Local codex-clm proxy host (default: 127.0.0.1).' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'clm_steer',
        description: 'Set or clear the natural-language In-Context Steering policy on the running codex-clm proxy (applies on the next turn).',
        inputSchema: {
            type: 'object',
            properties: {
                instruction: { type: 'string', description: 'Natural-language context-management steering policy.' },
                clear: { type: 'boolean', description: 'Set true to clear the current steering policy.' },
                sessionId: { type: 'string', description: 'Optional specific sessionId to target.' },
                port: { type: 'integer', description: 'Local codex-clm proxy port (default: 8787).' },
                host: { type: 'string', description: 'Local codex-clm proxy host (default: 127.0.0.1).' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'clm_reset',
        description: 'Reset recorded CLM overlays on the running proxy for a specific session or all sessions so full uncompacted history is sent on the next turn.',
        inputSchema: {
            type: 'object',
            properties: {
                sessionId: { type: 'string', description: 'Optional specific sessionId to reset (omit to reset all).' },
                port: { type: 'integer', description: 'Local codex-clm proxy port (default: 8787).' },
                host: { type: 'string', description: 'Local codex-clm proxy host (default: 127.0.0.1).' },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'clm_setup_guide',
        description: 'Return copy-paste setup instructions and ~/.codex/config.toml snippets for enabling the local codex-clm proxy in Codex CLI or Codex Desktop.',
        inputSchema: {
            type: 'object',
            properties: {
                mode: {
                    type: 'string',
                    enum: ['chatgpt', 'api'],
                    description: 'Authentication mode: chatgpt (ChatGPT subscription login) or api (OPENAI_API_KEY).',
                },
                port: { type: 'integer', description: 'Local proxy port (default: 8787).' },
            },
            additionalProperties: false,
        },
    },
];
function localHttpJson(params) {
    return new Promise((resolve, reject) => {
        const payload = params.body !== undefined ? Buffer.from(JSON.stringify(params.body), 'utf8') : undefined;
        const req = http.request({
            hostname: params.host,
            port: params.port,
            method: params.method,
            path: params.pathname,
            timeout: 5000,
            headers: payload
                ? { 'content-type': 'application/json', 'content-length': String(payload.byteLength) }
                : {},
        }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({
                status: res.statusCode ?? 0,
                text: Buffer.concat(chunks).toString('utf8'),
            }));
        });
        req.once('timeout', () => {
            req.destroy(new Error(`Timed out connecting to http://${params.host}:${params.port}${params.pathname}`));
        });
        req.once('error', reject);
        if (payload)
            req.write(payload);
        req.end();
    });
}
function formatProxyNotRunning(host, port) {
    return [
        `No codex-clm proxy is reachable at http://${host}:${port}.`,
        '',
        'To enable live Context-as-a-File editing:',
        '1. Terminal wrapper (no config.toml changes):',
        '   codex-clm --budget 128000',
        '2. Persistent daemon for Codex Desktop App:',
        `   codex-clm proxy --port ${port} --budget 128000`,
        '   (Then add the snippet from `clm_setup_guide` to the top of ~/.codex/config.toml and restart Codex Desktop.)',
    ].join('\n');
}
function formatSetupGuide(mode, port) {
    const snippet = mode === 'api'
        ? [
            'model_provider = "clm_proxy"',
            'model_auto_compact_token_limit = 99999999',
            '',
            '[model_providers.clm_proxy]',
            'name = "Codex CLM Proxy"',
            `base_url = "http://127.0.0.1:${port}/v1"`,
            'wire_api = "responses"',
            'env_key = "OPENAI_API_KEY"',
        ].join('\n')
        : [
            'model_provider = "clm_proxy"',
            'model_auto_compact_token_limit = 99999999',
            '',
            '[model_providers.clm_proxy]',
            'name = "Codex CLM Proxy"',
            `base_url = "http://127.0.0.1:${port}/backend-api/codex"`,
            'wire_api = "responses"',
            'requires_openai_auth = true',
        ].join('\n');
    return [
        `## Codex CLM Setup (${mode} mode, port ${port})`,
        '',
        '### Option A: Codex CLI (zero config edits)',
        '```bash',
        'codex-clm --budget 128000',
        '```',
        '',
        '### Option B: Codex Desktop App (auto-detects each conversation workspace)',
        '1. Start the persistent proxy in a terminal:',
        '```bash',
        `codex-clm proxy --port ${port} --budget 128000`,
        '```',
        '2. Add this snippet to the top of `~/.codex/config.toml` and restart Codex Desktop:',
        '```toml',
        snippet,
        '```',
        '3. To revert to direct Codex later, comment out `model_provider = "clm_proxy"`.',
    ].join('\n');
}
export async function executeClmMcpTool(name, args, defaults) {
    const host = typeof args.host === 'string' && args.host.trim().length > 0 ? args.host.trim() : defaults.defaultHost;
    const port = typeof args.port === 'number' && Number.isInteger(args.port) && args.port > 0
        ? args.port
        : defaults.defaultPort;
    if (name === 'clm_setup_guide') {
        const mode = args.mode === 'api' ? 'api' : 'chatgpt';
        return { text: formatSetupGuide(mode, port) };
    }
    if (name === 'clm_status') {
        try {
            const resp = await localHttpJson({ host, port, method: 'GET', pathname: '/__clm/status' });
            if (resp.status !== 200) {
                return { text: `Proxy returned HTTP ${resp.status}: ${resp.text}`, isError: true };
            }
            const status = JSON.parse(resp.text);
            const lines = [
                `Codex CLM Proxy (http://${status.host}:${status.port})`,
                `- Default workspace: ${status.workspaceDir}`,
                `- Edit gate: ${status.editGate}`,
                `- Default steering: ${status.defaultSteering || '(none)'}`,
                `- Active sessions: ${status.sessions.length}`,
            ];
            for (const s of status.sessions) {
                const tokens = s.stats.lastProviderInputTokens ?? s.stats.lastEstimatedTokens;
                const limit = s.budget?.effectiveLimitTokens ?? 0;
                const pct = limit > 0 ? ` (${Math.round((tokens / limit) * 100)}%)` : '';
                lines.push(`  * ${s.sessionId}`, `    mirror: ${s.mirrorPath}`, `    tokens: ~${tokens.toLocaleString('en-US')}${limit > 0 ? ` / ${limit.toLocaleString('en-US')}` : ''}${pct}`, `    edits:  ${s.stats.editsApplied} applied, ${s.stats.editsRejected} rejected, ~${s.stats.tokensSaved.toLocaleString('en-US')} tokens saved`);
                if (s.steering)
                    lines.push(`    steer:  ${s.steering}`);
            }
            return { text: lines.join('\n') };
        }
        catch {
            return { text: formatProxyNotRunning(host, port) };
        }
    }
    if (name === 'clm_steer') {
        const clear = args.clear === true;
        const instruction = clear ? '' : (typeof args.instruction === 'string' ? args.instruction.trim() : '');
        if (!clear && instruction.length === 0) {
            return { text: 'Provide a non-empty `instruction` string or set `clear: true`.', isError: true };
        }
        const sessionId = typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
            ? args.sessionId.trim()
            : undefined;
        try {
            const resp = await localHttpJson({
                host,
                port,
                method: 'POST',
                pathname: '/__clm/steer',
                body: { instruction, ...(sessionId ? { sessionId } : {}) },
            });
            if (resp.status !== 200) {
                return { text: `Proxy returned HTTP ${resp.status}: ${resp.text}`, isError: true };
            }
            return {
                text: clear
                    ? 'Cleared CLM steering policy on the running proxy.'
                    : `Updated CLM steering policy:\n${instruction}`,
            };
        }
        catch {
            return { text: formatProxyNotRunning(host, port), isError: true };
        }
    }
    if (name === 'clm_reset') {
        const sessionId = typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
            ? args.sessionId.trim()
            : undefined;
        try {
            const resp = await localHttpJson({
                host,
                port,
                method: 'POST',
                pathname: '/__clm/reset',
                body: sessionId ? { sessionId } : {},
            });
            if (resp.status !== 200) {
                return { text: `Proxy returned HTTP ${resp.status}: ${resp.text}`, isError: true };
            }
            return {
                text: sessionId
                    ? `Reset CLM overlays for session ${sessionId}.`
                    : 'Reset CLM overlays for all active sessions.',
            };
        }
        catch {
            return { text: formatProxyNotRunning(host, port), isError: true };
        }
    }
    return { text: `Unknown tool: ${name}`, isError: true };
}
/** Handle a single MCP JSON-RPC 2.0 request and return a response (or null for notifications). */
export async function handleMcpMessage(msg, options = {}) {
    const defaults = {
        defaultHost: options.defaultHost ?? process.env.CODEX_CLM_HOST ?? '127.0.0.1',
        defaultPort: options.defaultPort ?? (process.env.CODEX_CLM_PORT ? Number(process.env.CODEX_CLM_PORT) : 8787),
    };
    const method = msg.method;
    if (typeof method !== 'string')
        return null;
    // Notifications have no `id` and expect no reply.
    if (msg.id === undefined) {
        return null;
    }
    if (method === 'initialize') {
        const requestedVersion = typeof msg.params?.protocolVersion === 'string'
            ? msg.params.protocolVersion
            : '2024-11-05';
        return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
                protocolVersion: requestedVersion,
                capabilities: {
                    tools: {},
                },
                serverInfo: SERVER_INFO,
            },
        };
    }
    if (method === 'ping') {
        return { jsonrpc: '2.0', id: msg.id, result: {} };
    }
    if (method === 'tools/list') {
        return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
                tools: CLM_MCP_TOOLS,
            },
        };
    }
    if (method === 'tools/call') {
        const toolName = typeof msg.params?.name === 'string' ? msg.params.name : '';
        const toolArgs = (msg.params?.arguments && typeof msg.params.arguments === 'object')
            ? msg.params.arguments
            : {};
        const outcome = await executeClmMcpTool(toolName, toolArgs, defaults);
        return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
                content: [{ type: 'text', text: outcome.text }],
                ...(outcome.isError ? { isError: true } : {}),
            },
        };
    }
    return {
        jsonrpc: '2.0',
        id: msg.id,
        error: {
            code: -32601,
            message: `Method not found: ${method}`,
        },
    };
}
/** Run the newline-delimited JSON-RPC 2.0 MCP server over stdin/stdout. */
export function startMcpStdioServer(options = {}) {
    const rl = readline.createInterface({
        input: process.stdin,
        crlfDelay: Infinity,
    });
    rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed)
            return;
        let parsed;
        try {
            parsed = JSON.parse(trimmed);
        }
        catch {
            return;
        }
        void handleMcpMessage(parsed, options).then((reply) => {
            if (reply !== null) {
                process.stdout.write(`${JSON.stringify(reply)}\n`);
            }
        }).catch((error) => {
            if (parsed.id !== undefined) {
                const message = error instanceof Error ? error.message : String(error);
                const errReply = {
                    jsonrpc: '2.0',
                    id: parsed.id,
                    error: { code: -32603, message },
                };
                process.stdout.write(`${JSON.stringify(errReply)}\n`);
            }
        });
    });
}
//# sourceMappingURL=mcp.js.map