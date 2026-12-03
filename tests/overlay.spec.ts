import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SessionBudgetTracker,
  applyPlannedOverlay,
  computeAnchorKeys,
  computeCutBalances,
  evaluateEditGate,
  isNoProxyHost,
  parseEditedMirror,
  planOverlaySync,
  projectInputWithOverlays,
  readMirrorFile,
  renderEditableMirror,
  resolveConfig,
  resolveEnvProxyUrl,
  resolveMirrorLocation,
  writeMirrorFile,
} from '../src/index.js'
import type { OverlayRule, ResponseInputItem } from '../src/index.js'
import { buildCodexLaunchArgs, parseCliArgs } from '../src/cli.js'

function userMsg(text: string): ResponseInputItem {
  return { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }
}

function assistantMsg(text: string): ResponseInputItem {
  return { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }
}

function toolExchange(callId: string, name: string, args: string, output: string): ResponseInputItem[] {
  return [
    { type: 'function_call', call_id: callId, name, arguments: args },
    { type: 'function_call_output', call_id: callId, output },
  ]
}

describe('Responses API anchors and tool-pairing balance', () => {
  it('assigns unique deterministic anchor keys even for duplicate short messages', () => {
    const items = [userMsg('ok'), userMsg('ok'), ...toolExchange('call_1', 'shell', '{"cmd":"ls"}', 'a.ts')]
    const keys = computeAnchorKeys(items)
    expect(keys[0]).not.toBe(keys[1])
    expect(keys[1]).toBe(`${keys[0]}#1`)
    expect(keys[2]).toBe('function_call:call_1')
    expect(keys[3]).toBe('function_call_output:call_1')
  })

  it('prevents cutting between paired tool calls/outputs or detaching reasoning blocks', () => {
    const items: ResponseInputItem[] = [
      userMsg('Start task'),
      { type: 'reasoning', id: 'rs_1', encrypted_content: 'enc_xyz', summary: [{ type: 'summary_text', text: 'thinking' }] },
      { type: 'function_call', call_id: 'c1', name: 'shell', arguments: '{"cmd":"pwd"}' },
      { type: 'function_call_output', call_id: 'c1', output: '/repo' },
      assistantMsg('Done'),
    ]
    const cuts = computeCutBalances(items)
    // Before item 0 (start): balanced
    expect(cuts[0]).toBe(true)
    // Before item 1 (reasoning): balanced
    expect(cuts[1]).toBe(true)
    // Between reasoning (1) and function_call (2): NOT balanced (would orphan reasoning)
    expect(cuts[2]).toBe(false)
    // Between function_call (2) and function_call_output (3): NOT balanced
    expect(cuts[3]).toBe(false)
    // After function_call_output (3): balanced
    expect(cuts[4]).toBe(true)
    // End: balanced
    expect(cuts[5]).toBe(true)
  })
})

describe('Overlay projection engine', () => {
  it('supports 1-to-1 tool output rewrite without disturbing paired function_call', () => {
    const cfg = resolveConfig({ contextBudgetTokens: 32000 })
    const rawItems: ResponseInputItem[] = [
      userMsg('Fix failing test'),
      ...toolExchange('call_1', 'shell', '{"cmd":"cat big.log"}', 'ERROR root cause\n' + 'spam '.repeat(300)),
      ...toolExchange('call_2', 'shell', '{"cmd":"echo ok"}', 'ok'),
    ]

    const snap = renderEditableMirror(rawItems, true)
    expect(snap.protectCount).toBe(1) // initial user prompt protected
    expect(snap.turns).toHaveLength(4)

    const edited = snap.text.replace(
      /(\[\[CTX_TURN 2 role=tool\]\]\n)[\s\S]*?(?=\n\n\[\[CTX_TURN 3)/,
      '$1[trimmed: ERROR root cause on line 1]',
    )

    const plan = planOverlaySync(snap, edited, rawItems)
    expect(plan.kind).toBe('output-rewrite')

    const applied = applyPlannedOverlay({
      plan,
      projectedItems: rawItems,
      instructions: undefined,
      config: cfg,
      effectiveLimitTokens: 30000,
      fileName: 'LIVE_CTX.txt',
    })
    expect(applied.status).toBe('applied')
    expect(applied.rule?.kind).toBe('output-rewrite')

    // Replaying overlay onto Codex's resent rawItems + a new turn keeps call_1 output trimmed!
    const nextRaw = [...rawItems, ...toolExchange('call_3', 'shell', '{"cmd":"test"}', 'pass')]
    const replayed = projectInputWithOverlays(nextRaw, [applied.rule!])
    expect(replayed.length).toBe(nextRaw.length)
    expect(replayed[1]).toEqual(rawItems[1]) // function_call preserved verbatim
    expect(replayed[2]?.output).toBe('[trimmed: ERROR root cause on line 1]')
    expect(replayed.at(-1)?.output).toBe('pass')
  })

  it('supports nested multi-turn span overlays with prefix and suffix preservation', () => {
    const cfg = resolveConfig({ contextBudgetTokens: 32000 })
    const rawItems: ResponseInputItem[] = [
      userMsg('Refactor auth module'),
      ...toolExchange('c1', 'shell', '{"cmd":"git status"}', 'clean'),
      ...toolExchange('c2', 'shell', '{"cmd":"grep -rn auth src/"}', 'hit '.repeat(250)),
      ...toolExchange('c3', 'shell', '{"cmd":"grep -rn token src/"}', 'tok '.repeat(250)),
      ...toolExchange('c4', 'shell', '{"cmd":"pnpm test"}', 'all passed'),
    ]

    const snap1 = renderEditableMirror(rawItems, true)
    // Collapse turns 3..6 (c2 + c3) into a custom `role=notes` block; keep c1 (prefix) and c4 (suffix).
    const edited1 = snap1.text.replace(
      /\[\[CTX_TURN 3 role=assistant\]\][\s\S]*?(?=\n\n\[\[CTX_TURN 7 role=assistant\]\])/,
      '[[CTX_TURN 3 role=notes]]\nSUMMARY: auth.ts and token.ts inspected.',
    )

    const plan1 = planOverlaySync(snap1, edited1, rawItems)
    expect(plan1.kind).toBe('span-replace')
    if (plan1.kind === 'span-replace') {
      expect(plan1.preservedPrefixTurns).toBe(2) // c1 untouched
      expect(plan1.preservedSuffixTurns).toBe(2) // c4 untouched
      expect(plan1.anchorKeys).toHaveLength(4)
    }

    const res1 = applyPlannedOverlay({
      plan: plan1,
      projectedItems: rawItems,
      instructions: undefined,
      config: cfg,
      effectiveLimitTokens: 30000,
      fileName: 'LIVE_CTX.txt',
    })
    expect(res1.status).toBe('applied')
    const overlays: OverlayRule[] = [res1.rule!]

    // Turn 2: Codex resends ALL original rawItems plus c5.
    const rawTurn2 = [...rawItems, ...toolExchange('c5', 'shell', '{"cmd":"cat huge.json"}', 'data '.repeat(250))]
    const proj2 = projectInputWithOverlays(rawTurn2, overlays)
    // 1 initial + 2 (c1) + 1 (overlay1) + 2 (c4) + 2 (c5) = 8 items (instead of 11)
    expect(proj2).toHaveLength(8)

    // Now model compacts overlay1 + c4 + c5 together into one new notes block!
    const snap2 = renderEditableMirror(proj2, true)
    const edited2 = snap2.text.replace(
      /\[\[CTX_TURN 3 role=user\]\][\s\S]*$/,
      '[[CTX_TURN 3 role=notes]]\nFINAL LEDGER: auth/token checked, tests green, huge.json parsed.\n',
    )
    const plan2 = planOverlaySync(snap2, edited2, proj2)
    expect(plan2.kind).toBe('span-replace')
    const res2 = applyPlannedOverlay({
      plan: plan2,
      projectedItems: proj2,
      instructions: undefined,
      config: cfg,
      effectiveLimitTokens: 30000,
      fileName: 'LIVE_CTX.txt',
    })
    expect(res2.status).toBe('applied')
    overlays.push(res2.rule!)

    // Turn 3: Replaying both overlays onto full rawTurn2 collapses everything cleanly!
    const proj3 = projectInputWithOverlays(rawTurn2, overlays)
    expect(proj3).toHaveLength(4) // initial user + c1(2) + overlay2(1)
  })

  it('rejects growth under shrink gate and evaluates budget re-arming', () => {
    const rejected = evaluateEditGate({
      mode: 'shrink',
      effectiveLimitTokens: 30000,
      beforeTotalTokens: 5000,
      afterTotalTokens: 5500,
      beforeSpanTokens: 500,
      afterSpanTokens: 1000,
      fileName: 'LIVE_CTX.txt',
    })
    expect(rejected.accepted).toBe(false)
    expect(rejected.note).toContain('Edit reverted')

    const cfg = resolveConfig({ contextBudgetTokens: 10000, reserveTokens: 0, nudgeRatios: [0.5], urgentRatio: 0.9 })
    const tracker = new SessionBudgetTracker()
    expect(tracker.evaluate(6000, 10000, cfg, '.codex-clm/LIVE.txt').nudge).toContain('CLM NOTICE')
    expect(tracker.evaluate(6200, 10000, cfg, '.codex-clm/LIVE.txt').nudge).toBeNull()
    expect(tracker.evaluate(3000, 10000, cfg, '.codex-clm/LIVE.txt').nudge).toBeNull()
    expect(tracker.evaluate(5500, 10000, cfg, '.codex-clm/LIVE.txt').nudge).toContain('CLM NOTICE')
  })

  it('parses mirror edits tolerantly and constructs CLI launch args accurately', () => {
    const parsed = parseEditedMirror('lead\n\n[[CTX_TURN 1 role=notes]]\nstate\n\n[[CTX_TURN 2 role=assistant]]\n\n')
    expect(parsed).toEqual([
      { role: 'user', body: 'lead' },
      { role: 'notes', body: 'state' },
    ])

    const cliParsed = parseCliArgs(['--budget', '64000', '--gate', 'shrink', '--steer', 'Keep notes', '--', '-C', '/tmp/proj', 'exec', 'hi'])
    expect(cliParsed.subcommand).toBe('wrap')
    expect(cliParsed.clmOverrides.contextBudgetTokens).toBe(64000)
    expect(cliParsed.clmOverrides.editGate).toBe('shrink')
    expect(cliParsed.clmOverrides.steeringInstruction).toBe('Keep notes')
    expect(cliParsed.clmOverrides.workspaceDir).toBe('/tmp/proj')
    expect(cliParsed.codexArgs).toEqual(['-C', '/tmp/proj', 'exec', 'hi'])

    const chatgptArgs = buildCodexLaunchArgs({
      authMode: 'chatgpt',
      proxyBaseUrl: 'http://127.0.0.1:8787',
      disableAutoCompact: true,
      passthroughArgs: ['exec', 'hi'],
    })
    expect(chatgptArgs).toContain('model_provider="clm_proxy"')
    expect(chatgptArgs).toContain('model_providers.clm_proxy.base_url="http://127.0.0.1:8787/backend-api/codex"')
    expect(chatgptArgs).toContain('model_providers.clm_proxy.requires_openai_auth=true')
    expect(chatgptArgs).toContain('model_auto_compact_token_limit=99999999')

    const apiArgs = buildCodexLaunchArgs({
      authMode: 'api',
      proxyBaseUrl: 'http://127.0.0.1:8787',
      disableAutoCompact: false,
      passthroughArgs: [],
    })
    expect(apiArgs).toContain('model_provider="clm_proxy"')
    expect(apiArgs).toContain('model_providers.clm_proxy.base_url="http://127.0.0.1:8787/v1"')
    expect(apiArgs).toContain('model_providers.clm_proxy.wire_api="responses"')
  })

  it('resolves env proxy rules with NO_PROXY and rejects symlink mirror targets', () => {
    expect(isNoProxyHost('127.0.0.1', 'localhost,127.0.0.1,::1')).toBe(true)
    expect(isNoProxyHost('chatgpt.com', 'localhost,127.0.0.1,::1')).toBe(false)
    expect(isNoProxyHost('api.example.com', '.example.com')).toBe(true)

    const env = {
      HTTPS_PROXY: 'http://127.0.0.1:7892',
      NO_PROXY: 'localhost,127.0.0.1',
    }
    expect(resolveEnvProxyUrl(new URL('https://chatgpt.com/backend-api/codex/responses'), env)?.href)
      .toBe('http://127.0.0.1:7892/')
    expect(resolveEnvProxyUrl(new URL('http://127.0.0.1:8787/v1/responses'), env)).toBeNull()

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-clm-mirror-test-'))
    try {
      const loc = resolveMirrorLocation(tmpDir, '.codex-clm', 'symtest')
      writeMirrorFile(loc, 'safe content')
      expect(readMirrorFile(loc)?.text).toBe('safe content')

      // Replace mirror with a symlink and ensure readMirrorFile refuses to follow it.
      const secretFile = path.join(tmpDir, 'secret.txt')
      fs.writeFileSync(secretFile, 'top-secret', 'utf8')
      fs.unlinkSync(loc.absolutePath)
      fs.symlinkSync(secretFile, loc.absolutePath)
      expect(readMirrorFile(loc)).toBeNull()
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
