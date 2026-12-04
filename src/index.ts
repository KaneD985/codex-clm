/**
 * Public programmatic entry point for `codex-clm`.
 */

export { SessionBudgetTracker } from './budget.js'
export type { BudgetSnapshot } from './budget.js'
export { DEFAULT_CONFIG, resolveConfig } from './config.js'
export type { CodexClmConfig, EditGateMode, ProxyAuthMode } from './config.js'
export { evaluateEditGate } from './edit-gate.js'
export type { EditGateInput, EditGateResult } from './edit-gate.js'
export {
  cleanupMirrorFiles,
  ensureMirrorDirectory,
  loadPersistedOverlays,
  readMirrorFile,
  resolveMirrorLocation,
  sanitizeSessionId,
  savePersistedOverlays,
  writeMirrorFile,
} from './mirror.js'
export type { MirrorLocation } from './mirror.js'
export {
  applyPlannedOverlay,
  computeProtectCount,
  formatReplacementSections,
  parseEditedMirror,
  planOverlaySync,
  projectInputWithOverlays,
  renderEditableMirror,
} from './overlay-engine.js'
export type {
  EditableMirrorSnapshot,
  OverlayApplyOutcome,
  OverlayRule,
  ParsedSection,
  PlannedOverlaySync,
  RenderedTurn,
} from './overlay-engine.js'
export { buildCodexClmInstructions } from './prompt.js'
export { CLM_MCP_TOOLS, executeClmMcpTool, handleMcpMessage, startMcpStdioServer } from './mcp.js'
export type { McpServerOptions } from './mcp.js'
export { ClmProxyServer, deriveSessionId, extractWorkspaceFromInput } from './proxy.js'
export type { ClmStatusResponse, ProxySessionStats } from './proxy.js'
export {
  computeAnchorKeys,
  computeCutBalances,
  displayRoleOfItem,
  estimateItemTokens,
  estimateRequestTokens,
  estimateTextTokens,
  extractContentText,
  inferModelContextWindow,
  isReasoningItem,
  isToolCallItem,
  isToolOutputItem,
  renderItemBody,
  sha256Hex,
  stringifyOutput,
} from './responses-types.js'
export type {
  ResponseContentPart,
  ResponseInputItem,
  ResponsesRequestBody,
} from './responses-types.js'
export { isNoProxyHost, resolveEnvProxyUrl, sendUpstreamRequest } from './upstream.js'
export type { UpstreamRequestOptions } from './upstream.js'
