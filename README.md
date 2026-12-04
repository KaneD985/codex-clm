# codex-clm

Unofficial, community-maintained **Context Language Model (CLM)** transparent proxy & launcher for [OpenAI Codex CLI](https://github.com/openai/codex) and Codex Desktop.

[中文文档](./README.zh.md)

> **Attribution & Credits**
>
> This project is an independent, community-maintained TypeScript implementation inspired by the paper **[Context Language Models](https://arxiv.org/abs/2609.37725)** (Shao et al., 2026) and the official reference repository **[facebookresearch/context-language-models](https://github.com/facebookresearch/context-language-models)** by researchers at the University of Washington, Meta Superintelligence Labs, MIT, and Trillium Labs.
>
> All credit for the *Context as a File* paradigm, edit-gating concepts, and In-Context Steering belongs to the original authors. This repository contains no copied source code from `facebookresearch/context-language-models` and is not affiliated with or officially endorsed by Meta Platforms, Inc. or OpenAI. See [NOTICE](./NOTICE) for full details.

---

## How It Works

Because Codex CLI manages its conversation state internally in Rust and resends its full `input` array on each Responses API request, `codex-clm` runs a **zero-dependency local HTTP + SSE proxy** with a **non-destructive Overlay Projection Engine**:

1. **Context as a File**: Before every model turn, the proxy mirrors your editable conversation history to `.codex-clm/LIVE_CTX_<session>.txt` (`[[CTX_TURN N role=...]]`, with an automatic local `.gitignore` so your git repo stays clean).
2. **Direct Model Editing**: Codex edits that mirror file directly using ordinary shell scripts or file tools—removing verbose logs, summarizing completed sub-investigations, offloading data, or maintaining `role=notes` working ledgers.
3. **Persistent Overlay Replay**: Whenever Codex resends its full uncompacted history on subsequent turns, `codex-clm` automatically replays your recorded overlays onto the incoming `input` array—keeping prior compactions intact without touching Codex's own TUI transcript or local SQLite history!
4. **Prefix-Cache & Tool-Pairing Safe**:
   - Single tool-output edits (`function_call_output`, `custom_tool_call_output`, `local_shell_call_output`) perform an in-place 1-to-1 rewrite without touching the paired call.
   - Multi-turn edits preserve untouched leading prefixes and trailing suffixes, align boundaries to `call_id` balance, and never orphan `reasoning` blocks.
5. **Dual Auth Support & Proxy-Aware Transport**: Works out of the box with both **ChatGPT subscription logins** (`model_providers` + `requires_openai_auth = true`) and **OpenAI API Key / custom Responses API endpoints** (`model_providers`), honors `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY`, and handles compressed Responses requests (`zstd`/`gzip`/`br`).

---

## Quick Start

Requires **Node.js >= 22** and an installed `codex` CLI.

### 1. Install / Link Locally

```bash
git clone https://github.com/KaneD985/codex-clm.git
cd codex-clm
npm link   # exposes `codex-clm` globally (prebuilt lib/ included)
```

### 2. Mode A: One-Command CLI Wrapper (Recommended for Terminal)

Simply replace `codex` with `codex-clm`—it starts an ephemeral local proxy, passes `-c` overrides to Codex (without editing your `~/.codex/config.toml`), and cleans up automatically on exit:

```bash
# Default (auto-detects ChatGPT login vs OPENAI_API_KEY)
codex-clm

# Set a tighter 128K context target (recommended for 1M-window models)
codex-clm --budget 128000

# Enable In-Context Steering and pass arguments to Codex
codex-clm --budget 128000 --steer "Compact old tool logs after each subtask." -- -C /path/to/repo

# Non-interactive `codex exec`
codex-clm --budget 64000 -- exec "Investigate failing tests"
```

### 3. Mode B: Persistent Proxy Daemon (For Codex Desktop App or Custom Profiles)

```bash
# Terminal 1: start persistent dual-mode proxy on 127.0.0.1:8787
# (Automatically detects each Codex conversation's workspace from <environment_context><cwd>!)
codex-clm proxy --port 8787 --budget 128000

# Print the exact ~/.codex/config.toml snippet to paste:
codex-clm print-config --mode chatgpt --port 8787
# or for API key mode:
codex-clm print-config --mode api --port 8787
```

### 4. Install as a Private Codex Plugin Marketplace (Optional Companion Plugin)

This repository includes a standard Codex plugin marketplace catalog (`.agents/plugins/marketplace.json`) bundling the `clm-context` skill and zero-dependency MCP tools (`clm_status`, `clm_steer`, `clm_reset`, `clm_setup_guide`):

```bash
# Add your private GitHub repository (or local clone path) as a Codex marketplace
codex plugin marketplace add https://github.com/KaneD985/codex-clm

# Install the companion plugin
codex plugin add codex-clm@codex-clm
```

### 5. Inspect & Steer Live Sessions from Another Terminal

```bash
# View active mirror files, token usage, and total tokens saved
codex-clm status --port 8787

# Change In-Context Steering policy on the fly
codex-clm steer "Always back up LIVE_CTX before compacting and keep a running TODO note." --port 8787

# Clear steering policy
codex-clm steer --clear --port 8787
```

---

## CLI Options

| Flag | Default | Description |
| --- | --- | --- |
| `--mode <auto\|chatgpt\|api>` | `auto` | Upstream auth routing mode |
| `--budget <tokens>` | `0` (auto) | Target context budget (e.g. `64000`, `128000`) |
| `--gate <fit\|shrink>` | `fit` | `fit` (accept edits within budget) or `shrink` (strict reduction) |
| `--steer <instruction>` | `""` | Natural-language In-Context Steering policy |
| `--mirror-dir <path>` | `.codex-clm` | Directory for mirrored context files |
| `--workspace <dir>` | `cwd` / `-C` | Workspace root for mirror files |
| `--port <port>` | `0` / `8787` | Proxy bind port |
| `--chatgpt-upstream <url>` | `https://chatgpt.com` | Upstream origin for `/backend-api/...` |
| `--api-upstream <url>` | `https://api.openai.com` | Upstream origin for `/v1/...` |
| `--keep-auto-compact` | `false` | Keep Codex's default auto-compaction threshold |
| `--no-persist` | `false` | Disable persisting overlays to `.codex-clm/.overlay_*.json` |
| `--verbose` | `false` | Log sync events to stderr |

---

## Security, Privacy & Platform Terms

- **Local-only operation**: `codex-clm` binds to `127.0.0.1`, processes only your own local Codex traffic, and does not bypass authentication, quotas, or rate limits.
- **Upstream platform terms**: Users are responsible for complying with OpenAI's Terms of Use and policies when routing requests through a local proxy. If you require strict enterprise/API compliance, prefer `--mode api` (`/v1/responses`) with an OpenAI API key over routing ChatGPT consumer subscription traffic (`requires_openai_auth = true`).
- **Workspace trust boundary**: Because the live context mirror (`.codex-clm/LIVE_CTX_<session>.txt`) is a writable file inside the workspace, use `codex-clm` only in trusted workspaces or isolated sandboxes.

## Development

```bash
pnpm install
pnpm run typecheck
pnpm run build
pnpm run test
```

## Citation

```bibtex
@article{shao2026clm,
  title={Context Language Models},
  author={Shao, Rulin and Shen, Shannon Zejiang and Yin, Junjie Oscar and Li, Yuetai and Wang, Minheng and Ivison, Hamish and Poovendran, Radha and Lambert, Nathan and Xiao, Teng and Lewis, Mike and Yih, Wen-tau and Zettlemoyer, Luke and Koh, Pang Wei},
  journal={arXiv preprint arXiv:2609.37725},
  year={2026}
}
```

## License

MIT — see [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
