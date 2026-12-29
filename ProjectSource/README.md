# ProjectSource · 代码工程根（git 仓库根）

CreateTask 产品化落地的工程目录。各 Agent 按分支 `feat/<任务ID>` 工作。

## 当前分支约定

- `main`：集成主干（由集成人合并）
- `feat/T1`：需求确认与范围梳理（文档）

## 文档

- `docs/requirements/REQUIREMENTS.md` — 需求清单
- `docs/requirements/ACCEPTANCE.md` — 验收口径与 T1 自测

权威需求规格同时落在：`../Agents/WorkFolder/.workspace/requirements.md`。

## 技术栈（锁定）

单文件 HTML 向导 + Node.js 本地桥接/MCP（零或最小 npm 依赖）。
