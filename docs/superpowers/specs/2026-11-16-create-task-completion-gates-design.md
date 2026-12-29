# CreateTask 真实完成门禁设计

## 目标

让 CreateTask 的 `done`、进度和 100% 只代表可验证的真实完成，并在项目通过全部门禁后提供可执行的产品启动入口。

## 完成语义

- Agent 明确报告失败、拒绝、无权限、未创建、未产出或执行异常时，绝不写入 `done`。
- 普通开发任务要求任务对应 Agent 状态为 `done`，且存在有效交接单。
- 测试任务要求存在 `.workspace/exchange/results/<taskId>.md`，并满足：
  - 总用例数大于 0；
  - 通过数等于总用例数；
  - 失败数为 0；
  - 跳过数为 0；
  - 结论明确为通过。
- 测试结果缺失或未达到 100% 时，任务不得完成，后续依赖不得解锁，并自动重新派发该测试任务。
- 旧项目缺少结果单的任务不再被工作台视为验收通过。

## 项目交付门禁

项目 100% 完成必须同时满足：

1. 所有 WBS 任务真实完成；
2. 所有测试结果满足 100% 通过；
3. `run.json` 存在且有效；
4. 构建命令成功；
5. Release 入口存在；
6. 启动命令真实执行成功；
7. 配置了健康地址时，健康检查通过。

门禁结果写入 `.workspace/runtime/verification.json`。失败时进度仍低于 100%，并显示具体阻塞项。

## 运行清单

`Agents/WorkFolder/.workspace/runtime/run.json`：

```json
{
  "build": {
    "program": "npm",
    "args": ["run", "build"],
    "cwd": "ProjectSource",
    "timeoutSec": 300
  },
  "release": {
    "entry": "Release/启动项目.cmd"
  },
  "launch": {
    "program": "cmd.exe",
    "args": ["/d", "/c", "启动项目.cmd"],
    "cwd": "Release",
    "readyUrl": "http://127.0.0.1:4173",
    "readyTimeoutSec": 30,
    "aliveMs": 1500
  }
}
```

- `cwd` 必须位于项目根目录内。
- 验证模式启动进程后执行健康检查，再终止测试进程。
- 人工启动模式保留进程并记录日志、PID 和状态。
- 启动必须由用户点击按钮触发，不自动执行。

## 完成提示

门禁从失败变为全部通过时，弹出一次性完成窗口：

- 显示任务、测试、构建、Release、启动验证结果；
- 提供“启动当前项目”按钮；
- 启动失败时显示日志路径和错误原因；
- 关闭窗口后，工作台保留启动入口。

## 项目内 Skill

项目创建或编辑时生成以下只读规范：

- `.workspace/skills/requirements-writing/SKILL.md`
- `.workspace/skills/development-plan/SKILL.md`
- `.workspace/skills/development-delivery/SKILL.md`
- `.workspace/skills/README.md`

任务卡、Agent 提示词和 `AGENTS.md` 明确要求先读取对应 Skill。Skill 目录列入禁止改动区。

## 桥接接口

扩展 `/call`：

- `mode=project-verify`：执行构建、检查 Release、启动探测并写验证报告；
- `mode=project-start`：人工启动已通过验证的项目并写运行日志。

桥接版本提升，旧版桥接不再允许用于派发或项目启动。

## 测试

- 明确失败文本不能通过完成分类；
- 缺少测试结果单不能计入进度；
- 测试失败、跳过或非 100% 不能通过；
- 旧 `done` 状态缺少结果单时不再视为验收通过；
- 项目门禁只有全部检查通过才为真；
- 完成弹框只在门禁通过时出现，启动按钮调用本地桥接；
- 生成的 Skill 路径、任务卡引用和禁止改动区正确；
- bridge 构建/启动验证返回真实失败，而不是进程一启动就报成功。
