#!/usr/bin/env node
/**
 * `codex-clm` CLI — launcher wrapper, standalone proxy daemon, and control client
 * for Context Language Model (CLM) live-context editing in OpenAI Codex.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from './config.js';
import { startMcpStdioServer } from './mcp.js';
import { ClmProxyServer } from './proxy.js';
const HELP_TEXT = `codex-clm — Context Language Model (CLM) live-context proxy & wrapper for Codex

Usage:
  codex-clm [clm-options] [--] [codex-args...]     Launch Codex wrapped with an ephemeral CLM proxy
  codex-clm proxy [clm-options]                    Run a persistent CLM proxy (for Codex Desktop or profiles)
  codex-clm status [--port <port>] [--host <host>] Inspect live CLM proxy sessions & token savings
  codex-clm steer <instruction> [--port <port>]    Update In-Context Steering policy on a running proxy
  codex-clm steer --clear [--port <port>]          Clear the steering policy on a running proxy
  codex-clm print-config [--mode chatgpt|api]      Print ~/.codex/config.toml snippet for proxy mode
  codex-clm mcp [--port <port>] [--host <host>]    Run the zero-dependency stdio MCP control server

CLM Options:
  --mode <auto|chatgpt|api>     Upstream auth mode (default: auto)
  --budget <tokens>             Explicit context token target (0 = auto model window; e.g. 128000)
  --gate <fit|shrink>           Edit acceptance gate (default: fit)
  --steer <instruction>         Natural-language In-Context Steering policy
  --mirror-dir <path>           Mirror directory relative to workspace or absolute (default: .codex-clm)
  --workspace <dir>             Workspace directory for mirror files (default: cwd or Codex -C/--cd)
  --port <port>                 Proxy port (default: random in wrapper mode, 8787 in proxy mode)
  --host <host>                 Proxy bind host (default: 127.0.0.1)
  --chatgpt-upstream <url>      ChatGPT backend origin (default: https://chatgpt.com)
  --api-upstream <url>          OpenAI API origin (default: https://api.openai.com)
  --keep-auto-compact           Do not raise Codex's model_auto_compact_token_limit
  --no-persist                  Do not persist overlay rules across restarts / resume
  --no-cleanup                  Keep mirror files on disk after wrapper exit
  --verbose                     Print proxy sync events to stderr
  -h, --help                    Show this help message
`;
export function parseCliArgs(argv) {
    let subcommand = 'wrap';
    let startIndex = 0;
    const first = argv[0];
    if (first === 'proxy' || first === 'status' || first === 'steer' || first === 'print-config' || first === 'mcp') {
        subcommand = first;
        startIndex = 1;
    }
    else if (first === 'help' || first === '--help' || first === '-h') {
        return {
            subcommand: 'help',
            clmOverrides: {},
            codexArgs: [],
            steerText: '',
            steerClear: false,
            explicitApiUpstream: false,
        };
    }
    const overrides = {};
    const codexArgs = [];
    const positionalSteer = [];
    let steerClear = false;
    let explicitApiUpstream = false;
    let passthroughOnly = false;
    for (let i = startIndex; i < argv.length; i += 1) {
        const arg = argv[i];
        if (passthroughOnly) {
            codexArgs.push(arg);
            continue;
        }
        if (arg === '--') {
            passthroughOnly = true;
            continue;
        }
        if ((arg === '--help' || arg === '-h') && codexArgs.length === 0) {
            return {
                subcommand: 'help',
                clmOverrides: {},
                codexArgs: [],
                steerText: '',
                steerClear: false,
                explicitApiUpstream: false,
            };
        }
        const next = () => {
            if (i + 1 >= argv.length)
                throw new Error(`Missing value for ${arg}`);
            i += 1;
            return argv[i];
        };
        switch (arg) {
            case '--mode':
                overrides.mode = next();
                break;
            case '--budget':
                overrides.contextBudgetTokens = Number(next());
                break;
            case '--gate':
                overrides.editGate = next();
                break;
            case '--steer':
                overrides.steeringInstruction = next();
                break;
            case '--mirror-dir':
                overrides.mirrorDir = next();
                break;
            case '--workspace':
                overrides.workspaceDir = path.resolve(next());
                overrides.explicitWorkspace = true;
                break;
            case '--port':
                overrides.port = Number(next());
                break;
            case '--host':
                overrides.host = next();
                break;
            case '--chatgpt-upstream':
                overrides.chatgptUpstream = next();
                break;
            case '--api-upstream':
                overrides.apiUpstream = next();
                explicitApiUpstream = true;
                break;
            case '--keep-auto-compact':
                overrides.disableAutoCompact = false;
                break;
            case '--no-persist':
                overrides.persistOverlays = false;
                break;
            case '--no-cleanup':
                overrides.cleanupOnExit = false;
                break;
            case '--verbose':
                overrides.verbose = true;
                break;
            case '--clear':
                if (subcommand === 'steer')
                    steerClear = true;
                else
                    codexArgs.push(arg);
                break;
            default:
                if (subcommand === 'steer') {
                    positionalSteer.push(arg);
                }
                else {
                    codexArgs.push(arg);
                }
                break;
        }
    }
    // Infer workspaceDir from Codex's `-C` / `--cd` flag when `--workspace` wasn't explicitly set.
    if (overrides.workspaceDir === undefined) {
        for (let i = 0; i < codexArgs.length; i += 1) {
            const a = codexArgs[i];
            if ((a === '-C' || a === '--cd') && i + 1 < codexArgs.length) {
                overrides.workspaceDir = path.resolve(codexArgs[i + 1]);
                break;
            }
            if (a.startsWith('--cd=')) {
                overrides.workspaceDir = path.resolve(a.slice('--cd='.length));
                break;
            }
        }
    }
    return {
        subcommand,
        clmOverrides: overrides,
        codexArgs,
        steerText: positionalSteer.join(' ').trim(),
        steerClear,
        explicitApiUpstream,
    };
}
/** Detect whether the local Codex installation should default to ChatGPT or OpenAI API mode. */
export function resolveEffectiveAuthMode(mode, explicitApiUpstream) {
    if (mode === 'chatgpt' || mode === 'api')
        return mode;
    if (explicitApiUpstream)
        return 'api';
    const codexHome = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
    const authPath = path.join(codexHome, 'auth.json');
    try {
        if (fs.existsSync(authPath)) {
            const parsed = JSON.parse(fs.readFileSync(authPath, 'utf8'));
            if (parsed.tokens || parsed.auth_mode === 'chatgpt')
                return 'chatgpt';
            if (parsed.OPENAI_API_KEY)
                return 'api';
        }
    }
    catch {
        // Ignore unreadable auth.json and fall back to env.
    }
    return process.env.OPENAI_API_KEY ? 'api' : 'chatgpt';
}
/** Build the `-c` config override flags passed to the `codex` binary. */
export function buildCodexLaunchArgs(params) {
    const args = [];
    if (params.authMode === 'chatgpt') {
        args.push('-c', 'model_provider="clm_proxy"', '-c', 'model_providers.clm_proxy.name="Codex CLM Proxy"', '-c', `model_providers.clm_proxy.base_url="${params.proxyBaseUrl}/backend-api/codex"`, '-c', 'model_providers.clm_proxy.wire_api="responses"', '-c', 'model_providers.clm_proxy.requires_openai_auth=true');
    }
    else {
        args.push('-c', 'model_provider="clm_proxy"', '-c', 'model_providers.clm_proxy.name="Codex CLM Proxy"', '-c', `model_providers.clm_proxy.base_url="${params.proxyBaseUrl}/v1"`, '-c', 'model_providers.clm_proxy.wire_api="responses"', '-c', 'model_providers.clm_proxy.env_key="OPENAI_API_KEY"');
    }
    if (params.disableAutoCompact) {
        args.push('-c', 'model_auto_compact_token_limit=99999999');
    }
    args.push(...params.passthroughArgs);
    return args;
}
export function formatConfigSnippet(mode, host, port) {
    const baseUrl = `http://${host}:${port}`;
    if (mode === 'chatgpt') {
        return `# Add to ~/.codex/config.toml (while \`codex-clm proxy --port ${port}\` is running):
model_provider = "clm_proxy"
model_auto_compact_token_limit = 99999999

[model_providers.clm_proxy]
name = "Codex CLM Proxy"
base_url = "${baseUrl}/backend-api/codex"
wire_api = "responses"
requires_openai_auth = true
`;
    }
    return `# Add to ~/.codex/config.toml (while \`codex-clm proxy --port ${port}\` is running):
model_provider = "clm_proxy"
model_auto_compact_token_limit = 99999999

[model_providers.clm_proxy]
name = "Codex CLM Proxy"
base_url = "${baseUrl}/v1"
wire_api = "responses"
env_key = "OPENAI_API_KEY"
`;
}
async function runStatus(host, port) {
    const res = await fetch(`http://${host}:${port}/__clm/status`);
    if (!res.ok) {
        throw new Error(`Proxy returned HTTP ${res.status}`);
    }
    const status = (await res.json());
    console.log(`Codex CLM Proxy (${status.host}:${status.port})`);
    console.log(`- Workspace: ${status.workspaceDir}`);
    console.log(`- Edit gate: ${status.editGate}`);
    console.log(`- Default steering: ${status.defaultSteering || '(none)'}`);
    console.log(`- Active sessions: ${status.sessions.length}`);
    for (const s of status.sessions) {
        const tokens = s.stats.lastProviderInputTokens ?? s.stats.lastEstimatedTokens;
        const limit = s.budget?.effectiveLimitTokens ?? 0;
        const pct = limit > 0 ? ` (${Math.round((tokens / limit) * 100)}%)` : '';
        console.log(`  * ${s.sessionId}`);
        console.log(`    mirror: ${s.mirrorPath}`);
        console.log(`    tokens: ~${tokens.toLocaleString('en-US')}${limit > 0 ? ` / ${limit.toLocaleString('en-US')}` : ''}${pct}`);
        console.log(`    edits:  ${s.stats.editsApplied} applied, ${s.stats.editsRejected} rejected, ~${s.stats.tokensSaved.toLocaleString('en-US')} tokens saved`);
        if (s.steering)
            console.log(`    steer:  ${s.steering}`);
    }
}
async function runSteer(host, port, instruction) {
    const res = await fetch(`http://${host}:${port}/__clm/steer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ instruction }),
    });
    if (!res.ok) {
        throw new Error(`Proxy returned HTTP ${res.status}`);
    }
    if (instruction.length === 0) {
        console.log('Cleared CLM steering policy.');
    }
    else {
        console.log(`Updated CLM steering policy:\n${instruction}`);
    }
}
async function main() {
    const parsed = parseCliArgs(process.argv.slice(2));
    if (parsed.subcommand === 'help') {
        console.log(HELP_TEXT);
        return;
    }
    if (parsed.subcommand === 'print-config') {
        const cfg = resolveConfig({ port: 8787, ...parsed.clmOverrides });
        const authMode = resolveEffectiveAuthMode(cfg.mode, parsed.explicitApiUpstream);
        console.log(formatConfigSnippet(authMode, cfg.host, cfg.port));
        return;
    }
    if (parsed.subcommand === 'mcp') {
        const cfg = resolveConfig({ port: 8787, ...parsed.clmOverrides });
        startMcpStdioServer({ defaultHost: cfg.host, defaultPort: cfg.port });
        return;
    }
    if (parsed.subcommand === 'status') {
        const cfg = resolveConfig({ port: 8787, ...parsed.clmOverrides });
        await runStatus(cfg.host, cfg.port);
        return;
    }
    if (parsed.subcommand === 'steer') {
        const cfg = resolveConfig({ port: 8787, ...parsed.clmOverrides });
        const text = parsed.steerClear ? '' : parsed.steerText;
        if (!parsed.steerClear && text.length === 0) {
            throw new Error('Usage: codex-clm steer "<instruction>" or codex-clm steer --clear');
        }
        await runSteer(cfg.host, cfg.port, text);
        return;
    }
    if (parsed.subcommand === 'proxy') {
        const cfg = resolveConfig({
            port: 8787,
            cleanupOnExit: false,
            ...parsed.clmOverrides,
        });
        const server = new ClmProxyServer(cfg);
        const { host, port, baseUrl } = await server.start();
        console.error(`[codex-clm] Persistent proxy listening on ${baseUrl}`);
        console.error(`[codex-clm] Workspace mirror dir: ${path.resolve(cfg.workspaceDir, cfg.mirrorDir)}`);
        console.error(`[codex-clm] ChatGPT backend URL : ${baseUrl}/backend-api/codex`);
        console.error(`[codex-clm] OpenAI API base URL : ${baseUrl}/v1`);
        console.error(`[codex-clm] Inspect status with : codex-clm status --port ${port} --host ${host}`);
        const shutdown = async () => {
            await server.stop();
            process.exit(0);
        };
        process.on('SIGINT', () => { void shutdown(); });
        process.on('SIGTERM', () => { void shutdown(); });
        return;
    }
    // Default: wrapper mode — start ephemeral proxy, spawn `codex`, clean up on exit.
    const cfg = resolveConfig(parsed.clmOverrides);
    const authMode = resolveEffectiveAuthMode(cfg.mode, parsed.explicitApiUpstream);
    const server = new ClmProxyServer(cfg);
    const { port, baseUrl } = await server.start();
    const codexBin = process.env.CODEX_BIN || 'codex';
    const launchArgs = buildCodexLaunchArgs({
        authMode,
        proxyBaseUrl: baseUrl,
        disableAutoCompact: cfg.disableAutoCompact,
        passthroughArgs: parsed.codexArgs,
    });
    console.error(`[codex-clm] Proxy ready on ${baseUrl} (mode=${authMode}, gate=${cfg.editGate}, `
        + `budget=${cfg.contextBudgetTokens > 0 ? cfg.contextBudgetTokens : 'auto'}, `
        + `status: codex-clm status --port ${port})`);
    const child = spawn(codexBin, launchArgs, {
        stdio: 'inherit',
        env: process.env,
    });
    const forwardSignal = (sig) => {
        if (!child.killed)
            child.kill(sig);
    };
    process.on('SIGINT', () => forwardSignal('SIGINT'));
    process.on('SIGTERM', () => forwardSignal('SIGTERM'));
    child.on('error', async (err) => {
        console.error(`[codex-clm] Failed to launch "${codexBin}": ${err.message}`);
        await server.stop();
        process.exit(1);
    });
    child.on('exit', async (code, signal) => {
        await server.stop();
        if (signal) {
            process.kill(process.pid, signal);
            return;
        }
        process.exit(code ?? 0);
    });
}
const isDirectExecution = (() => {
    if (!process.argv[1])
        return false;
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
    }
    catch {
        return false;
    }
})();
if (isDirectExecution) {
    void main().catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[codex-clm] Error: ${message}`);
        process.exit(1);
    });
}
//# sourceMappingURL=cli.js.map