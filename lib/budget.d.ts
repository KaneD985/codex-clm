/**
 * Per-session token budget tracker with escalating re-arming reminders.
 */
import type { CodexClmConfig } from './config.js';
export interface BudgetSnapshot {
    readonly currentTokens: number;
    readonly effectiveLimitTokens: number;
    readonly rawBudgetTokens: number;
    readonly ratio: number | null;
}
export declare class SessionBudgetTracker {
    private readonly firedRatios;
    evaluate(currentTokens: number, inferredModelWindow: number, config: CodexClmConfig, mirrorDisplayPath: string): {
        readonly snapshot: BudgetSnapshot;
        readonly nudge: string | null;
        readonly gauge: string;
    };
    reset(): void;
}
//# sourceMappingURL=budget.d.ts.map