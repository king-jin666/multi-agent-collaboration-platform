# MCP 接入（CreateTask 自动生成）

- `server.ps1`：本地 stdio MCP 服务，向 Agent 暴露 next_task / get_task / report_status / request_confirm / list_progress。
- `mcp.json`：通用 `mcpServers` 配置（兜底用）。
- 项目根已同时写入 `.trae/mcp.json`、`.cursor/mcp.json`、`.mcp.json`，Trae / Cursor / Claude Code 打开本项目即自动加载。
- 服务按需启动（Agent 拉起），不需要常驻；所有读写都在本项目 `Agents/WorkFolder/.workspace/` 内完成。
