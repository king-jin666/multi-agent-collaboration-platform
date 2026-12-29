# CreateTask 本地桥接 · HTTP+SSE 使用说明（v10）

本版把「向导 ↔ 本机 Agent」的对接做成**无人值守**：装一次常驻守护，之后打开页面自动连上；
CLI 启动器解析、健康探测、项目根路径、失败回退都由系统自行处理，不再需要人工双击 bat 或手动填路径。

## 〇、装一次，永久自动（推荐）

1. 双击向导同目录的 **`install_autostart.bat`**（只需一次）。它会：
   - 注册开机自启：`HKCU\...\Run` 的 `CreateTaskBridgeDaemon`，用 `wscript start_hidden.vbs daemon` **无窗口**启动守护；
   - 注册自定义协议 `createtask://start`（同样无窗口）；
   - 立即后台启动守护 `auto_bridge_daemon.js`（单实例，`daemon.pid` 锁）。
2. 守护每 2 秒请求 `GET /health`：
   - 端口空 → 拉起 `bridge_server.js`；
   - 端口通但 `/health` 连续 3 次失败 → 判定挂起，按进程树结束并重启；
   - `/health` 返回的版本低于本地桥接源码版本时，守护程序会重启桥接；
   - 日志 `bridge_daemon.log` 超过 512KB 自动轮转。
3. 以后打开向导：页面自己会在加载后 1.5 秒经 `createtask://start` 主动拉一次；离线时每 5 秒重试（带退避），恢复后自动重连，**无需刷新**。
   - 浏览器首次可能询问“是否打开 CreateTask Bridge”，勾选“始终允许”即可；之后不再询问。

不想用了：任务管理器结束 `node auto_bridge_daemon.js`，删除注册表 Run 键 `CreateTaskBridgeDaemon` 与 `HKCU\Software\Classes\createtask`。

## 一、手动启动（备选）

双击 **`start_server.bat`**，窗口显示 `CreateTask bridge server v10 listening on http://127.0.0.1:8765` 即成功（使用期间保持窗口开着）。
`restart_server.bat` 可在改代码后强制重启到最新版本。

## 二、CLI 对接与交付验证能力

| 问题 | v10 处理 |
|---|---|
| `cursor-agent.cmd` 运行时报 PowerShell 解析错误（它先跑自更新，读到写了一半的 `.ps1`） | 不再走 shim：直接定位 `versions/<最新版本>/node.exe` + `index.js` 启动 |
| npm 的 `.cmd` 垫片在带空格路径/参数时容易出错 | 解析 `.cmd` 里的 `node_modules\...` 入口，用 `node + JS` 直接启动；解析不到才退回 shell |
| 装了一个坏启动器也被当成“可用 CLI” | 启动时异步探测 `--version`（8 秒超时），`/health`、`/detect` 返回 `cliOk / cliVersion / cliError`；页面徽章显示「CLI 就绪 / CLI 异常」 |
| Agent 在桥接目录里执行，读不到 `AGENTS.md`、改错仓库 | `chat/decompose/execute` 必须带 `workDir`（项目根绝对路径）；缺失直接报错，不再静默用 `process.cwd()` |
| 浏览器拿不到文件夹绝对路径 | `/resolve?name=<项目文件夹名>` 在桌面/文档/下载/各盘符 BFS 查找带 `.workspace` 或 `Agents/WorkFolder/.workspace` 标记的目录，页面自动记住 |
| 重复派发 | 工作台通过 Web Locks 跨标签页互斥。桥接按项目路径和任务 ID、Agent ID 拒绝并发重复请求，返回 `busy: true`。失败任务按恢复策略重试。 |
| MSBuild 节点堆积 | Windows 下每次 CLI 执行和直接调用 dotnet、MSBuild 的运行清单构建分别使用独立作业对象，最多 32 个进程，退出时回收子进程。默认单节点构建并关闭节点复用。 |
| `grok` 长提示词超过命令行长度 | 写入临时文件并用 `--prompt-file` |
| CLI 挂了但任务被标记失败 | 页面检测到 CLI 启动器异常时自动改走对应 GUI 通道；执行失败也会按 `isCliExecutionFailure` 自动回退 |

## 三、端点

| 端点 | 方法 | 作用 |
|---|---|---|
| `/health` | GET | `{ok, server, version:10, pid, detected}`；`detected` 含 `kind/path/guiPath/cliOk/cliVersion/cliError` |
| `/detect` | GET | 同步返回本机 Agent 检测结果（不重新探测版本） |
| `/resolve?name=` | GET | 按项目文件夹名解析项目根绝对路径 |
| `/call` | POST | `{id,agent,taskId,mode,prompt,timeoutSec,workDir,root,completionKey}`；mode：`detect/chat/decompose/execute/open/setup/project-verify/project-start` |
| `/stream` | GET(SSE) | `started/done/error` 生命周期事件 + 15 秒心跳 |

`execute` 应传入 `taskId`。未传时桥接只能按项目和 Agent 去重。`workDir` 对 `chat/decompose/execute` 必填；`root` 用于 `open/setup/project-verify/project-start`。项目验证会真实运行构建、检查 Release 入口并启动探测；人工启动会保留进程并写入 runtime 日志。

## 四、各 Agent 的 CLI 规格（v10）

- `claude`：`claude -p --dangerously-skip-permissions --output-format text`（提示词走 stdin）
- `codex`：`codex exec --skip-git-repo-check --sandbox workspace-write --color never`（提示词走 stdin）
- `cursor`：`cursor-agent -p --force --trust --approve-mcps --output-format text`；短提示词作为位置参数，长提示词走 stdin；启动入口优先解析到 `versions/<版本>/node.exe index.js`
- `codebuddy`：`codebuddy -p -y --output-format text`；项目有 `.mcp.json` 时自动加 `--mcp-config`
- `qianwen`：`qwen -y --approval-mode yolo -o text`；项目有 `.mcp.json` 时自动加 `--mcp-config`
- `grok`：`grok --always-approve --permission-mode bypassPermissions --output-format plain --prompt-file <tmp>`
- `trea`：GUI 启动通道（`trae-cn.cmd` / `Trae CN.exe`），不作为 headless 文本执行器
- `doubao / workbuddy`：没有可非交互编码的 headless CLI，继续走 GUI 派发

可用 `CREATETASK_CLI_<AGENTID>` 覆盖命令名或绝对路径，例如 `CREATETASK_CLI_QIANWEN=C:\Tools\qwen.cmd`。

## 五、双通道回退

1. HTTP 在线 → `POST /call`；
2. HTTP 不可达/出错 → 若文件守护（`_bridge/start_bridge.bat`）在线，回退文件协议；
3. 都不在线 → 页面持续自动拉起，并提示安装 `install_autostart.bat`。

文件协议的 PowerShell 守护同样要求 `workDir`，并把 Cursor 解析到版本载荷、把 grok 改为 `--prompt-file`。

## 六、文件清单

- `多Agent协作创建与监控向导.html`：主向导（fetch/SSE + 文件回退 + 自动拉起 + CLI 健康徽章）
- `bridge_server.js`：HTTP+SSE 服务（v10，零 npm 依赖）
- `windows_job.js` 在 Windows 上用系统 PowerShell 创建作业对象。请与桥接服务一起部署。若初始化失败，任务停止并报告错误。
- `bridge_upgrade.js`：版本检查、旧进程安全替换与无窗口升级
- `auto_bridge_daemon.js`：常驻守护（v2，HTTP 健康/版本检查、挂起恢复、日志轮转）
- `install_autostart.bat`：一次性安装（开机自启 + 协议注册 + 立即启动守护）
- `start_hidden.vbs`：无窗口启动器（无参数=服务；`daemon`=守护）
- `setup_protocol.bat`：仅注册 `createtask://start`（可手动运行）
- `start_server.bat` / `restart_server.bat`：手动启动 / 重启

## 七、需求向导不再预设技术栈

「技术栈与版本」选择已从向导移除：任务卡、AGENTS.md、分解/优化提示词、需求文档都不再带技术栈锁定或冲突提示。
技术方案由需求内容（人工在需求对话中提出）或 T2 架构任务确定，避免与导入文档、既有工程核对时冲突。
