# CreateTask · 需求清单（工程侧副本）

> 权威副本：`Agents/WorkFolder/.workspace/requirements.md`
> 本文件随 `feat/T1` 纳入 git，供架构与实现任务引用。

## 产品一句话

本机多 Agent 协作的项目创建、任务分解与监控工具（HTML 向导 + Node 本地桥接）。

## 输入 / 输出总表

| 能力 | 主要输入 | 主要输出 |
|---|---|---|
| 骨架生成 | 项目目录、项目名、技术栈、Agent 列表 | 三层目录 + `.workspace` |
| 需求确认 | 场景/范围/技术/验收 | `requirements.md` |
| 任务分解 | 需求 + 参考材料 | `dev-doc.md`、`wbs.json`、inbox |
| 监控 | state / handoff / results | 进度与回流状态 |
| 桥接 | agent/mode/prompt | detect 结果或 Agent 文本输出 |

## 必须功能模块

1. 项目骨架与协作协议
2. 需求确认落盘
3. WBS 分解与分工派发
4. 监控工作台
5. 本地 HTTP+SSE 桥接
6. 版本维护（V*.*.*.*）
7. 操作/审计日志
8. Auto / need_confirm 状态机

## 正式基线适配

- 权限：轻量（预留角色）；工业四级权限延后
- 注册授权：延后
- 日志：必须
- 多语言：延后可扩展（默认中文）
- 版本维护：必须

## 验收口径

见同目录 `ACCEPTANCE.md` 与 `.workspace/requirements.md`「模块验收口径」。

## 签字

`SIGNED-T1-2026-11-06` — 需求清单确认、验收口径明确。
