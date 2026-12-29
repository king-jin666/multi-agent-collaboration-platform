# CreateTask 安全任务自愈设计

## 目标

任务超时或执行失败后，由系统自动核查已有成果；证据不足时调用项目主
Agent 做只读诊断，并根据结论自动重试、改派、补交接或转人工。

## 安全边界

- 主 Agent 只做只读诊断，不自动修改业务代码。
- 只有测试结果明确通过、交接单和提交记录齐全时，才允许自动标记完成。
- 每个任务最多自动恢复 10 次。
- 同一任务两次自动恢复之间至少间隔 30 分钟。
- 没有可用 CLI Agent、结论格式非法或达到上限时，停止并提示人工处理。

## 数据流

1. 派发失败写入 `state/task/<taskId>.json`。
2. 自动读取 `exchange/results/<taskId>.md` 和
   `exchange/handoff/<taskId>.md`。
3. 证据完整时直接补记完成和恢复日志。
4. 证据不足时调用项目主 Agent，要求返回严格 JSON 决策。
5. 系统验证动作和 Agent 资格后执行重试或改派，并写入
   `.workspace/recovery/<taskId>.json`。

## 决策动作

- `mark_done`：仅在确定性证据完整时执行。
- `retry`：由原 CLI Agent 再执行一次。
- `reassign`：改派给另一个可用 CLI Agent。
- `needs_human`：停止自动恢复并显示原因。

## 防循环

恢复次数和最后尝试时间保存在 recovery 日志中。监控轮询只处理超过
一分钟、没有活动派发、且仍处于 failed 状态的任务。

## 就绪任务巡逻

工作台每 60 秒执行一次巡逻。巡逻寻找依赖已完成、分配给可用 CLI Agent、
没有活动派发锁且 Agent 状态没有明确指向该任务的就绪任务。

- 先执行常规自动调度。
- 若任务仍在等待，则直接调用同一派发流程进行兜底。
- 每次兜底派发写入 `.workspace/recovery/patrol.json`。
- Agent 的 `working` 状态只有在 `currentTask` 明确等于当前任务时才阻止派发，
  避免历史任务留下的空状态或旧任务名永久阻塞新任务。
