/**
 * Configuration model and defaults for `codex-clm`.
 */

export type EditGateMode = 'fit' | 'shrink'
export type ProxyAuthMode = 'auto' | 'chatgpt' | 'api'

export interface CodexClmConfig {
  /** Proxy listen host (default: `127.0.0.1`). */
  readonly host: string
  /** Proxy listen port (`0` picks an ephemeral port in wrapper mode; `8787` in proxy mode). */
  readonly port: number
  /** Upstream routing mode for the launcher (`auto` | `chatgpt` | `api`). */
  readonly mode: ProxyAuthMode
  /** Upstream origin for ChatGPT subscription backend (`/backend-api/...`). */
  readonly chatgptUpstream: string
  /** Upstream origin for standard OpenAI API (`/v1/...` or `/responses`). */
  readonly apiUpstream: string
  /** Workspace root directory where the mirror folder lives. */
  readonly workspaceDir: string
  /** True when `workspaceDir` was explicitly pinned (disables per-session `<cwd>` auto-detection). */
  readonly explicitWorkspace: boolean
  /** Mirror directory relative to `workspaceDir` (or absolute). Default: `.codex-clm`. */
  readonly mirrorDir: string
  /** Keep leading system/developer messages and the initial user task outside the editable mirror. */
  readonly protectInitialUser: boolean
  /** Edit gate: `fit` (accept edits within budget) or `shrink` (require strict token reduction). */
  readonly editGate: EditGateMode
  /** Effective token budget (0 = auto-detect from model window or usage hints). */
  readonly contextBudgetTokens: number
  /** Reserved output tokens subtracted from the context budget. */
  readonly reserveTokens: number
  /** One-shot escalating reminder ratios (re-armed after shrinking below threshold). */
  readonly nudgeRatios: readonly number[]
  /** Persistent urgent reminder ratio (0 disables). */
  readonly urgentRatio: number
  /** Optional natural-language In-Context Steering policy. */
  readonly steeringInstruction: string
  /** Append a compact context gauge notice on each turn. */
  readonly showContextGauge: boolean
  /** Raise `model_auto_compact_token_limit` when launching Codex so CLM leads compaction. */
  readonly disableAutoCompact: boolean
  /** Persist per-session overlays to disk so `codex resume` keeps prior CLM edits. */
  readonly persistOverlays: boolean
  /** Remove temporary mirror files when the wrapper exits. */
  readonly cleanupOnExit: boolean
  /** Verbose proxy logging to stderr. */
  readonly verbose: boolean
}

export const DEFAULT_CONFIG: CodexClmConfig = Object.freeze({
  host: '127.0.0.1',
  port: 0,
  mode: 'auto',
  chatgptUpstream: 'https://chatgpt.com',
  apiUpstream: 'https://api.openai.com',
  workspaceDir: process.cwd(),
  explicitWorkspace: false,
  mirrorDir: '.codex-clm',
  protectInitialUser: true,
  editGate: 'fit',
  contextBudgetTokens: 0,
  reserveTokens: 2048,
  nudgeRatios: Object.freeze([0.5, 0.75, 0.9]),
  urgentRatio: 0.85,
  steeringInstruction: '',
  showContextGauge: true,
  disableAutoCompact: true,
  persistOverlays: true,
  cleanupOnExit: true,
  verbose: false,
})

export function resolveConfig(overrides: Partial<CodexClmConfig> = {}): CodexClmConfig {
  const mode = overrides.mode ?? (process.env.CODEX_CLM_MODE as ProxyAuthMode | undefined) ?? DEFAULT_CONFIG.mode
  if (mode !== 'auto' && mode !== 'chatgpt' && mode !== 'api') {
    throw new Error(`codex-clm: invalid mode "${String(mode)}" (expected auto, chatgpt, or api)`)
  }

  const editGate = overrides.editGate ?? (process.env.CODEX_CLM_GATE as EditGateMode | undefined) ?? DEFAULT_CONFIG.editGate
  if (editGate !== 'fit' && editGate !== 'shrink') {
    throw new Error(`codex-clm: invalid editGate "${String(editGate)}" (expected fit or shrink)`)
  }

  const envBudget = process.env.CODEX_CLM_BUDGET ? Number(process.env.CODEX_CLM_BUDGET) : undefined
  const contextBudgetTokens = overrides.contextBudgetTokens ?? envBudget ?? DEFAULT_CONFIG.contextBudgetTokens
  if (!Number.isFinite(contextBudgetTokens) || contextBudgetTokens < 0) {
    throw new Error(`codex-clm: contextBudgetTokens must be >= 0`)
  }

  const rawRatios = overrides.nudgeRatios ?? DEFAULT_CONFIG.nudgeRatios
  const nudgeRatios = [...new Set(rawRatios.filter(r => Number.isFinite(r) && r > 0 && r < 1))]
    .sort((a, b) => a - b)

  const urgentRatio = overrides.urgentRatio ?? DEFAULT_CONFIG.urgentRatio
  if (!Number.isFinite(urgentRatio) || urgentRatio < 0 || urgentRatio >= 1) {
    throw new Error(`codex-clm: urgentRatio must be in [0, 1)`)
  }

  const chatgptUpstream = (overrides.chatgptUpstream ?? process.env.CODEX_CLM_CHATGPT_UPSTREAM ?? DEFAULT_CONFIG.chatgptUpstream).replace(/\/+$/, '')
  const apiUpstream = (overrides.apiUpstream ?? process.env.CODEX_CLM_API_UPSTREAM ?? DEFAULT_CONFIG.apiUpstream).replace(/\/+$/, '')

  return Object.freeze({
    host: overrides.host ?? process.env.CODEX_CLM_HOST ?? DEFAULT_CONFIG.host,
    port: overrides.port ?? DEFAULT_CONFIG.port,
    mode,
    chatgptUpstream,
    apiUpstream,
    workspaceDir: overrides.workspaceDir ?? DEFAULT_CONFIG.workspaceDir,
    explicitWorkspace: overrides.explicitWorkspace ?? false,
    mirrorDir: (overrides.mirrorDir ?? process.env.CODEX_CLM_MIRROR_DIR ?? DEFAULT_CONFIG.mirrorDir).trim() || '.codex-clm',
    protectInitialUser: overrides.protectInitialUser ?? DEFAULT_CONFIG.protectInitialUser,
    editGate,
    contextBudgetTokens: Math.floor(contextBudgetTokens),
    reserveTokens: Math.max(0, Math.floor(overrides.reserveTokens ?? DEFAULT_CONFIG.reserveTokens)),
    nudgeRatios: Object.freeze(nudgeRatios),
    urgentRatio,
    steeringInstruction: (overrides.steeringInstruction ?? process.env.CODEX_CLM_STEER ?? DEFAULT_CONFIG.steeringInstruction).trim(),
    showContextGauge: overrides.showContextGauge ?? DEFAULT_CONFIG.showContextGauge,
    disableAutoCompact: overrides.disableAutoCompact ?? DEFAULT_CONFIG.disableAutoCompact,
    persistOverlays: overrides.persistOverlays ?? DEFAULT_CONFIG.persistOverlays,
    cleanupOnExit: overrides.cleanupOnExit ?? DEFAULT_CONFIG.cleanupOnExit,
    verbose: overrides.verbose ?? (process.env.CODEX_CLM_VERBOSE === '1'),
  })
}
