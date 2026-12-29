# CreateTask 工作区 MCP 服务器 · 架构方案

> 版本：v0.2｜日期：2026-11-21｜状态：已实现形态见第 2.3 节；第 2.2 节为早期规划，未落地
> 目标：把「人在 CreateTask 向导界面里点选操作」升级为「任意支持 MCP 的 Agent 直连读写工作区」，同时保留向导作为人工预览/确认层。

---

## 1. 背景与目标

### 1.1 现状痛点
1. CreateTask 向导（单文件 HTML）依赖 File System Access API：需在浏览器里选目录、授权弹窗，部分环境（如应用内浏览器）无法操作原生选择器；
2. 五步向导的人工操作项较多（检测→指定→沟通→确认→分解→分工→创建）；
3. Agent 之间的协作信息（需求、WBS、分工、状态）全部落在 `Agents/WorkFolder/.workspace/`，但 Agent 目前只能"被指示"，不能直接读写。

### 1.2 方案目标
- **Agent 直连**：Claude Code / Cursor / Trae 等 MCP 客户端通过一个本地 MCP 服务器，直接读取与更新工作区协作文件；
- **人话驱动**：用户在自己的 Agent 聊天窗口里用自然语言下达"读取需求→分解任务→写回 wbs.json"等指令，由 Agent 自动完成，不再手动操作界面；
- **数据一致**：MCP 服务器与向导读写同一份 `.workspace/` 文件，两套入口天然共享同一状态；
- **边界不变**：延续向导的承诺——只读写"指示与协作信息"，绝不修改 Agent 的代码工程（`ProjectSource/`）、Agent 私有工作区与 `Release/`。

### 1.3 本机可行性（2026-10-13 实测）
| Agent | 版本 | MCP 客户端 | MCP 服务端 | 备注 |
|---|---|---|---|---|
| Claude Code | 2.1.152 | ✓ `claude mcp add/list/remove` | ✓ `claude mcp serve` | 双向支持，本方案主客户端 |
| Cursor | 3.23.23 | ✓（设置 / .cursor/mcp.json） | — | 常用客户端 |
| Trae SOLO CN | 1.107.1 | ✓（设置 → MCP） | — | 常用客户端 |
| Codex | 未安装 | — | — | 仅有残留配置，暂不可用 |
| 豆包 Work / WorkBuddy / CodeBuddy / Grok | GUI | 未发现公开 MCP 配置 | — | 维持桥接/粘贴通道 |

结论：**可行**。Claude Code 既是 MCP 客户端（消费本服务器），又是 MCP 服务端（可另作他用的"外援"），本方案只需搭建一个本地 MCP 服务器。

---

## 2. 总体架构

```
┌────────────────────┐   MCP(stdio)    ┌─────────────────────────────┐   本地进程    ┌────────────────┐
│ Claude Code (CLI)  │◄───────────────►│  CreateTask MCP Server      │ ────────────► │ claude -p      │
│ Cursor             │                 │  （Node.js，常驻）          │               │  (主Agent直连) │
│ Trae               │                 │  ┌─────────┐ ┌───────────┐  │ ────────────► │ 文件系统       │
└────────────────────┘                 │  │ 工具层   │ │ 校验/审计  │  │               │ .workspace/   │
                                       │  │（MCP tools）│（validator/audit）│            └────────────────┘
                                       │  └─────────┘ └───────────┘  │
                                       └─────────────────────────────┘
                                              ▲ 只读写协作信息，绝不触碰
                                              │ ProjectSource/、Agent私有区、Release/
```

### 2.1 关键决策（含理由）
| 决策点 | 选择 | 理由 |
|---|---|---|
| 实现语言 | Node.js（官方 `@modelcontextprotocol/sdk`） | 本机 Node v22 现成；与向导同栈，可复用提取逻辑；SDK 官方维护 |
| 传输 | stdio（默认）；预留 `--transport http` 参数 | Claude/Cursor/Trae 原生支持 stdio，无需端口与鉴权；需要多客户端/远程时再开 HTTP |
| 与 _bridge 关系 | MCP 服务器**独立实现** `claude -p` 调用与 detect 逻辑 | MCP 服务器本身即常驻进程，不再依赖 PowerShell 守护；_bridge 保留给 HTML 页面 |
| 与向导关系 | 共存：向导 = 人工预览/确认层；MCP = Agent 直连层 | 读写同一份 `.workspace/` 文件，状态天然一致，两套入口互不冲突 |
| 工作区定位 | 环境变量 `WORKSPACE_ROOT` 显式指定；未指定时向上自动发现 `Agents/WorkFolder/.workspace` | 避免误写任意目录；多项目可开多实例 |

### 2.2 部署形态
- 目录：`F:\Desktop\CreateTask\mcp\`（`package.json` + `index.js` + `README.md`）
- 启动：`node "F:\Desktop\CreateTask\mcp\index.js"`（由各客户端 spawn）
- 依赖：`@modelcontextprotocol/sdk`（首次 `npm install` 一次）
- ⚠️ 注意：请确认系统 PATH 中的 `node` 是真实 Node（本会话环境里的 node 是 Doubao 沙箱运行时，写入磁盘会被损坏；MCP 服务器由 Claude/Cursor 在真实系统里 spawn，不受此影响，但注册时务必用**绝对路径**并在终端 `where node` 核对）。

### 2.3 当前已实现形态（2026-11-21）
- 当前没有根目录 `mcp/` Node SDK 服务。
- 每个项目由向导生成 `_mcp/server.ps1`，通过 stdio 暴露 `next_task / get_task / report_status / request_confirm / list_progress`。
- HTTP 桥接由根目录 `bridge_server.js` 提供，负责 CLI 执行、detect、项目构建与启动验证。
- GUI Agent 支持矩阵：Trae / Cursor / CodeBuddy 可通过项目级 MCP 自动领取任务与上报状态；豆包 Work / WorkBuddy 无 MCP，只能任务卡 + 人工粘贴 + 人工标记完成。
- 现有 MCP 已满足创建、领取、回报、确认和完成门禁要求，本轮不新增根 MCP 服务，只在工作区自检中修复缺失的 MCP 配置。
- 第 2.2 节的 Node SDK 方案作为可选后续演进，不代表当前交付。

---

## 3. 工具清单（MCP Tools）

按权限分级：`R` 只读 / `W` 写工作区 / `E` 执行本机 CLI / `C` 需人工确认。

### 3.1 信息读取（R）
| 工具名 | 用途 | 入参 | 出参 |
|---|---|---|---|
| `workspace.info` | 工作区元信息 | 无 | 项目名、路径、config/wbs/agents 是否存在、最后修改时间 |
| `requirements.read` | 读需求规格 | 无 | requirements.md 全文（或"未生成"） |
| `config.read` | 读项目配置 | 无 | projectName/type/description/goals/constraints/mainAgent/reqSlots |
| `wbs.read` | 读任务分解 | 可选 taskId | 任务数组（id/name/desc/deps/est/accept/testMethod） |
| `agents.read` | 读分工 | 无 | 启用 Agent 列表 + assignment（任务→Agent） |
| `task.status.get` | 查状态 | agentId 或 taskId | state 文件内容（status/progress/note/updatedAt） |
| `ready.list` | 就绪任务 | 无 | 无依赖任务的 id 列表 |
| `agent.detect` | 探测本机已装 Agent | 无 | 各 Agent installed/kind/path（复用 _bridge 的路径清单） |

### 3.2 工作区写入（W，均过校验器）
| 工具名 | 用途 | 关键校验 |
|---|---|---|
| `requirements.write` | 更新需求规格 | 非空、≤100KB；覆盖前自动备份 `.bak` |
| `wbs.write` | 更新任务分解 | ID 唯一、依赖必须存在、**无循环依赖**、字段完整性（name/desc/est/accept/testMethod）、任务数 1~60 |
| `agents.write` | 更新分工/启用 | assignment 引用的 Agent 必须存在且启用 |
| `task.claim` | 领取任务 | 原子操作：仅无依赖（或依赖已完成）任务可领；写 claim 记录 |
| `task.status.set` | Agent 汇报状态 | status ∈ {idle,working,done,blocked,need_confirm}；写 `state/<agentId>.json` |
| `handoff.write` | 写交接单 | 限 `exchange/handoff/<taskId>.md`，附 commit 哈希必填 |
| `results.write` | 写测试结果 | 限 `exchange/results/<taskId>.md` |

### 3.3 执行类（E）
| 工具名 | 用途 | 实现方式 |
|---|---|---|
| `agent.chat` | 与主Agent直连对话 | Agent 专属 CLI 适配器：Claude、Codex、Cursor、Code Buddy、Qwen、Grok，以及可检测到的 Trae/Doubao/Work Buddy CLI；仅无 CLI 时回退 GUI；prompt 限长、统一超时 |
| `agent.decompose` | 需求→WBS 分解 | 调主Agent 返回 JSON（提示词复用向导 `decomposePrompt` 模板）→ 本地校验 → 可选直接落盘或返回草稿 |

### 3.4 人工闸门（C）
| 工具名 | 用途 |
|---|---|
| `plan.confirm` | 覆盖性写操作（wbs.write 覆盖旧版、requirements.write）默认返回"待确认"，写入 `confirm/` 目录并提示用户在向导或终端确认后放行；也可 `--force` 跳过（写入审计日志） |

---

## 4. 数据流（三个典型场景）

### 场景 1：在 Claude Code 里"按需求更新 WBS"
```
用户：读取需求规格，按它把任务分解细化为 12 个任务并写回
Claude Code ──mcp call requirements.read──► 服务器 → requirements.md
Claude Code ──mcp call wbs.read──────────► 服务器 → 现有任务（草稿）
Claude Code（生成 12 个任务 JSON）
Claude Code ──mcp call wbs.write──────────► 服务器：
   ├─ 校验：ID唯一 / 依赖存在 / 无环 / 字段完整
   ├─ 备份 wbs.json.bak → 写 wbs.json → 写 .mcp-audit.log
   └─ 返回 {ok, written, diff摘要}
用户（在 Claude 聊天里审阅返回摘要即可）
```

### 场景 2：Cursor 里某 Agent 汇报状态
```
Cursor（Agent 自动调用或用户指令）
──mcp call task.status.set({agentId:'cursor', taskId:'T4', status:'working', note:'…'})──►
服务器：校验枚举 → 写 state/cursor.json（合并字段+updatedAt）→ 返回 ok
```

### 场景 3：需求澄清直连主Agent
```
用户：帮我向主Agent澄清"验收标准"这块
Claude Code ──mcp call agent.chat({prompt:'…'})──► 服务器 spawn claude -p → 返回回复文本
用户确认后 ──mcp call requirements.write──► 写入 requirements.md（走 plan.confirm）
```

---

## 5. 接入配置（各客户端）

### 5.1 Claude Code
```bash
# 终端执行一次（scope=user，全局生效）
claude mcp add createtask -- node "F:\Desktop\CreateTask\mcp\index.js"
claude mcp list          # 验证：应看到 createtask
# 如需自定义工作区：-e WORKSPACE_ROOT=D:\projects\xxx
claude mcp add createtask -e WORKSPACE_ROOT=D:\projects\xxx -- node "F:\Desktop\CreateTask\mcp\index.js"
```

### 5.2 Cursor
项目根放 `.cursor/mcp.json`（或全局 User settings → MCP）：
```json
{
  "mcpServers": {
    "createtask": {
      "command": "node",
      "args": ["F:\\Desktop\\CreateTask\\mcp\\index.js"],
      "env": { "WORKSPACE_ROOT": "F:\\Desktop\\CreateTask" }
    }
  }
}
```
启用后 Cursor 聊天里会列出 createtask 的工具，直接自然语言使用。

### 5.3 Trae
设置 → MCP 服务器 → 新增 → stdio 类型：
- 命令：`node`
- 参数：`["F:\\Desktop\\CreateTask\\mcp\\index.js"]`
- 环境变量：`WORKSPACE_ROOT=F:\Desktop\CreateTask`

### 5.4 验证
- 快速自检：`claude mcp get createtask`（Claude Code 侧）
- 图形化检查（可选）：`npx @modelcontextprotocol/inspector node "F:\Desktop\CreateTask\mcp\index.js"`

---

## 6. 安全边界（重点）

1. **路径白名单**：所有文件操作先 `path.resolve` 后校验必须以 `WORKSPACE_ROOT/Agents/WorkFolder/.workspace/` 为前缀（防 `../` 逃逸）；**禁止**写 `ProjectSource/`、`Agents/<agentId>/`（Agent 私有区）、`Release/`。
2. **只动协作信息**：与向导承诺一致——MCP 只读写需求/任务/分工/状态/交接/确认类文件，不触碰 Agent 代码与私有材料。
3. **写入校验器**：WBS 唯一ID/依赖存在/无环/字段完整；status 枚举；requirements 限长；JSON 解析失败一律拒绝写盘。
4. **命令白名单与防注入**：CLI 路径只能来自本机检测或 `CREATETASK_CLI_<AGENTID>` 显式覆盖；参数由固定 CLI 适配器生成，不拼接 shell；统一超时，并按 Agent 执行车道并发。
5. **人工闸门**：覆盖性写操作默认 `plan.confirm`；向导与终端均可放行。
6. **审计**：所有写操作与执行操作记入 `.workspace/.mcp-audit.log`（时间/工具/调用方/参数摘要/结果）。
7. **凭据**：服务器不存储任何 API Key/令牌；各 CLI 使用本机已有登录态，首次需在各 CLI 中完成授权。

---

## 7. 风险与对策

| 风险 | 对策 |
|---|---|
| 系统 node 与 Doubao 沙箱 node 混淆 | 注册用绝对路径；文档要求 `where node` 核对；MCP 服务器不依赖沙箱 |
| 任一 Agent CLI 无登录态/参数不兼容 | 首次终端授权；服务器把 stderr 透传给调用方；检测不到 CLI 时回退 GUI，命令名特殊时用 `CREATETASK_CLI_<AGENTID>` 覆盖 |
| 多客户端并发写同一文件 | 写锁（`.workspace/.mcp.lock`，互斥+超时）；冲突时返回 diff 提示而非覆盖 |
| 大 WBS 一次性写入超时 | wbs.write 限制 60 任务；超限提示分批 |
| Agent 误操作破坏协作文件 | 所有写操作先备份 `.bak` + 审计日志 + plan.confirm 闸门 |

---

## 8. 后续实施计划（评审通过后执行）

| 阶段 | 内容 | 验收 |
|---|---|---|
| 1 骨架 | `mcp/` 目录 + package.json + index.js（SDK 接入、工具注册框架、路径白名单、审计） | `claude mcp list` 可见 createtask；workspace.info 可调 |
| 2 工具层 | 实现 3.1~3.3 全部工具 + 校验器 + 备份/写锁 | 单测通过（node 直调函数级） |
| 3 接入实测 | 注册 Claude Code + Cursor；在 Claude Code 里实测"读需求→agent.decompose→wbs.write"全链路 | 真实 Claude 返回 JSON 并落盘，向导里能看到同一份 WBS |
| 4 收尾 | README、与 _bridge 共存说明、向导内"接入状态"提示（可选） | 文档+演示 |

---

## 附录 A：本机探测事实（2026-10-13）
- Claude Code v2.1.152：`claude mcp add`（stdio/sse/http 三种传输）、`claude mcp serve` 均可用；`claude -p --output-format text` 直连已验证可返回中文；
- Cursor v3.23.23、Trae SOLO CN v1.107.1：均为 MCP 客户端；
- Codex：未安装（仅残留 `~/.codex/config.toml`）；
- Node：本机真实 PATH 存在 Node（MCP 服务器由客户端在真实系统 spawn）；注意本会话 shell 内的 node 为 Doubao 沙箱运行时（写盘会损坏），不得用于落盘验证。
