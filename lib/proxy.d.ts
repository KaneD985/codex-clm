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
import type { IncomingMessage } from 'node:http';
import type { BudgetSnapshot } from './budget.js';
import type { CodexClmConfig } from './config.js';
import type { ResponseInputItem, ResponsesRequestBody } from './responses-types.js';
export interface ProxySessionStats {
    requestsSeen: number;
    editsApplied: number;
    editsRejected: number;
    tokensSaved: number;
    lastProviderInputTokens: number | null;
    lastEstimatedTokens: number;
    overlayCount: number;
}
export interface ClmStatusResponse {
    readonly host: string;
    readonly port: number;
    readonly workspaceDir: string;
    readonly editGate: string;
    readonly defaultSteering: string;
    readonly sessions: readonly {
        readonly sessionId: string;
        readonly mirrorPath: string;
        readonly displayPath: string;
        readonly model: string | undefined;
        readonly steering: string;
        readonly stats: Readonly<ProxySessionStats>;
        readonly budget: BudgetSnapshot | null;
    }[];
}
/** Derive a stable per-conversation session ID from Codex headers, cache key, or first user message. */
export declare function deriveSessionId(headers: IncomingMessage['headers'], body: ResponsesRequestBody): string;
/**
 * Extract the workspace directory from Codex's `<environment_context><cwd>...</cwd>` block.
 * Allows a single persistent `codex-clm proxy` daemon to serve multiple projects in Codex Desktop.
 */
export declare function extractWorkspaceFromInput(items: readonly ResponseInputItem[]): string | undefined;
export declare class ClmProxyServer {
    readonly config: CodexClmConfig;
    private server;
    private listeningPort;
    private readonly sessions;
    private globalSteeringOverride;
    constructor(config: CodexClmConfig);
    get port(): number;
    get baseUrl(): string;
    start(): Promise<{
        readonly host: string;
        readonly port: number;
        readonly baseUrl: string;
    }>;
    stop(): Promise<void>;
    setSteering(instruction: string | undefined, sessionId?: string): void;
    getStatus(): ClmStatusResponse;
    private _getOrCreateSession;
    private _handleRequest;
    private _processResponsesRequest;
    private _handleControlRequest;
}
//# sourceMappingURL=proxy.d.ts.map