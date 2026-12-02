/**
 * Original CLM instructions injected into Codex's `instructions` field.
 */

import type { CodexClmConfig } from './config.js'

export function buildCodexClmInstructions(params: {
  readonly mirrorDisplayPath: string
  readonly effectiveBudgetTokens: number
  readonly config: CodexClmConfig
  readonly runtimeSteering?: string
}): string {
  const { mirrorDisplayPath, effectiveBudgetTokens, config, runtimeSteering } = params
  const budgetLine = effectiveBudgetTokens > 0
    ? `Active context target: ~${effectiveBudgetTokens.toLocaleString('en-US')} tokens.`
    : 'Estimated context size is reported in CLM status notices.'

  const gateLine = config.editGate === 'shrink'
    ? 'Edit gate (`shrink`): edits apply only when they strictly reduce estimated token count.'
    : effectiveBudgetTokens > 0
      ? `Edit gate (\`fit\`): edits apply whenever the resulting context fits within ~${effectiveBudgetTokens.toLocaleString('en-US')} tokens.`
      : 'Edit gate (`fit`): keep edits concise and focused.'

  const steering = (runtimeSteering ?? config.steeringInstruction).trim()
  const steeringBlock = steering.length > 0
    ? `\n### Active Steering Policy\n${steering}\n`
    : ''

  return `## Live Context Management (Codex CLM — Context as a File)

${budgetLine}

Your editable conversation history is mirrored to \`${mirrorDisplayPath}\` before every turn. You can directly edit this file with shell scripts or file-editing tools to prune verbose outputs, summarize completed sub-investigations, offload raw logs to disk, or maintain compact notes/ledgers. Valid edits are automatically synced to your live context on the next request while keeping the user's full local Codex transcript untouched.

### Mirror Format & Rules
- Editable items are numbered from 1 using \`[[CTX_TURN <n> role=<role>]]\` headers (${config.protectInitialUser ? 'system/developer instructions and the initial user request are protected outside the file' : 'system/developer instructions are protected outside the file'}).
- **Edit with code rather than retyping long passages.** Match turns by header, e.g.:
\`\`\`bash
python3 - <<'PY'
import re
p = "${mirrorDisplayPath}"
s = open(p).read()
s = re.sub(
    r"(\\[\\[CTX_TURN 4 [^\\]]*\\]\\]).*?(?=\\n\\[\\[CTX_TURN|\\Z)",
    r"\\1\\n[summary: analyzed auth.ts:88; token refresh race fixed]",
    s,
    flags=re.S,
)
open(p, "w").write(s)
PY
\`\`\`
- Avoid printing the whole mirror file with \`cat\` unless needed—its contents are already in your active context.
- Keep headers for turns you retain; emptying a turn's body drops it. Custom note blocks like \`[[CTX_TURN 1 role=notes]]\` are supported.
- ${gateLine}

### Cache-Aware Compaction Tips
- Leave untouched leading turns intact whenever possible to maximize prompt prefix caching.
- Prefer one batched cleanup after completing a subtask rather than many tiny edits.
- Retain concrete file paths, line numbers, error messages, and verified conclusions when condensing outputs.${steeringBlock}`
}
