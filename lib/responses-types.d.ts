/**
 * OpenAI Responses API item types, deterministic anchoring, token estimation,
 * and tool-call / tool-output balance checks for Codex traffic.
 */
export interface ResponseContentPart {
    readonly type: string;
    readonly text?: string;
    readonly image_url?: string;
    readonly [key: string]: unknown;
}
export interface ResponseInputItem {
    readonly type?: string;
    readonly id?: string;
    readonly role?: string;
    readonly call_id?: string;
    readonly name?: string;
    readonly arguments?: unknown;
    readonly input?: unknown;
    readonly action?: unknown;
    readonly output?: unknown;
    readonly content?: string | readonly ResponseContentPart[];
    readonly summary?: readonly {
        readonly type?: string;
        readonly text?: string;
    }[];
    readonly encrypted_content?: string;
    readonly [key: string]: unknown;
}
export interface ResponsesRequestBody {
    model?: string;
    instructions?: string;
    input?: string | ResponseInputItem[];
    previous_response_id?: string;
    prompt_cache_key?: string;
    [key: string]: unknown;
}
export declare function sha256Hex(text: string): string;
/** Fast heuristic token estimator (~3.5 chars/token for mixed code + CJK + prose). */
export declare function estimateTextTokens(text: string): number;
export declare function extractContentText(content: string | readonly ResponseContentPart[] | undefined): string;
export declare function stringifyOutput(value: unknown): string;
export declare function isToolCallItem(item: ResponseInputItem): boolean;
export declare function isToolOutputItem(item: ResponseInputItem): boolean;
export declare function isReasoningItem(item: ResponseInputItem): boolean;
/** Display role shown in `[[CTX_TURN N role=<role>]]`. */
export declare function displayRoleOfItem(item: ResponseInputItem): string;
/** Serialize any Responses API item to editable plain text. */
export declare function renderItemBody(item: ResponseInputItem): string;
/** Estimate tokens contributed by a single Responses API item. */
export declare function estimateItemTokens(item: ResponseInputItem): number;
/** Estimate tokens across an entire input item list + instructions. */
export declare function estimateRequestTokens(items: readonly ResponseInputItem[], instructions?: string): number;
/**
 * Compute deterministic, collision-resistant anchor keys for each item in a list.
 * Identical repeated items get `#<occurrence>` suffixes so overlay matching is unambiguous.
 */
export declare function computeAnchorKeys(items: readonly ResponseInputItem[]): string[];
/**
 * Compute cut-balance array of length `items.length + 1`.
 * `cuts[i]` is true iff no open `call_id` spans across the boundary before `items[i]`,
 * and `items[i]` is not a `reasoning` item orphaned from its immediately following assistant/tool call.
 */
export declare function computeCutBalances(items: readonly ResponseInputItem[]): boolean[];
/** Known context window sizes for popular Codex / OpenAI models when budget is auto. */
export declare function inferModelContextWindow(model?: string): number;
//# sourceMappingURL=responses-types.d.ts.map