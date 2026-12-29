# 多Agent协助平台

CreateTask 是一个面向本机开发场景的多 Agent 协作平台。它用单文件 HTML 向导完成项目创建、需求确认、开发方案整理、任务分解、Agent 派发与工作监控，并通过 Node.js 本地 HTTP/SSE 桥接连接可用的 Agent CLI。

## 功能

- 创建项目骨架与协作工作区
- 记录需求、技术约束和验收口径
- 自动整理开发方案与开放文档
- 生成 WBS、Agent 分工和任务单
- 监控任务状态、交接和测试回流
- 通过 `127.0.0.1` 本地桥接调用 Agent
- 操作日志与版本记录

## 运行

环境要求：Windows 10+、Node.js 18+、Edge 或 Chrome。

1. 双击打开 `多Agent协作创建与监控向导.html`
2. 在向导中选择项目目录并确认需求
3. 需要本地桥接时运行 `node bridge_server.js`
4. 运行测试

```powershell
node --test tests/wizard-flow.test.js
```

## 目录

- `多Agent协作创建与监控向导.html`：主向导界面
- `bridge_server.js`：本地 HTTP/SSE 桥接
- `auto_bridge_daemon.js`：桥接守护进程
- `docs/`：设计与验收文档
- `tests/`：自动化测试
- `docs/screenshots/`：界面截图

## 说明

这是本机单用户协作工具，默认只绑定本机回环地址。各 Agent 的 CLI 需要用户自行安装并授权。

## 许可证

[MIT](LICENSE)
