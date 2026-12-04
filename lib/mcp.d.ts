/**
 * Zero-dependency MCP (Model Context Protocol) stdio server for `codex-clm`.
 *
 * Exposes live CLM control-plane tools (`clm_status`, `clm_steer`, `clm_reset`,
 * `clm_setup_guide`) to OpenAI Codex CLI and Codex Desktop without any external
 * runtime dependencies.
 */
export interface McpServerOptions {
    readonly defaultHost?: string;
    readonly defaultPort?: number;
}
interface JsonRpcRequest {
    readonly jsonrpc?: string;
    readonly id?: string | number | null;
    readonly method?: string;
    readonly params?: Record<string, unknown>;
}
interface JsonRpcResponse {
    readonly jsonrpc: '2.0';
    readonly id: string | number | null;
    readonly result?: unknown;
    readonly error?: {
        readonly code: number;
        readonly message: string;
    };
}
export declare const CLM_MCP_TOOLS: readonly [{
    readonly name: "clm_status";
    readonly description: "Inspect the running local codex-clm proxy: active sessions, LIVE_CTX mirror file paths, token usage, edits applied/rejected, and total tokens saved.";
    readonly inputSchema: {
        readonly type: "object";
        readonly properties: {
            readonly port: {
                readonly type: "integer";
                readonly description: "Local codex-clm proxy port (defaults to CODEX_CLM_PORT or 8787).";
            };
            readonly host: {
                readonly type: "string";
                readonly description: "Local codex-clm proxy host (default: 127.0.0.1).";
            };
        };
        readonly additionalProperties: false;
    };
}, {
    readonly name: "clm_steer";
    readonly description: "Set or clear the natural-language In-Context Steering policy on the running codex-clm proxy (applies on the next turn).";
    readonly inputSchema: {
        readonly type: "object";
        readonly properties: {
            readonly instruction: {
                readonly type: "string";
                readonly description: "Natural-language context-management steering policy.";
            };
            readonly clear: {
                readonly type: "boolean";
                readonly description: "Set true to clear the current steering policy.";
            };
            readonly sessionId: {
                readonly type: "string";
                readonly description: "Optional specific sessionId to target.";
            };
            readonly port: {
                readonly type: "integer";
                readonly description: "Local codex-clm proxy port (default: 8787).";
            };
            readonly host: {
                readonly type: "string";
                readonly description: "Local codex-clm proxy host (default: 127.0.0.1).";
            };
        };
        readonly additionalProperties: false;
    };
}, {
    readonly name: "clm_reset";
    readonly description: "Reset recorded CLM overlays on the running proxy for a specific session or all sessions so full uncompacted history is sent on the next turn.";
    readonly inputSchema: {
        readonly type: "object";
        readonly properties: {
            readonly sessionId: {
                readonly type: "string";
                readonly description: "Optional specific sessionId to reset (omit to reset all).";
            };
            readonly port: {
                readonly type: "integer";
                readonly description: "Local codex-clm proxy port (default: 8787).";
            };
            readonly host: {
                readonly type: "string";
                readonly description: "Local codex-clm proxy host (default: 127.0.0.1).";
            };
        };
        readonly additionalProperties: false;
    };
}, {
    readonly name: "clm_setup_guide";
    readonly description: "Return copy-paste setup instructions and ~/.codex/config.toml snippets for enabling the local codex-clm proxy in Codex CLI or Codex Desktop.";
    readonly inputSchema: {
        readonly type: "object";
        readonly properties: {
            readonly mode: {
                readonly type: "string";
                readonly enum: readonly ["chatgpt", "api"];
                readonly description: "Authentication mode: chatgpt (ChatGPT subscription login) or api (OPENAI_API_KEY).";
            };
            readonly port: {
                readonly type: "integer";
                readonly description: "Local proxy port (default: 8787).";
            };
        };
        readonly additionalProperties: false;
    };
}];
export declare function executeClmMcpTool(name: string, args: Record<string, unknown>, defaults: Required<McpServerOptions>): Promise<{
    readonly text: string;
    readonly isError?: boolean;
}>;
/** Handle a single MCP JSON-RPC 2.0 request and return a response (or null for notifications). */
export declare function handleMcpMessage(msg: JsonRpcRequest, options?: McpServerOptions): Promise<JsonRpcResponse | null>;
/** Run the newline-delimited JSON-RPC 2.0 MCP server over stdin/stdout. */
export declare function startMcpStdioServer(options?: McpServerOptions): void;
export {};
//# sourceMappingURL=mcp.d.ts.map