# T1 验收口径

## 任务验收标准

| 标准 | 验证方法 | 结果 |
|---|---|---|
| 需求清单确认 | 评审 `requirements.md` 是否含场景/范围/技术/验收/基线/I-O | PASS |
| 验收口径明确 | 每个必须模块有可观察通过条件 | PASS |
| 正式基线覆盖 | 权限/授权/日志/多语言/版本均有结论 | PASS |
| 清单签字 | 存在签字标记 `SIGNED-T1-2026-11-06` | PASS |

## 模块通过条件（摘要）

- A1 骨架：三层目录 + `.workspace` 可生成
- A2 需求：`requirements.md` 落盘
- A3 WBS：含 deps/accept/testMethod
- A4 监控：可读 state 展示进度
- A5 桥接：`/health` + detect
- A6 版本：`V*.*.*.*` 记录约定
- A7 日志：关键动作可查
- A8 协议：领取→交接→状态闭环

## 自测记录（T1）

- 检查权威需求文件存在：`Agents/WorkFolder/.workspace/requirements.md`
- 检查工程副本存在：`ProjectSource/docs/requirements/REQUIREMENTS.md` + `ACCEPTANCE.md`
- 检查基线五项均有必须/轻量/延后裁决
- 检查技术栈已锁定为「单文件 HTML + Node.js 桥接/MCP」
- 结论：**全部 PASS**（需求评审 + 清单签字）

## 2026-11-21 优化验收补充

- 工作区自检可补齐 `skills/`、`runtime/run.json`、`state/` 及 `_mcp/server.ps1`、项目级 MCP 配置；
- GUI Agent 支持矩阵明确：Trae / Cursor / CodeBuddy 为 MCP 自动取任务，豆包 Work / WorkBuddy 为任务卡 + 人工标记；
- 根目录 UI Skill 与项目阶段 Skill 说明不混淆；
- MCP 文档区分已实现与规划，并明确不新建根 MCP；
- 自动恢复上限为 10 次、冷却 30 分钟；
- `request_agent` 必须人工批准后才生效；
- Hook 守卫脚本默认不自动安装 git hook；
- 正式项目基线未填写结论时不得 100%；
- CLI 派发为单任务模式，默认 300 秒超时且可通过 `executeTimeoutSec` 配置，界面显示最长等待时间；
- 刷新后点击“最近项目”可在用户手势内完成目录授权并进入工作台，失败有明确提示；
- 最近项目句柄失效时点击会提示并回退到重新选择文件夹，不再静默无响应；
- 需要重新选择目录时弹出明确按钮，由新的用户点击触发 `showDirectoryPicker()`；
- 全量测试 `node --test tests/wizard-flow.test.js` 必须 `fail 0`。
