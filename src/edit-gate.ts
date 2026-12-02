/**
 * Original edit-acceptance policy (`fit` vs `shrink`) for Codex CLM mirror edits.
 */

import type { EditGateMode } from './config.js'

export interface EditGateInput {
  readonly mode: EditGateMode
  readonly effectiveLimitTokens: number
  readonly beforeTotalTokens: number
  readonly afterTotalTokens: number
  readonly beforeSpanTokens: number
  readonly afterSpanTokens: number
  readonly fileName: string
}

export interface EditGateResult {
  readonly accepted: boolean
  readonly deltaTokens: number
  readonly note: string
}

function fmt(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString('en-US')
}

export function evaluateEditGate(input: EditGateInput): EditGateResult {
  const deltaTokens = input.afterSpanTokens - input.beforeSpanTokens
  const increased = deltaTokens > 0

  if (increased) {
    const fitsWithinBudget = input.mode === 'fit'
      && input.effectiveLimitTokens > 0
      && input.afterTotalTokens <= input.effectiveLimitTokens

    if (!fitsWithinBudget) {
      const policyReason = input.mode === 'fit' && input.effectiveLimitTokens > 0
        ? `Result exceeds the active ${fmt(input.effectiveLimitTokens)}-token ceiling.`
        : 'Current gate policy ("shrink") requires edits to reduce token count.'
      return {
        accepted: false,
        deltaTokens,
        note: `[CLM ${input.fileName}] Edit reverted (not applied): token estimate grew from ~${fmt(input.beforeTotalTokens)} to ~${fmt(input.afterTotalTokens)}. ${policyReason} Condense or drop outdated turns instead of expanding the file.`,
      }
    }
  }

  const pct = input.beforeTotalTokens > 0
    ? Math.round(((input.afterTotalTokens - input.beforeTotalTokens) / input.beforeTotalTokens) * 100)
    : 0
  const pctLabel = pct > 0 ? `+${pct}%` : `${pct}%`

  return {
    accepted: true,
    deltaTokens,
    note: `[CLM ${input.fileName}] Edit synced: live context ~${fmt(input.beforeTotalTokens)} -> ~${fmt(input.afterTotalTokens)} tokens (${pctLabel}).`,
  }
}
