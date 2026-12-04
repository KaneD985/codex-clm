#!/usr/bin/env node
/**
 * `codex-clm` CLI — launcher wrapper, standalone proxy daemon, and control client
 * for Context Language Model (CLM) live-context editing in OpenAI Codex.
 */
import type { CodexClmConfig, ProxyAuthMode } from './config.js';
export interface ParsedCliArgs {
    readonly subcommand: 'wrap' | 'proxy' | 'status' | 'steer' | 'print-config' | 'mcp' | 'help';
    readonly clmOverrides: Partial<CodexClmConfig>;
    readonly codexArgs: string[];
    readonly steerText: string;
    readonly steerClear: boolean;
    readonly explicitApiUpstream: boolean;
}
export declare function parseCliArgs(argv: readonly string[]): ParsedCliArgs;
/** Detect whether the local Codex installation should default to ChatGPT or OpenAI API mode. */
export declare function resolveEffectiveAuthMode(mode: ProxyAuthMode, explicitApiUpstream: boolean): 'chatgpt' | 'api';
/** Build the `-c` config override flags passed to the `codex` binary. */
export declare function buildCodexLaunchArgs(params: {
    readonly authMode: 'chatgpt' | 'api';
    readonly proxyBaseUrl: string;
    readonly disableAutoCompact: boolean;
    readonly passthroughArgs: readonly string[];
}): string[];
export declare function formatConfigSnippet(mode: 'chatgpt' | 'api', host: string, port: number): string;
//# sourceMappingURL=cli.d.ts.map