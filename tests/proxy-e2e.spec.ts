import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ClmProxyServer, resolveConfig } from '../src/index.js'
import type { ClmStatusResponse, ResponseInputItem, ResponsesRequestBody } from '../src/index.js'

interface CapturedUpstreamRequest {
  readonly method: string
  readonly path: string
  readonly headers: http.IncomingHttpHeaders
  readonly body: unknown
}

async function startMockUpstream() {
  const captured: CapturedUpstreamRequest[] = []
  let nextUsageTokens = 4200

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks).toString('utf8')
    const parsed = raw.length > 0 ? JSON.parse(raw) : undefined
    captured.push({
      method: req.method ?? 'GET',
      path: req.url ?? '/',
      headers: req.headers,
      body: parsed,
    })

    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'gpt-6.2-astra' }] }))
      return
    }

    // Stream SSE response matching OpenAI Responses API format.
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
    })
    res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'ok' })}\n\n`)
    res.write(
      `event: response.completed\ndata: ${JSON.stringify({
        type: 'response.completed',
        response: {
          id: `resp_${captured.length}`,
          status: 'completed',
          usage: { input_tokens: nextUsageTokens, output_tokens: 42 },
        },
      })}\n\n`,
    )
    res.end()
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    origin: `http://127.0.0.1:${port}`,
    captured,
    setUsageTokens: (n: number) => { nextUsageTokens = n },
    close: () => new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))),
  }
}

describe('ClmProxyServer end-to-end HTTP + SSE flow', () => {
  const cleanups: (() => Promise<void>)[] = []
  const tmpDirs: string[] = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0)) await fn()
    for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('mirrors context, applies persistent overlay across full Codex resends, strips previous_response_id, and streams SSE', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-clm-e2e-'))
    tmpDirs.push(tmp)

    const upstream = await startMockUpstream()
    cleanups.push(() => upstream.close())

    const proxy = new ClmProxyServer(resolveConfig({
      workspaceDir: tmp,
      chatgptUpstream: upstream.origin,
      apiUpstream: upstream.origin,
      contextBudgetTokens: 32000,
      cleanupOnExit: false,
    }))
    const { baseUrl } = await proxy.start()
    cleanups.push(() => proxy.stop())

    const baseHistory: ResponseInputItem[] = [
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Investigate memory leak' }] },
      { type: 'function_call', call_id: 'call_1', name: 'shell', arguments: '{"cmd":"cat heap.log"}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'LEAK in cache.ts:91\n' + 'frame '.repeat(400) },
    ]

    // Turn 1: Codex sends initial history over ChatGPT backend path.
    const r1 = await fetch(`${baseUrl}/backend-api/codex/responses`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer test-oauth-token',
        'chatgpt-account-id': 'acct_123',
        session_id: 'sess_alpha',
      },
      body: JSON.stringify({
        model: 'gpt-6.2-astra',
        instructions: 'You are Codex.',
        input: baseHistory,
      } satisfies ResponsesRequestBody),
    })
    expect(r1.status).toBe(200)
    const sse1 = await r1.text()
    expect(sse1).toContain('response.completed')

    // Verify auth headers passed through, `instructions` stayed untouched, and CLM protocol was injected into `input`.
    const cap1 = upstream.captured[0]!
    expect(cap1.headers['authorization']).toBe('Bearer test-oauth-token')
    expect(cap1.headers['chatgpt-account-id']).toBe('acct_123')
    const req1 = cap1.body as ResponsesRequestBody
    expect(req1.instructions).toBe('You are Codex.')
    const items1 = req1.input as ResponseInputItem[]
    expect(JSON.stringify(items1[0])).toContain('.codex-clm/LIVE_CTX_sess_alpha.txt')

    // Mirror file and .gitignore must exist on disk now.
    const mirrorPath = path.join(tmp, '.codex-clm', 'LIVE_CTX_sess_alpha.txt')
    expect(fs.existsSync(mirrorPath)).toBe(true)
    expect(fs.readFileSync(path.join(tmp, '.codex-clm', '.gitignore'), 'utf8')).toBe('*\n')

    // Simulate Codex running a shell script that compacts turn 2 (the huge heap.log output).
    const beforeMirror = fs.readFileSync(mirrorPath, 'utf8')
    const editedMirror = beforeMirror.replace(
      /(\[\[CTX_TURN 2 role=tool\]\]\n)[\s\S]*$/,
      '$1[trimmed heap.log: leak pinpointed at cache.ts:91]\n',
    )
    fs.writeFileSync(mirrorPath, editedMirror, 'utf8')

    // Turn 2: Codex resends FULL uncompacted baseHistory + previous_response_id + new tool turn!
    const turn2Raw: ResponseInputItem[] = [
      ...baseHistory,
      { type: 'function_call', call_id: 'call_2', name: 'shell', arguments: '{"cmd":"python3 compact.py"}' },
      { type: 'function_call_output', call_id: 'call_2', output: '' },
    ]
    upstream.setUsageTokens(1150)
    const r2 = await fetch(`${baseUrl}/backend-api/codex/responses`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        session_id: 'sess_alpha',
      },
      body: JSON.stringify({
        model: 'gpt-6.2-astra',
        instructions: 'You are Codex.',
        previous_response_id: 'resp_1',
        input: turn2Raw,
      } satisfies ResponsesRequestBody),
    })
    expect(r2.status).toBe(200)
    await r2.text()

    const req2 = upstream.captured[1]!.body as ResponsesRequestBody
    expect(req2.instructions).toBe('You are Codex.')
    expect(req2.previous_response_id).toBeUndefined() // stripped once overlay rewrote history!
    const items2 = req2.input as ResponseInputItem[]
    expect(items2.find(it => it.call_id === 'call_1' && it.type === 'function_call_output')?.output)
      .toBe('[trimmed heap.log: leak pinpointed at cache.ts:91]')
    // Final synthetic notice confirms the edit was synced.
    const lastNotice2 = JSON.stringify(items2.at(-1))
    expect(lastNotice2).toContain('Edit synced')

    // Turn 3: Codex AGAIN resends FULL uncompacted baseHistory + turn2 + turn3!
    // Overlay must replay automatically so call_1 stays compacted and never bounces back.
    const turn3Raw: ResponseInputItem[] = [
      ...turn2Raw,
      { type: 'function_call', call_id: 'call_3', name: 'shell', arguments: '{"cmd":"pnpm test"}' },
      { type: 'function_call_output', call_id: 'call_3', output: 'all tests passed' },
    ]
    const r3 = await fetch(`${baseUrl}/backend-api/codex/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', session_id: 'sess_alpha' },
      body: JSON.stringify({
        model: 'gpt-6.2-astra',
        instructions: 'You are Codex.',
        input: turn3Raw,
      } satisfies ResponsesRequestBody),
    })
    expect(r3.status).toBe(200)
    await r3.text()

    const req3 = upstream.captured[2]!.body as ResponsesRequestBody
    const items3 = req3.input as ResponseInputItem[]
    expect(items3.find(it => it.call_id === 'call_1' && it.type === 'function_call_output')?.output)
      .toBe('[trimmed heap.log: leak pinpointed at cache.ts:91]')
    expect(items3.some(it => it.call_id === 'call_3' && it.output === 'all tests passed')).toBe(true)

    // Control plane: verify live status & dynamic In-Context Steering update.
    const statusRes = await fetch(`${baseUrl}/__clm/status`)
    const status = (await statusRes.json()) as ClmStatusResponse
    expect(status.sessions).toHaveLength(1)
    expect(status.sessions[0]!.stats.editsApplied).toBe(1)
    expect(status.sessions[0]!.stats.lastProviderInputTokens).toBe(1150)

    const steerRes = await fetch(`${baseUrl}/__clm/steer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instruction: 'Compact after every finished subtask.' }),
    })
    expect(steerRes.status).toBe(200)

    // Turn 4: verify new steering instruction appears in tail notice while `instructions` stays untouched.
    await fetch(`${baseUrl}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', session_id: 'sess_alpha' },
      body: JSON.stringify({
        model: 'gpt-6.2-astra',
        instructions: 'You are Codex.',
        input: turn3Raw,
      } satisfies ResponsesRequestBody),
    }).then(r => r.text())
    const req4 = upstream.captured[3]!.body as ResponsesRequestBody
    expect(req4.instructions).toBe('You are Codex.')
    const items4 = req4.input as ResponseInputItem[]
    expect(JSON.stringify(items4.at(-1))).toContain('Compact after every finished subtask.')

    // Non-responses endpoint passes through untouched.
    const modelsRes = await fetch(`${baseUrl}/v1/models`)
    expect(modelsRes.status).toBe(200)
    const modelsJson = (await modelsRes.json()) as { data: { id: string }[] }
    expect(modelsJson.data[0]?.id).toBe('gpt-6.2-astra')
  })
})
