/**
 * OpenAI Responses API item types, deterministic anchoring, token estimation,
 * and tool-call / tool-output balance checks for Codex traffic.
 */

import { createHash } from 'node:crypto'

export interface ResponseContentPart {
  readonly type: string
  readonly text?: string
  readonly image_url?: string
  readonly [key: string]: unknown
}

export interface ResponseInputItem {
  readonly type?: string
  readonly id?: string
  readonly role?: string
  readonly call_id?: string
  readonly name?: string
  readonly arguments?: unknown
  readonly input?: unknown
  readonly action?: unknown
  readonly output?: unknown
  readonly content?: string | readonly ResponseContentPart[]
  readonly summary?: readonly { readonly type?: string; readonly text?: string }[]
  readonly encrypted_content?: string
  readonly [key: string]: unknown
}

export interface ResponsesRequestBody {
  model?: string
  instructions?: string
  input?: string | ResponseInputItem[]
  previous_response_id?: string
  prompt_cache_key?: string
  [key: string]: unknown
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Fast heuristic token estimator (~3.5 chars/token for mixed code + CJK + prose). */
export function estimateTextTokens(text: string): number {
  if (!text) return 0
  let cjkCount = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0x4e00 && code <= 0x9fff) cjkCount += 1
  }
  const nonCjk = text.length - cjkCount
  return Math.max(1, Math.ceil(nonCjk / 3.8 + cjkCount * 0.85))
}

export function extractContentText(content: string | readonly ResponseContentPart[] | undefined): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    if (typeof part === 'string') {
      parts.push(part)
    } else if (part && typeof part === 'object') {
      if (typeof part.text === 'string' && part.text.length > 0) {
        parts.push(part.text)
      } else if (part.type === 'input_image' || part.type === 'image_url') {
        parts.push('[image attachment]')
      } else if (part.type === 'input_file') {
        parts.push('[file attachment]')
      }
    }
  }
  return parts.join('\n')
}

export function stringifyOutput(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return extractContentText(value as readonly ResponseContentPart[])
  if (value === undefined || value === null) return ''
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function isToolCallItem(item: ResponseInputItem): boolean {
  return item.type === 'function_call'
    || item.type === 'custom_tool_call'
    || item.type === 'local_shell_call'
}

export function isToolOutputItem(item: ResponseInputItem): boolean {
  return item.type === 'function_call_output'
    || item.type === 'custom_tool_call_output'
    || item.type === 'local_shell_call_output'
}

export function isReasoningItem(item: ResponseInputItem): boolean {
  return item.type === 'reasoning'
}

/** Display role shown in `[[CTX_TURN N role=<role>]]`. */
export function displayRoleOfItem(item: ResponseInputItem): string {
  if (isToolCallItem(item)) return 'assistant'
  if (isToolOutputItem(item)) return 'tool'
  if (isReasoningItem(item)) return 'reasoning'
  if (typeof item.role === 'string' && item.role.length > 0) return item.role.toLowerCase()
  return item.type ?? 'user'
}

/** Serialize any Responses API item to editable plain text. */
export function renderItemBody(item: ResponseInputItem): string {
  if (item.type === 'function_call') {
    const args = typeof item.arguments === 'string'
      ? item.arguments
      : JSON.stringify(item.arguments ?? {})
    return `[tool-call: ${item.name ?? 'function'}] ${args}`.trim()
  }
  if (item.type === 'custom_tool_call') {
    const inp = typeof item.input === 'string' ? item.input : JSON.stringify(item.input ?? {})
    return `[tool-call: ${item.name ?? 'custom'}] ${inp}`.trim()
  }
  if (item.type === 'local_shell_call') {
    const act = typeof item.action === 'string' ? item.action : JSON.stringify(item.action ?? {})
    return `[local-shell] ${act}`.trim()
  }
  if (isToolOutputItem(item)) {
    return stringifyOutput(item.output).trim()
  }
  if (isReasoningItem(item)) {
    const summaryText = Array.isArray(item.summary)
      ? item.summary.map(s => s?.text ?? '').filter(Boolean).join('\n')
      : ''
    return summaryText.length > 0 ? summaryText : '[reasoning block]'
  }
  return extractContentText(item.content).trim()
}

/** Estimate tokens contributed by a single Responses API item. */
export function estimateItemTokens(item: ResponseInputItem): number {
  let base = estimateTextTokens(renderItemBody(item)) + 6
  if (typeof item.encrypted_content === 'string' && item.encrypted_content.length > 0) {
    base += Math.min(2000, Math.ceil(item.encrypted_content.length / 8))
  }
  return base
}

/** Estimate tokens across an entire input item list + instructions. */
export function estimateRequestTokens(items: readonly ResponseInputItem[], instructions?: string): number {
  let total = instructions ? estimateTextTokens(instructions) + 12 : 0
  for (const item of items) {
    total += estimateItemTokens(item)
  }
  return total
}

/**
 * Compute deterministic, collision-resistant anchor keys for each item in a list.
 * Identical repeated items get `#<occurrence>` suffixes so overlay matching is unambiguous.
 */
export function computeAnchorKeys(items: readonly ResponseInputItem[]): string[] {
  const counts = new Map<string, number>()
  const keys: string[] = []

  for (const item of items) {
    let base: string
    if (typeof item.id === 'string' && item.id.startsWith('clm_overlay_')) {
      base = item.id
    } else if (typeof item.call_id === 'string' && item.call_id.length > 0) {
      base = `${item.type ?? 'item'}:${item.call_id}`
    } else if (typeof item.id === 'string' && item.id.length > 0) {
      base = `${item.type ?? 'item'}:id:${item.id}`
    } else {
      const role = displayRoleOfItem(item)
      const body = renderItemBody(item)
      const digest = sha256Hex(`${item.type ?? 'message'}|${role}|${body}`).slice(0, 16)
      base = `${item.type ?? 'message'}:${role}:${digest}`
    }

    const seen = counts.get(base) ?? 0
    counts.set(base, seen + 1)
    keys.push(seen === 0 ? base : `${base}#${seen}`)
  }

  return keys
}

/**
 * Compute cut-balance array of length `items.length + 1`.
 * `cuts[i]` is true iff no open `call_id` spans across the boundary before `items[i]`,
 * and `items[i]` is not a `reasoning` item orphaned from its immediately following assistant/tool call.
 */
export function computeCutBalances(items: readonly ResponseInputItem[]): boolean[] {
  const cuts: boolean[] = new Array(items.length + 1).fill(false)
  const openCalls = new Set<string>()
  cuts[0] = true

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!
    if (isToolCallItem(item) && typeof item.call_id === 'string' && item.call_id.length > 0) {
      openCalls.add(item.call_id)
    } else if (isToolOutputItem(item) && typeof item.call_id === 'string' && item.call_id.length > 0) {
      openCalls.delete(item.call_id)
    }
    const nextItem = items[i + 1]
    // Do not cut directly after a standalone reasoning item whose continuation immediately follows.
    const danglingReasoning = isReasoningItem(item)
      && nextItem !== undefined
      && (isToolCallItem(nextItem) || displayRoleOfItem(nextItem) === 'assistant')

    cuts[i + 1] = openCalls.size === 0 && !danglingReasoning
  }

  return cuts
}

/** Known context window sizes for popular Codex / OpenAI models when budget is auto. */
export function inferModelContextWindow(model?: string): number {
  if (!model) return 272_000
  const m = model.toLowerCase()
  if (m.includes('gpt-6') || m.includes('gpt-5.4') || m.includes('gpt-5.5') || m.includes('gpt-5.6') || m.includes('astra')) {
    return 1_000_000
  }
  if (m.includes('gpt-5') || m.includes('codex')) {
    return 272_000
  }
  if (m.includes('o3') || m.includes('o4') || m.includes('gpt-4.1')) {
    return 200_000
  }
  return 128_000
}
