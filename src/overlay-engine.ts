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

import { randomUUID } from 'node:crypto'
import type { CodexClmConfig } from './config.js'
import { evaluateEditGate } from './edit-gate.js'
import type { EditGateResult } from './edit-gate.js'
import {
  computeAnchorKeys,
  computeCutBalances,
  displayRoleOfItem,
  estimateItemTokens,
  estimateRequestTokens,
  extractContentText,
  isToolOutputItem,
  renderItemBody,
  sha256Hex,
} from './responses-types.js'
import type { ResponseInputItem } from './responses-types.js'

const HEADER_RE = /^\[\[CTX_TURN\s+(\d+)\s+role=([A-Za-z0-9_-]+)\]\]\s*$/gm

export interface RenderedTurn {
  readonly turnNumber: number
  readonly itemIndex: number
  readonly anchorKey: string
  readonly itemType: string
  readonly role: string
  readonly body: string
}

export interface EditableMirrorSnapshot {
  readonly protectCount: number
  readonly editableEndExclusive: number
  readonly turns: readonly RenderedTurn[]
  readonly text: string
  readonly sha256: string
}

export interface ParsedSection {
  readonly role: string
  readonly body: string
}

export type OverlayRule =
  | {
    readonly id: string
    readonly kind: 'output-rewrite'
    readonly anchorKey: string
    readonly newOutput: string
    readonly tokensBefore: number
    readonly tokensAfter: number
    readonly createdAt: number
  }
  | {
    readonly id: string
    readonly kind: 'span-replace'
    readonly anchorKeys: readonly string[]
    readonly replacementItem: ResponseInputItem
    readonly preservedPrefixTurns: number
    readonly preservedSuffixTurns: number
    readonly tokensBefore: number
    readonly tokensAfter: number
    readonly createdAt: number
  }

export type PlannedOverlaySync =
  | { readonly kind: 'noop' }
  | {
    readonly kind: 'output-rewrite'
    readonly anchorKey: string
    readonly itemIndex: number
    readonly newOutput: string
  }
  | {
    readonly kind: 'span-replace'
    readonly startIdx: number
    readonly endIdx: number
    readonly anchorKeys: readonly string[]
    readonly replacementText: string
    readonly preservedPrefixTurns: number
    readonly preservedSuffixTurns: number
  }

export interface OverlayApplyOutcome {
  readonly status: 'unchanged' | 'applied' | 'rejected'
  readonly note?: string
  readonly rule?: OverlayRule
  readonly gate?: EditGateResult
  readonly projectedItems: ResponseInputItem[]
}

/** Apply all recorded overlay rules in order onto Codex's incoming `rawItems`. */
export function projectInputWithOverlays(
  rawItems: readonly ResponseInputItem[],
  overlays: readonly OverlayRule[],
): ResponseInputItem[] {
  let current: ResponseInputItem[] = [...rawItems]

  for (const rule of overlays) {
    const keys = computeAnchorKeys(current)

    if (rule.kind === 'output-rewrite') {
      const idx = keys.indexOf(rule.anchorKey)
      if (idx === -1) continue
      const target = current[idx]!
      if (!isToolOutputItem(target)) continue
      current[idx] = {
        ...target,
        output: rule.newOutput,
      }
      continue
    }

    // `span-replace`: locate the contiguous anchorKey subsequence.
    const seqLen = rule.anchorKeys.length
    if (seqLen === 0 || seqLen > keys.length) continue
    let matchStart = -1
    for (let i = 0; i <= keys.length - seqLen; i += 1) {
      let matched = true
      for (let j = 0; j < seqLen; j += 1) {
        if (keys[i + j] !== rule.anchorKeys[j]) {
          matched = false
          break
        }
      }
      if (matched) {
        matchStart = i
        break
      }
    }
    if (matchStart === -1) continue
    current.splice(matchStart, seqLen, rule.replacementItem)
  }

  return current
}

/** Check whether a user item looks like Codex's automatic environment/context wrapper rather than the human task. */
function isSyntheticEnvMessage(item: ResponseInputItem): boolean {
  if (displayRoleOfItem(item) !== 'user') return false
  const text = extractContentText(item.content).trim()
  return text.startsWith('<environment_context>')
    || text.startsWith('# AGENTS.md instructions')
    || text.startsWith('<permissions instructions>')
    || text.startsWith('<collaboration_mode>')
}

/**
 * Determine how many leading projected items remain pinned outside the editable file:
 * - Leading `system` / `developer` messages are always protected.
 * - When `protectInitialUser` is true, also pin through the first real user prompt.
 */
export function computeProtectCount(
  items: readonly ResponseInputItem[],
  protectInitialUser: boolean,
): number {
  let protect = 0
  while (protect < items.length) {
    const role = displayRoleOfItem(items[protect]!)
    if (role === 'system' || role === 'developer') {
      protect += 1
    } else {
      break
    }
  }

  if (protectInitialUser) {
    for (let i = protect; i < items.length; i += 1) {
      const item = items[i]!
      if (displayRoleOfItem(item) === 'user' && !isSyntheticEnvMessage(item)) {
        protect = i + 1
        break
      }
    }
  }

  return protect
}

/**
 * Render the editable, tool-pairing-balanced portion of `projectedItems` into
 * the CLM `[[CTX_TURN N role=...]]` mirror string.
 */
export function renderEditableMirror(
  projectedItems: readonly ResponseInputItem[],
  protectInitialUser: boolean,
): EditableMirrorSnapshot {
  const protectCount = computeProtectCount(projectedItems, protectInitialUser)
  const cuts = computeCutBalances(projectedItems)
  const keys = computeAnchorKeys(projectedItems)

  let editableEndExclusive = projectedItems.length
  while (editableEndExclusive > protectCount && !cuts[editableEndExclusive]) {
    editableEndExclusive -= 1
  }

  const turns: RenderedTurn[] = []
  const blocks: string[] = []

  for (let i = protectCount; i < editableEndExclusive; i += 1) {
    const item = projectedItems[i]!
    const body = renderItemBody(item)
    const turnNumber = turns.length + 1
    const role = displayRoleOfItem(item)
    turns.push({
      turnNumber,
      itemIndex: i,
      anchorKey: keys[i]!,
      itemType: item.type ?? 'message',
      role,
      body,
    })
    blocks.push(`[[CTX_TURN ${turnNumber} role=${role}]]\n${body}`)
  }

  const text = blocks.length > 0 ? `${blocks.join('\n\n')}\n` : ''
  return {
    protectCount,
    editableEndExclusive,
    turns,
    text,
    sha256: sha256Hex(text),
  }
}

/** Tolerantly parse an arbitrarily-edited mirror file back into ordered sections. */
export function parseEditedMirror(editedText: string): ParsedSection[] {
  const normalized = editedText.replace(/\r\n/g, '\n')
  const matches = [...normalized.matchAll(HEADER_RE)]
  const sections: ParsedSection[] = []

  if (matches.length === 0) {
    const body = normalized.trim()
    if (body.length > 0) sections.push({ role: 'user', body })
    return sections
  }

  const firstIdx = matches[0]!.index ?? 0
  const lead = normalized.slice(0, firstIdx).trim()
  if (lead.length > 0) sections.push({ role: 'user', body: lead })

  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i]!
    const role = (match[2] ?? 'user').toLowerCase()
    const bodyStart = (match.index ?? 0) + match[0].length
    const bodyEnd = i + 1 < matches.length ? (matches[i + 1]!.index ?? normalized.length) : normalized.length
    const body = normalized.slice(bodyStart, bodyEnd).trim()
    if (body.length > 0) sections.push({ role, body })
  }

  return sections
}

function sameTurn(turn: RenderedTurn, section: ParsedSection): boolean {
  return turn.role.toLowerCase() === section.role.toLowerCase()
    && turn.body.trim() === section.body.trim()
}

export function formatReplacementSections(sections: readonly ParsedSection[]): string {
  if (sections.length === 0) {
    return '[CLM: context region cleared by agent]'
  }
  if (sections.length === 1 && (sections[0]!.role === 'user' || sections[0]!.role === 'notes')) {
    const only = sections[0]!
    return only.role === 'notes' ? `[role=notes]\n${only.body}` : only.body
  }
  return sections.map(s => `[${s.role}]\n${s.body}`).join('\n\n')
}

/**
 * Plan the minimal prefix- and suffix-preserving overlay rule matching an edit
 * to the mirror file, aligned to Responses API tool-call / tool-output balance.
 */
export function planOverlaySync(
  snapshot: EditableMirrorSnapshot,
  editedText: string,
  projectedItems: readonly ResponseInputItem[],
): PlannedOverlaySync {
  if (snapshot.turns.length === 0) return { kind: 'noop' }

  const normalized = editedText.replace(/\r\n/g, '\n')
  if (sha256Hex(normalized) === snapshot.sha256) return { kind: 'noop' }

  const editedSections = parseEditedMirror(normalized)
  const originalTurns = snapshot.turns

  if (
    editedSections.length === originalTurns.length
    && originalTurns.every((t, idx) => sameTurn(t, editedSections[idx]!))
  ) {
    return { kind: 'noop' }
  }

  const liveKeys = computeAnchorKeys(projectedItems)
  const keyToIndex = new Map<string, number>()
  liveKeys.forEach((k, idx) => keyToIndex.set(k, idx))

  // Ensure every turn from the snapshot is still present in projectedItems.
  for (const turn of originalTurns) {
    if (!keyToIndex.has(turn.anchorKey)) return { kind: 'noop' }
  }

  // Fast path: 1-to-1 edit of a single tool output item (preserves paired tool call!).
  if (editedSections.length === originalTurns.length) {
    const diffs: number[] = []
    for (let i = 0; i < originalTurns.length; i += 1) {
      if (!sameTurn(originalTurns[i]!, editedSections[i]!)) diffs.push(i)
    }
    if (diffs.length === 1) {
      const idx = diffs[0]!
      const turn = originalTurns[idx]!
      const edited = editedSections[idx]!
      const liveIdx = keyToIndex.get(turn.anchorKey)!
      if (isToolOutputItem(projectedItems[liveIdx]!) && edited.role === 'tool') {
        return {
          kind: 'output-rewrite',
          anchorKey: turn.anchorKey,
          itemIndex: liveIdx,
          newOutput: edited.body,
        }
      }
    }
  }

  // General path: longest unchanged prefix & suffix.
  let prefixKeep = 0
  while (
    prefixKeep < originalTurns.length
    && prefixKeep < editedSections.length
    && sameTurn(originalTurns[prefixKeep]!, editedSections[prefixKeep]!)
  ) {
    prefixKeep += 1
  }

  let suffixKeep = 0
  while (
    suffixKeep < originalTurns.length - prefixKeep
    && suffixKeep < editedSections.length - prefixKeep
    && sameTurn(
      originalTurns[originalTurns.length - 1 - suffixKeep]!,
      editedSections[editedSections.length - 1 - suffixKeep]!,
    )
  ) {
    suffixKeep += 1
  }

  let dirtyStart = prefixKeep
  let dirtyEnd = originalTurns.length - 1 - suffixKeep

  if (dirtyStart > dirtyEnd) {
    if (dirtyStart > 0) {
      dirtyStart -= 1
      prefixKeep -= 1
    } else {
      dirtyEnd = 0
      suffixKeep = Math.max(0, suffixKeep - 1)
    }
  }

  // Align boundaries to balanced cuts in `projectedItems`.
  const cuts = computeCutBalances(projectedItems)
  let liveStartIdx = keyToIndex.get(originalTurns[dirtyStart]!.anchorKey)!
  let liveEndIdx = keyToIndex.get(originalTurns[dirtyEnd]!.anchorKey)!

  while (dirtyStart > 0 && !cuts[liveStartIdx]) {
    dirtyStart -= 1
    liveStartIdx = keyToIndex.get(originalTurns[dirtyStart]!.anchorKey)!
  }
  while (dirtyEnd < originalTurns.length - 1 && !cuts[liveEndIdx + 1]) {
    dirtyEnd += 1
    liveEndIdx = keyToIndex.get(originalTurns[dirtyEnd]!.anchorKey)!
  }

  if (!cuts[liveStartIdx] || !cuts[liveEndIdx + 1] || liveStartIdx > liveEndIdx) {
    return { kind: 'noop' }
  }

  const anchorKeys = liveKeys.slice(liveStartIdx, liveEndIdx + 1)
  const effectiveSuffixKeep = originalTurns.length - 1 - dirtyEnd
  const editedSliceStart = dirtyStart
  const editedSliceEnd = Math.max(editedSliceStart, editedSections.length - effectiveSuffixKeep)
  const replacementSections = editedSections.slice(editedSliceStart, editedSliceEnd)

  return {
    kind: 'span-replace',
    startIdx: liveStartIdx,
    endIdx: liveEndIdx,
    anchorKeys,
    replacementText: formatReplacementSections(replacementSections),
    preservedPrefixTurns: dirtyStart,
    preservedSuffixTurns: effectiveSuffixKeep,
  }
}

/**
 * Evaluate a planned sync against the edit gate and, if accepted, construct
 * the new overlay rule and return the updated projected items.
 */
export function applyPlannedOverlay(params: {
  readonly plan: PlannedOverlaySync
  readonly projectedItems: readonly ResponseInputItem[]
  readonly instructions: string | undefined
  readonly config: CodexClmConfig
  readonly effectiveLimitTokens: number
  readonly fileName: string
}): OverlayApplyOutcome {
  const { plan, projectedItems, instructions, config, effectiveLimitTokens, fileName } = params
  if (plan.kind === 'noop') {
    return { status: 'unchanged', projectedItems: [...projectedItems] }
  }

  const beforeTotalTokens = estimateRequestTokens(projectedItems, instructions)

  if (plan.kind === 'output-rewrite') {
    const originalItem = projectedItems[plan.itemIndex]!
    const beforeSpanTokens = estimateItemTokens(originalItem)
    const updatedItem: ResponseInputItem = { ...originalItem, output: plan.newOutput }
    const afterSpanTokens = estimateItemTokens(updatedItem)
    const afterTotalTokens = Math.max(0, beforeTotalTokens - beforeSpanTokens + afterSpanTokens)

    const gate = evaluateEditGate({
      mode: config.editGate,
      effectiveLimitTokens,
      beforeTotalTokens,
      afterTotalTokens,
      beforeSpanTokens,
      afterSpanTokens,
      fileName,
    })

    if (!gate.accepted) {
      return { status: 'rejected', note: gate.note, gate, projectedItems: [...projectedItems] }
    }

    const rule: OverlayRule = {
      id: `clm_overlay_${randomUUID().slice(0, 12)}`,
      kind: 'output-rewrite',
      anchorKey: plan.anchorKey,
      newOutput: plan.newOutput,
      tokensBefore: beforeSpanTokens,
      tokensAfter: afterSpanTokens,
      createdAt: Date.now(),
    }
    const nextItems = [...projectedItems]
    nextItems[plan.itemIndex] = updatedItem
    return { status: 'applied', note: gate.note, rule, gate, projectedItems: nextItems }
  }

  // `span-replace`
  let beforeSpanTokens = 0
  for (let i = plan.startIdx; i <= plan.endIdx; i += 1) {
    beforeSpanTokens += estimateItemTokens(projectedItems[i]!)
  }

  const overlayId = `clm_overlay_${randomUUID().slice(0, 12)}`
  const replacementItem: ResponseInputItem = {
    type: 'message',
    id: overlayId,
    role: 'user',
    content: [{ type: 'input_text', text: plan.replacementText }],
  }
  const afterSpanTokens = estimateItemTokens(replacementItem)
  const afterTotalTokens = Math.max(0, beforeTotalTokens - beforeSpanTokens + afterSpanTokens)

  const gate = evaluateEditGate({
    mode: config.editGate,
    effectiveLimitTokens,
    beforeTotalTokens,
    afterTotalTokens,
    beforeSpanTokens,
    afterSpanTokens,
    fileName,
  })

  if (!gate.accepted) {
    return { status: 'rejected', note: gate.note, gate, projectedItems: [...projectedItems] }
  }

  const rule: OverlayRule = {
    id: overlayId,
    kind: 'span-replace',
    anchorKeys: plan.anchorKeys,
    replacementItem,
    preservedPrefixTurns: plan.preservedPrefixTurns,
    preservedSuffixTurns: plan.preservedSuffixTurns,
    tokensBefore: beforeSpanTokens,
    tokensAfter: afterSpanTokens,
    createdAt: Date.now(),
  }
  const nextItems = [...projectedItems]
  nextItems.splice(plan.startIdx, plan.endIdx - plan.startIdx + 1, replacementItem)
  return { status: 'applied', note: gate.note, rule, gate, projectedItems: nextItems }
}
