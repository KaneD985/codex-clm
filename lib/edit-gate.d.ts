/**
 * Original edit-acceptance policy (`fit` vs `shrink`) for Codex CLM mirror edits.
 */
import type { EditGateMode } from './config.js';
export interface EditGateInput {
    readonly mode: EditGateMode;
    readonly effectiveLimitTokens: number;
    readonly beforeTotalTokens: number;
    readonly afterTotalTokens: number;
    readonly beforeSpanTokens: number;
    readonly afterSpanTokens: number;
    readonly fileName: string;
}
export interface EditGateResult {
    readonly accepted: boolean;
    readonly deltaTokens: number;
    readonly note: string;
}
export declare function evaluateEditGate(input: EditGateInput): EditGateResult;
//# sourceMappingURL=edit-gate.d.ts.map