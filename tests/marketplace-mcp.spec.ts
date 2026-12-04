import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CLM_MCP_TOOLS,
  extractWorkspaceFromInput,
  handleMcpMessage,
} from '../src/index.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('Codex plugin marketplace bundle & MCP control plane', () => {
  it('contains valid .agents/plugins/marketplace.json and plugins/codex-clm manifests', () => {
    const marketplacePath = path.join(REPO_ROOT, '.agents/plugins/marketplace.json')
    const marketplace = JSON.parse(fs.readFileSync(marketplacePath, 'utf8')) as {
      name: string
      plugins: Array<{ name: string; source: { source: string; path: string } }>
    }
    expect(marketplace.name).toBe('codex-clm')
    expect(marketplace.plugins).toHaveLength(1)
    expect(marketplace.plugins[0]!.name).toBe('codex-clm')

    const pluginRoot = path.resolve(REPO_ROOT, marketplace.plugins[0]!.source.path)
    const pluginManifest = JSON.parse(
      fs.readFileSync(path.join(pluginRoot, '.codex-plugin/plugin.json'), 'utf8'),
    ) as {
      name: string
      skills: string
      mcpServers: string
      interface: { composerIcon: string; logo: string }
    }
    expect(pluginManifest.name).toBe('codex-clm')
    expect(fs.existsSync(path.resolve(pluginRoot, pluginManifest.skills, 'clm-context/SKILL.md'))).toBe(true)
    expect(fs.existsSync(path.resolve(pluginRoot, pluginManifest.mcpServers))).toBe(true)
    expect(fs.existsSync(path.resolve(pluginRoot, pluginManifest.interface.composerIcon))).toBe(true)
    expect(fs.existsSync(path.resolve(pluginRoot, pluginManifest.interface.logo))).toBe(true)

    const mcpConfig = JSON.parse(
      fs.readFileSync(path.resolve(pluginRoot, pluginManifest.mcpServers), 'utf8'),
    ) as { mcpServers: { 'codex-clm': { command: string; args: string[] } } }
    expect(mcpConfig.mcpServers['codex-clm'].command).toBe('node')
    expect(fs.existsSync(path.resolve(pluginRoot, mcpConfig.mcpServers['codex-clm'].args[0]!))).toBe(true)
  })

  it('auto-detects workspace directory from Codex <environment_context><cwd>', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-clm-cwd-test-'))
    try {
      const detected = extractWorkspaceFromInput([
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: `<environment_context>\n  <cwd>${tmpDir}</cwd>\n</environment_context>` }],
        },
      ])
      expect(detected).toBe(tmpDir)

      const missing = extractWorkspaceFromInput([
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '<environment_context><cwd>/nonexistent/codex-clm-dir</cwd></environment_context>' }],
        },
      ])
      expect(missing).toBeUndefined()
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('handles MCP initialize, tools/list, and clm_setup_guide calls cleanly', async () => {
    const init = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    })
    expect(init?.id).toBe(1)
    expect((init?.result as { protocolVersion: string }).protocolVersion).toBe('2025-03-26')

    const listed = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const tools = (listed?.result as { tools: typeof CLM_MCP_TOOLS }).tools
    expect(tools.map(t => t.name)).toEqual(['clm_status', 'clm_steer', 'clm_reset', 'clm_setup_guide'])

    const guide = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'clm_setup_guide', arguments: { mode: 'chatgpt', port: 8787 } },
    })
    const text = (guide?.result as { content: Array<{ text: string }> }).content[0]!.text
    expect(text).toContain('requires_openai_auth = true')
    expect(text).toContain('http://127.0.0.1:8787/backend-api/codex')

    // Notification (no id) returns null.
    const notif = await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(notif).toBeNull()
  })
})
