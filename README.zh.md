# codex-clm

非官方社区维护的 **Context Language Model (CLM)** 本地透明代理与一键启动工具，适配 [OpenAI Codex CLI](https://github.com/openai/codex) 与 Codex Desktop。

[English](./README.md)

> **来源致谢与声明（Attribution & Credits）**
>
> 本项目是面向 OpenAI Codex 的独立社区 TypeScript 实现，核心思想与机制源自论文 **[Context Language Models](https://arxiv.org/abs/2609.37725)**（Shao et al., 2026）以及华盛顿大学、Meta Superintelligence Labs、MIT、Trillium Labs 开源的官方参考仓库 **[facebookresearch/context-language-models](https://github.com/facebookresearch/context-language-models)**。
>
> *Context as a File* 范式、编辑门控与 In-Context Steering 的原创贡献均归属于原论文作者与上游项目团队。本仓库未直接复制上游代码，为独立社区项目，与 Meta Platforms, Inc. 及 OpenAI 无官方隶属或背书关系。详见 [NOTICE](./NOTICE)。

---

## 工作原理

由于 Codex CLI 在 Rust 内部维护全量对话历史，且每轮通过 Responses API 重发完整 `input` 数组，`codex-clm` 采用**零外部运行依赖的本地 HTTP + SSE 透明代理**和**非破坏性 Overlay 投影重放引擎**：

1. **实时上下文镜像（Context as a File）**：每轮模型请求前，代理将可编辑对话历史镜像到 `.codex-clm/LIVE_CTX_<session>.txt`（按 `[[CTX_TURN N role=...]]` 分段，自动写入目录级 `.gitignore` 不污染你的 git 仓库）。
2. **模型自主编辑**：Codex 可直接用常规 shell/Python 脚本或文件编辑工具删减冗长输出、总结已完成子任务、卸载大日志或维护 `role=notes` 状态笔记。
3. **Overlay 持久重放（彻底防反弹）**：下一轮 Codex 照常把内存里未删减的完整旧历史发过来时，代理自动按锚点重放此前的所有 CLM 编辑规则——模型持续看到精简后的上下文，而你的 Codex 终端聊天记录和本地历史数据库 100% 原封不动！
4. **前缀缓存与工具配对安全**：
   - 单个工具输出（`function_call_output`、`custom_tool_call_output`、`local_shell_call_output`）改写走 1-to-1 原地替换，不触碰配对的 tool call；
   - 跨轮次改写保留最长未改前缀与后缀（最大化命中 Prompt Caching），自动对齐 `call_id` 配对边界，不留孤立 `reasoning` 块。
5. **双认证模式 & 系统代理全兼容**：同时支持 **ChatGPT 订阅账号登录**（`model_providers` + `requires_openai_auth = true`）与 **OpenAI API Key / 自定义网关**，原生支持 `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY` 与请求体压缩（`zstd`/`gzip`/`br`）。

---

## 快速上手

要求 **Node.js >= 22** 以及已安装的 `codex` CLI。

### 1. 安装并链接为全局命令

```bash
git clone https://github.com/KaneD985/codex-clm.git
cd codex-clm
npm link   # 全局注册 `codex-clm` 命令（仓库自带预编译 lib/）
```

### 2. 模式 A：终端一键包装启动（推荐，不改动 `~/.codex/config.toml`）

平时怎么用 `codex`，现在直接换成 `codex-clm` 即可（自动起随机端口代理、自动注入 `-c` 覆盖参数、退出自动清理）：

```bash
# 默认启动（自动识别 ChatGPT 订阅登录或 OPENAI_API_KEY）
codex-clm

# 设定 128K 目标预算（强烈推荐用于 1M 窗口模型，让模型更积极保持清爽）
codex-clm --budget 128000

# 开启 In-Context Steering，并透传参数给 codex
codex-clm --budget 128000 --steer "每完成一个子任务后把冗长工具输出压成 role=notes 摘要" -- -C /path/to/repo

# 配合非交互式 codex exec
codex-clm --budget 64000 -- exec "排查单测失败原因"
```

### 3. 模式 B：常驻代理模式（适合 Codex Desktop App 或自定义 profile）

```bash
# 终端 1：在 127.0.0.1:8787 启动双模常驻代理
# （不传 --workspace 时，代理会自动从每个对话的 <environment_context><cwd> 识别对应项目目录，一个代理支持桌面端多项目！）
codex-clm proxy --port 8787 --budget 128000

# 打印可直接粘贴进 ~/.codex/config.toml 的配置段：
codex-clm print-config --mode chatgpt --port 8787
# 或 API Key 模式：
codex-clm print-config --mode api --port 8787
```

### 4. 通过私有 Git 插件市场安装 Codex Companion 插件（Skill + MCP）

本仓库内置标准 Codex 插件市场索引（`.agents/plugins/marketplace.json`），内含 `clm-context` 技能与零依赖 MCP 工具（`clm_status`、`clm_steer`、`clm_reset`、`clm_setup_guide`）：

```bash
# 添加你的私有 GitHub 仓库（或本地路径）作为 Codex 自定义插件市场
codex plugin marketplace add https://github.com/KaneD985/codex-clm

# 安装插件
codex plugin add codex-clm@codex-clm
```

### 5. 在另一个终端随时查看状态 & 热更新 Steering 策略

```bash
# 查看活跃会话、镜像文件路径、真实 token 用量与累计节省
codex-clm status --port 8787

# 实时修改自然语言上下文管理策略（下一轮立刻生效）
codex-clm steer "每次压缩前先备份镜像文件，并保留关键文件路径与 TODO" --port 8787

# 清除自定义策略
codex-clm steer --clear --port 8787
```

---

## 安全边界与平台条款说明

- **纯本地运行**：`codex-clm` 仅监听本机 `127.0.0.1`，仅处理用户自己的 Codex 请求，不绕过任何身份认证、配额或速率限制。
- **平台使用条款**：使用本地代理转发请求时，请自行遵守 OpenAI 的相关服务条款。若对合规性有严格要求，建议优先使用 `--mode api`（OpenAI API Key / `/v1/responses`）模式，谨慎使用 ChatGPT 消费级订阅通道（`requires_openai_auth = true`）。
- **工作区信任边界**：实时上下文镜像文件（`.codex-clm/LIVE_CTX_<session>.txt`）位于工作区目录内，请仅在受信任的工作区或隔离沙箱环境中使用。

## 本地开发与验证

```bash
pnpm install
pnpm run typecheck
pnpm run build
pnpm run test
```

## 开源协议

MIT — 详见 [LICENSE](./LICENSE) 与 [NOTICE](./NOTICE)。
