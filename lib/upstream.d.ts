/**
 * Zero-dependency upstream HTTP/HTTPS transport with `HTTP_PROXY` / `HTTPS_PROXY`
 * / `ALL_PROXY` / `NO_PROXY` support (including HTTP CONNECT tunneling for TLS).
 */
import type { IncomingMessage } from 'node:http';
export interface UpstreamRequestOptions {
    readonly url: string;
    readonly method: string;
    readonly headers: Record<string, string | string[]>;
    readonly body?: Buffer;
    readonly env?: NodeJS.ProcessEnv;
}
/** Check whether `hostname` matches a standard `NO_PROXY` entry list. */
export declare function isNoProxyHost(hostname: string, noProxyRaw: string | undefined): boolean;
/** Resolve the HTTP(S) proxy URL for a target URL from environment variables, or null if direct. */
export declare function resolveEnvProxyUrl(targetUrl: URL, env?: NodeJS.ProcessEnv): URL | null;
/**
 * Send an upstream HTTP/HTTPS request and resolve with the streaming `IncomingMessage`.
 * Transparently honors `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, and `NO_PROXY`.
 */
export declare function sendUpstreamRequest(options: UpstreamRequestOptions): Promise<IncomingMessage>;
//# sourceMappingURL=upstream.d.ts.map