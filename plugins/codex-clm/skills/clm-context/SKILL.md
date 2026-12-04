---
name: clm-context
description: Use when inspecting, compacting, steering, or troubleshooting Context Language Model (CLM) live-context editing with the local `codex-clm` proxy and `.codex-clm/LIVE_CTX_<session>.txt` mirror files.
---

# Codex CLM — Context as a File Workflow

This skill pairs with the local `codex-clm` transparent proxy (which mirrors live conversation history to `.codex-clm/LIVE_CTX_<session>.txt` and replays non-destructive overlays on subsequent turns).

## 1. Checking Status & Setup

- Call `clm_status` (MCP tool) to inspect active sessions, exact `LIVE_CTX` file paths, current token usage, and cumulative tokens saved.
- If `clm_status` reports that no local proxy is reachable, call `clm_setup_guide` and show the user the exact launch command (`codex-clm --budget 128000` for CLI or `codex-clm proxy --port 8787 --budget 128000` + `~/.codex/config.toml` snippet for Codex Desktop).
- Never claim an edit to `LIVE_CTX` was synced to live context unless the local `codex-clm` proxy is active in this session.

## 2. Cache-Aware Live Context Editing

When the local proxy is active and a `.codex-clm/LIVE_CTX_<session>.txt` file exists in the workspace:

- **Prefer batched cleanups at subtask boundaries** rather than tiny frequent edits—this maximizes prompt prefix KV cache reuse.
- **Leave earlier stable turns untouched** whenever possible; focus pruning on verbose recent tool logs, superseded test traces, and dead-end explorations.
- **Edit programmatically with Python or targeted scripts** matched by `[[CTX_TURN <n> role=...]]` headers rather than printing and retyping the whole mirror file.
- **Keep durable facts**: retain exact file paths, line numbers, verified root causes, error messages, and active TODOs. You may create or update a compact `[[CTX_TURN <n> role=notes]]` block for working state.
- **Never delete all content** or corrupt headers; if an edit is rejected by the `fit` / `shrink` edit gate, the proxy automatically restores the previous snapshot and explains why.

## 3. Steering & Resetting Overlays

- Use `clm_steer` to apply or clear a natural-language In-Context Steering policy on the running proxy (takes effect on the next turn).
- Use `clm_reset` only when the user explicitly wants to discard recorded overlays and restore the full uncompacted conversation history.
