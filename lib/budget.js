/**
 * Per-session token budget tracker with escalating re-arming reminders.
 */
function fmt(n) {
    return Math.max(0, Math.round(n)).toLocaleString('en-US');
}
export class SessionBudgetTracker {
    firedRatios = new Set();
    evaluate(currentTokens, inferredModelWindow, config, mirrorDisplayPath) {
        const rawBudgetTokens = config.contextBudgetTokens > 0
            ? config.contextBudgetTokens
            : inferredModelWindow;
        const effectiveLimitTokens = rawBudgetTokens > 0
            ? Math.max(1, rawBudgetTokens - config.reserveTokens)
            : 0;
        const ratio = effectiveLimitTokens > 0 ? currentTokens / effectiveLimitTokens : null;
        const snapshot = {
            currentTokens,
            effectiveLimitTokens,
            rawBudgetTokens,
            ratio,
        };
        const gauge = ratio !== null
            ? `[CLM context: ~${fmt(currentTokens)} / ${fmt(effectiveLimitTokens)} tokens (${Math.round(ratio * 100)}%) | mirror: ${mirrorDisplayPath}]`
            : `[CLM context: ~${fmt(currentTokens)} tokens | mirror: ${mirrorDisplayPath}]`;
        if (ratio === null) {
            return { snapshot, nudge: null, gauge };
        }
        for (const fired of [...this.firedRatios]) {
            if (ratio < fired)
                this.firedRatios.delete(fired);
        }
        if (config.urgentRatio > 0 && ratio >= config.urgentRatio) {
            return {
                snapshot,
                gauge,
                nudge: `[CLM URGENT] Context is at ~${fmt(currentTokens)} / ${fmt(effectiveLimitTokens)} tokens (${Math.round(ratio * 100)}%). Compact stale turns in ${mirrorDisplayPath} immediately.`,
            };
        }
        let highestNew = null;
        for (const threshold of config.nudgeRatios) {
            if (ratio >= threshold && !this.firedRatios.has(threshold)) {
                this.firedRatios.add(threshold);
                highestNew = threshold;
            }
        }
        if (highestNew !== null) {
            return {
                snapshot,
                gauge,
                nudge: `[CLM NOTICE] Context reached ~${fmt(currentTokens)} / ${fmt(effectiveLimitTokens)} tokens (${Math.round(ratio * 100)}%). Consider condensing older tool outputs in ${mirrorDisplayPath}.`,
            };
        }
        return { snapshot, nudge: null, gauge };
    }
    reset() {
        this.firedRatios.clear();
    }
}
//# sourceMappingURL=budget.js.map