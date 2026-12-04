/**
 * Configuration model and defaults for `codex-clm`.
 */
export type EditGateMode = 'fit' | 'shrink';
export type ProxyAuthMode = 'auto' | 'chatgpt' | 'api';
export interface CodexClmConfig {
    /** Proxy listen host (default: `127.0.0.1`). */
    readonly host: string;
    /** Proxy listen port (`0` picks an ephemeral port in wrapper mode; `8787` in proxy mode). */
    readonly port: number;
    /** Upstream routing mode for the launcher (`auto` | `chatgpt` | `api`). */
    readonly mode: ProxyAuthMode;
    /** Upstream origin for ChatGPT subscription backend (`/backend-api/...`). */
    readonly chatgptUpstream: string;
    /** Upstream origin for standard OpenAI API (`/v1/...` or `/responses`). */
    readonly apiUpstream: string;
    /** Workspace root directory where the mirror folder lives. */
    readonly workspaceDir: string;
    /** True when `workspaceDir` was explicitly pinned (disables per-session `<cwd>` auto-detection). */
    readonly explicitWorkspace: boolean;
    /** Mirror directory relative to `workspaceDir` (or absolute). Default: `.codex-clm`. */
    readonly mirrorDir: string;
    /** Keep leading system/developer messages and the initial user task outside the editable mirror. */
    readonly protectInitialUser: boolean;
    /** Edit gate: `fit` (accept edits within budget) or `shrink` (require strict token reduction). */
    readonly editGate: EditGateMode;
    /** Effective token budget (0 = auto-detect from model window or usage hints). */
    readonly contextBudgetTokens: number;
    /** Reserved output tokens subtracted from the context budget. */
    readonly reserveTokens: number;
    /** One-shot escalating reminder ratios (re-armed after shrinking below threshold). */
    readonly nudgeRatios: readonly number[];
    /** Persistent urgent reminder ratio (0 disables). */
    readonly urgentRatio: number;
    /** Optional natural-language In-Context Steering policy. */
    readonly steeringInstruction: string;
    /** Append a compact context gauge notice on each turn. */
    readonly showContextGauge: boolean;
    /** Raise `model_auto_compact_token_limit` when launching Codex so CLM leads compaction. */
    readonly disableAutoCompact: boolean;
    /** Persist per-session overlays to disk so `codex resume` keeps prior CLM edits. */
    readonly persistOverlays: boolean;
    /** Remove temporary mirror files when the wrapper exits. */
    readonly cleanupOnExit: boolean;
    /** Verbose proxy logging to stderr. */
    readonly verbose: boolean;
}
export declare const DEFAULT_CONFIG: CodexClmConfig;
export declare function resolveConfig(overrides?: Partial<CodexClmConfig>): CodexClmConfig;
//# sourceMappingURL=config.d.ts.map