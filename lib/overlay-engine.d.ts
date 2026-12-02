/**
 * Non-destructive Overlay Projection & Minimal-Diff Sync Engine for Codex CLI.
 *
 * Because Codex CLI resends its full in-memory `input` array on every turn,
 * this engine maintains a composable stack of overlay rules per session:
 * 1. Incoming `rawItems` are projected through existing overlays so prior CLM
 *    compactions persist across turns (and across `codex resume` when saved).
 * 2. The editable region of the projected items is mirrored to disk as
 *    `[[CTX_TURN N role=...]]`.
 * 3. When the model edits the mirror file, the minimal prefix/suffix-preserving,
 *    tool-pairing-balanced diff is recorded as a new overlay rule (either a
 *    1-to-1 tool output rewrite or a balanced span replacement) and validated
 *    against the active edit gate (`fit` / `shrink`).
 */
import type { CodexClmConfig } from './config.js';
import type { EditGateResult } from './edit-gate.js';
import type { ResponseInputItem } from './responses-types.js';
export interface RenderedTurn {
    readonly turnNumber: number;
    readonly itemIndex: number;
    readonly anchorKey: string;
    readonly itemType: string;
    readonly role: string;
    readonly body: string;
}
export interface EditableMirrorSnapshot {
    readonly protectCount: number;
    readonly editableEndExclusive: number;
    readonly turns: readonly RenderedTurn[];
    readonly text: string;
    readonly sha256: string;
}
export interface ParsedSection {
    readonly role: string;
    readonly body: string;
}
export type OverlayRule = {
    readonly id: string;
    readonly kind: 'output-rewrite';
    readonly anchorKey: string;
    readonly newOutput: string;
    readonly tokensBefore: number;
    readonly tokensAfter: number;
    readonly createdAt: number;
} | {
    readonly id: string;
    readonly kind: 'span-replace';
    readonly anchorKeys: readonly string[];
    readonly replacementItem: ResponseInputItem;
    readonly preservedPrefixTurns: number;
    readonly preservedSuffixTurns: number;
    readonly tokensBefore: number;
    readonly tokensAfter: number;
    readonly createdAt: number;
};
export type PlannedOverlaySync = {
    readonly kind: 'noop';
} | {
    readonly kind: 'output-rewrite';
    readonly anchorKey: string;
    readonly itemIndex: number;
    readonly newOutput: string;
} | {
    readonly kind: 'span-replace';
    readonly startIdx: number;
    readonly endIdx: number;
    readonly anchorKeys: readonly string[];
    readonly replacementText: string;
    readonly preservedPrefixTurns: number;
    readonly preservedSuffixTurns: number;
};
export interface OverlayApplyOutcome {
    readonly status: 'unchanged' | 'applied' | 'rejected';
    readonly note?: string;
    readonly rule?: OverlayRule;
    readonly gate?: EditGateResult;
    readonly projectedItems: ResponseInputItem[];
}
/** Apply all recorded overlay rules in order onto Codex's incoming `rawItems`. */
export declare function projectInputWithOverlays(rawItems: readonly ResponseInputItem[], overlays: readonly OverlayRule[]): ResponseInputItem[];
/**
 * Determine how many leading projected items remain pinned outside the editable file:
 * - Leading `system` / `developer` messages are always protected.
 * - When `protectInitialUser` is true, also pin through the first real user prompt.
 */
export declare function computeProtectCount(items: readonly ResponseInputItem[], protectInitialUser: boolean): number;
/**
 * Render the editable, tool-pairing-balanced portion of `projectedItems` into
 * the CLM `[[CTX_TURN N role=...]]` mirror string.
 */
export declare function renderEditableMirror(projectedItems: readonly ResponseInputItem[], protectInitialUser: boolean): EditableMirrorSnapshot;
/** Tolerantly parse an arbitrarily-edited mirror file back into ordered sections. */
export declare function parseEditedMirror(editedText: string): ParsedSection[];
export declare function formatReplacementSections(sections: readonly ParsedSection[]): string;
/**
 * Plan the minimal prefix- and suffix-preserving overlay rule matching an edit
 * to the mirror file, aligned to Responses API tool-call / tool-output balance.
 */
export declare function planOverlaySync(snapshot: EditableMirrorSnapshot, editedText: string, projectedItems: readonly ResponseInputItem[]): PlannedOverlaySync;
/**
 * Evaluate a planned sync against the edit gate and, if accepted, construct
 * the new overlay rule and return the updated projected items.
 */
export declare function applyPlannedOverlay(params: {
    readonly plan: PlannedOverlaySync;
    readonly projectedItems: readonly ResponseInputItem[];
    readonly instructions: string | undefined;
    readonly config: CodexClmConfig;
    readonly effectiveLimitTokens: number;
    readonly fileName: string;
}): OverlayApplyOutcome;
//# sourceMappingURL=overlay-engine.d.ts.map