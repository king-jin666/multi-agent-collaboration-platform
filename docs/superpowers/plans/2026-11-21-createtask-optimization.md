# CreateTask 优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在保持 CreateTask 仅负责“对接/监控/调度/派发/中转”的定位下，补齐工作区完整性、GUI/MCP 配置自检、Skill 区分、主 Agent 受控跟进（10 次 / 30 分钟）、Hook 规则产品化和正式基线硬门禁。

**Architecture:** 继续沿用单文件 HTML 向导 + Node 本地 HTTP/SSE 桥接 + 项目内 PowerShell stdio MCP，不引入第二套架构。GUI Agent 继续通过“任务卡 + 项目级 MCP 配置 + 一次性上岗指令”接入；现有 MCP 已满足领取、回报、确认、进度和完成门禁要求，本轮只增强自检与修复，不新建根 MCP 服务。新增能力全部以纯函数门禁 + 工作台轮询 + 生成文件的方式并入现有链路。

**Tech Stack:** 单文件 HTML/JavaScript、Node.js 内置模块、PowerShell stdio MCP、Edge CDP 测试（`tests/wizard-flow.test.js`）。

> **提交约束：** 本文所有 `git commit` 步骤仅为执行建议，不代表已获得提交授权。实际执行时必须等待用户明确授权；未授权时跳过提交步骤，只保留工作区改动。

---

## 设计决策（已按 Q1–Q6 确认）

| 编号 | 决策点 | 最终决策 | 说明 |
|---|---|---|---|
| D1 | 根目录 MCP | **不新建**；沿用项目内 `_mcp/server.ps1` | Q1 核查确认当前 GUI/MCP 链路可用，现有 MCP 工具与门禁满足要求；仅在修复流程中补配置自检 |
| D2 | 主 Agent 跟进边界 | **10 次上限、30 分钟冷却**；超过转人工 | 由原 2 次 / 10 分钟调整为 Q2 指定值 |
| D3 | “设计其他 Agent” | **只允许提出建议，必须人工批准后才生效** | 含义见下文 Q3 说明；不自动生成可执行体 |
| D4 | AI Hook 清单 | **不自动安装 git hook**，只生成只读守卫脚本与说明 | Q4 确认 |
| D5 | 正式系统基线 | **硬门禁**：非临时项目必须填写五项结论 | Q5 确认 |
| D6 | 当前工作区修复 | **立即修复**，并纳入工作区自检按钮 | Q6 确认 |

### Q1 核查结论（已实测）

- 本机 GUI Agent 安装路径均存在：Trae、CodeBuddy、Cursor、Doubao Work、WorkBuddy。
- 生成的项目内 MCP 脚本 PowerShell 语法解析 **0 错误**；协议支持 `initialize / tools/list / tools/call / resources`，工具为 `next_task / get_task / report_status / request_confirm / list_progress`。
- MCP 的 `report_status` 已强制普通任务有交接单、测试任务有 100% 通过结果单，符合 CreateTask“只协调、不代开发”的边界。
- `ensureMcpFiles()` 写入 `.trae/mcp.json`、`.cursor/mcp.json`、`.mcp.json`；桥接 `setupGuiMcp()` 另写 `~/.codebuddy/mcp.json`。Trae / Cursor / CodeBuddy 打开项目后即可自动加载。
- Doubao Work / WorkBuddy 无 MCP，只能任务卡 + 人工粘贴 + 人工标记完成，不能视为全自动。
- 结论：**当前 MCP 满足要求，不需要新建或重构 MCP；本轮只把“MCP 配置是否完整”纳入工作区自检/修复。**

---

## 文件结构

| 文件 | 责任 |
|---|---|
| `多Agent协作创建与监控向导.html` | 主界面与全部纯函数门禁、生成逻辑、轮询调度 |
| `bridge_server.js` | HTTP/SSE、CLI 执行、项目构建/启动验证 |
| `tests/wizard-flow.test.js` | 浏览器内纯函数测试与桥接测试 |
| `MCP架构方案.md` | 区分“已实现”与“规划中”MCP 形态 |
| `skills/README.md` | 明确根目录 UI Skill 与项目内阶段 Skill 的区别 |
| `六项要求核对与改造说明.md` | 更新为包含本轮优化的核对说明 |
| `Agents/WorkFolder/.workspace/` | 当前实例的工作区产物，需自检修复 |
| `Agents/WorkFolder/.workspace/skills/` | 项目内三套阶段 Skill，需可恢复生成 |
| `Agents/WorkFolder/.workspace/hooks/` | 新增：生成的项目级守卫脚本与说明 |
| `Agents/WorkFolder/.workspace/runtime/` | 运行清单、验证结果、日志 |

---

### Task 1: 工作区自检与修复

**Files:**
- Modify: `多Agent协作创建与监控向导.html`（新增 `workspaceDoctor()`、`workspaceIssueList()`、工作台按钮 `btnWorkspaceDoctor`；复用现有 `ensureMcpFiles()`）
- Modify: `tests/wizard-flow.test.js`（新增测试 `workspace doctor reports and repairs missing skeleton and mcp config`）

- [ ] **Step 1: 写失败测试**

在 `tests/wizard-flow.test.js` 增加 CDP 测试，断言：

```js
assert.deepEqual(outcome, {
  missing: ['wbs.json', 'agents.json', 'config.json', 'state', 'skills', 'runtime/run.json', '_mcp/server.ps1', '.cursor/mcp.json'],
  afterRepair: {
    wbs: true,
    agents: true,
    config: true,
    skills: 4,
    runManifest: true,
    mcpServer: true,
    cursorMcp: true
  }
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 新测试失败，提示 `workspaceDoctor is not defined`

- [ ] **Step 3: 实现纯函数诊断**

在 `多Agent协作创建与监控向导.html` 新增：

```js
function workspaceIssueList(wb, files){
  const required=['wbs.json','agents.json','config.json','state','skills','runtime/run.json','_mcp/server.ps1','.cursor/mcp.json','.trae/mcp.json','.mcp.json'];
  const have=new Set(files||[]);
  return required.filter(p=>!have.has(p));
}
function workspaceDoctorSummary(issues){
  return issues.length?('缺少 '+issues.length+' 项：'+issues.join('、')):'工作区与 MCP 配置完整';
}
```

- [ ] **Step 4: 接入工作台**

在 `renderWorkPanels()` 增加“检查并修复工作区”按钮；点击后执行：

1. `fsList(App.projDir, WF(''))` 收集现有文件；
2. `workspaceIssueList()` 得到缺失清单；
3. 缺失 `skills` 时调用 `writeProjectSkills(WF('skills'))`；
4. 缺失 `runtime/run.json` 时写入 `DEFAULT_RUN_MANIFEST`；
5. 缺失 `wbs.json` / `agents.json` / `config.json` 时从 `App.wb` 内存态回写；
6. 缺失 `state` 目录时创建，并为每个启用 Agent 写空状态模板；
7. 只要缺失任一 MCP 文件，就调用现有 `ensureMcpFiles()` 重写 `_mcp/server.ps1` 与全部项目级 MCP 配置；
8. 对 `codebuddy` 额外调用桥接 `mode:'setup'` 写入 `~/.codebuddy/mcp.json`。

- [ ] **Step 5: 运行测试并确认通过**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 新增测试 PASS，原有 32 项不回退

- [ ] **Step 6: 提交**

```powershell
git add 多Agent协作创建与监控向导.html tests/wizard-flow.test.js
git commit -m "[CreateTask] add workspace doctor"
```

---

### Task 2: Skill 生成与文档区分

**Files:**
- Modify: `多Agent协作创建与监控向导.html`（`writeProjectSkills()`、`agentsMd()`、`AGENT_PROMPT_MD`）
- Modify: `skills/README.md`
- Modify: `tests/wizard-flow.test.js`（新增测试 `generated skills distinguish UI skills from phase skills`）

- [ ] **Step 1: 写失败测试**

断言生成文本同时包含：

```text
Agents/WorkFolder/.workspace/skills/requirements-writing/SKILL.md
CreateTask 根目录 skills/ui-ux-pro-max
CreateTask 根目录 skills/qt-ui-design
CreateTask 根目录 skills/unslop
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 新测试失败，提示文本缺少区分说明

- [ ] **Step 3: 修改生成文本**

在 `writeProjectSkills()` 写入的 `skills/README.md` 中增加两段：

```text
本目录是“阶段 Skill”，由 CreateTask 生成，任务卡指定后 Agent 必须读取。
CreateTask 软件根目录 skills/ 下的 ui-ux-pro-max / qt-ui-design / unslop 是“UI Skill”，只作用于界面设计与打磨，不在本目录生成。
```

- [ ] **Step 4: 更新根目录技能说明**

在 `skills/README.md` 顶部增加：

```text
注意：本目录只放 UI / UX 设计技能；需求、方案、交付流程技能由 CreateTask 写入每个项目的 Agents/WorkFolder/.workspace/skills/。
```

- [ ] **Step 5: 运行测试并确认通过**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 新增测试 PASS，原有测试不回退

- [ ] **Step 6: 提交**

```powershell
git add 多Agent协作创建与监控向导.html skills/README.md tests/wizard-flow.test.js
git commit -m "[CreateTask] clarify skill scopes"
```

---

### Task 3: MCP 架构文档对齐

**Files:**
- Modify: `MCP架构方案.md`

- [ ] **Step 1: 标记文档状态**

把标题行改为：

```markdown
# CreateTask 工作区 MCP 服务器 · 架构方案

> 版本：v0.2｜日期：2026-11-21｜状态：已实现形态见第 2.3 节；第 2.2 节为早期规划，未落地
```

- [ ] **Step 2: 新增“已实现形态”章节**

在第 2 节后加入：

```markdown
### 2.3 当前已实现形态（2026-11-21）
- 当前没有根目录 `mcp/` Node SDK 服务。
- 每个项目由向导生成 `_mcp/server.ps1`，通过 stdio 暴露 `next_task / get_task / report_status / request_confirm / list_progress`。
- HTTP 桥接由根目录 `bridge_server.js` 提供，负责 CLI 执行、detect、项目构建与启动验证。
- GUI Agent 支持矩阵：Trae / Cursor / CodeBuddy 可通过项目级 MCP 自动领取任务与上报状态；豆包 Work / WorkBuddy 无 MCP，只能任务卡 + 人工粘贴 + 人工标记完成。
- 现有 MCP 已满足创建、领取、回报、确认和完成门禁要求，本轮不新增根 MCP 服务，只在工作区自检中修复缺失的 MCP 配置。
- 第 2.2 节的 Node SDK 方案作为可选后续演进，不代表当前交付。
```

- [ ] **Step 3: 验证文档一致性**

Run: `Select-String -Path MCP架构方案.md -Pattern "未落地|_mcp/server.ps1|GUI Agent 支持矩阵|不新增根 MCP"`
Expected: 三个关键词均出现

- [ ] **Step 4: 提交**

```powershell
git add MCP架构方案.md
git commit -m "[docs] align MCP architecture with implemented form"
```

---

### Task 4: 主 Agent 受控跟进与 Agent 请求通道

**Files:**
- Modify: `多Agent协作创建与监控向导.html`（`parseRecoveryDecision()`、`runAutomaticRecovery()`、`recoveryPrompt()`、新增 `renderAgentRequest()`）
- Modify: `tests/wizard-flow.test.js`（新增测试 `recovery accepts request_agent only after validation`）

- [ ] **Step 1: 写失败测试**

断言：

```js
assert.deepEqual(parseRecoveryDecision('{"action":"request_agent","agent":"newui","reason":"缺 UI 专才"}'), {
  action: 'request_agent', agent: 'newui', reason: '缺 UI 专才'
});
assert.deepEqual(parseRecoveryDecision('{"action":"request_agent","reason":"无 id"}'), {
  action: 'needs_human', agent: '', reason: 'Agent 请求缺少目标 id'
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 新测试失败，因为 `request_agent` 被视为不支持动作

- [ ] **Step 3: 扩展动作白名单**

把 `parseRecoveryDecision()` 的动作数组从：

```js
['retry','reassign','mark_done','needs_human']
```

改为：

```js
['retry','reassign','mark_done','needs_human','request_agent']
```

并增加校验：

```js
if(action==='request_agent'&&!agent){
  return {action:'needs_human',agent:'',reason:'Agent 请求缺少目标 id'};
}
```

- [ ] **Step 4: 扩展主 Agent 提示词**

在 `recoveryPrompt()` 的 JSON 规则中增加：

```text
{"action":"request_agent","agent":"建议新增的 agentId","reason":"为什么现有 Agent 不够"}
仅当现有 CLI Agent 能力确实无法承担且任务可等待人工批准时使用；CreateTask 不会自动启用新 Agent。
```

- [ ] **Step 5: 处理请求动作**

在 `runAutomaticRecovery()` 的 `reassign` 分支后新增：

```js
if(decision.action==='request_agent'){
  const safeId=String(decision.agent||'').trim().toLowerCase().replace(/[^a-z0-9_-]/g,'');
  if(!safeId||safeId===agentId||wbAgents(App.wb).some(a=>a.id===safeId)){
    decision={action:'needs_human',agent:'',reason:'Agent 请求的目标 id 无效或已存在'};
  }else{
    try{
      await fsWriteJson(App.projDir,WF('confirm/agent-'+safeId+'.json'),{
        type:'request_agent', requestedBy:agentId, taskId, agentId:safeId,
        reason:decision.reason||'', createdAt:new Date().toISOString()
      });
      toastAlert('主 Agent 建议新增 Agent：'+safeId,'已写入确认文件，等待人工在工作台批准后才会启用');
      return {handled:true,action:'request_agent',agent:safeId};
    }catch(e){
      decision={action:'needs_human',agent:'',reason:'写入 Agent 请求失败：'+e.message};
    }
  }
}
```

- [ ] **Step 6: 运行测试并确认通过**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 新增测试 PASS，恢复上限测试仍 PASS

- [ ] **Step 7: 提交**

```powershell
git add 多Agent协作创建与监控向导.html tests/wizard-flow.test.js
git commit -m "[CreateTask] add bounded agent request escalation"
```

---

### Task 4A: 自动恢复上限调整为 10 次 / 30 分钟

**Files:**
- Modify: `多Agent协作创建与监控向导.html`（`canStartAutomaticRecovery()` 与恢复提示文案）
- Modify: `tests/wizard-flow.test.js`（替换测试 `limits automatic recovery to two attempts with a ten-minute cooldown` 为 `limits automatic recovery to ten attempts with a thirty-minute cooldown`）
- Modify: `docs/superpowers/specs/2026-11-12-safe-task-recovery-design.md`

- [ ] **Step 1: 修改失败测试**

把原测试中的断言改为：

```js
const outcome = await evaluate(client, `(() => {
  const now = Date.now();
  return {
    fresh: canStartAutomaticRecovery({ attempts: 0, lastAt: 0 }, now),
    cooldown: canStartAutomaticRecovery({ attempts: 1, lastAt: now - 29 * 60 * 1000 }, now),
    expired: canStartAutomaticRecovery({ attempts: 1, lastAt: now - 31 * 60 * 1000 }, now),
    exhausted: canStartAutomaticRecovery({ attempts: 10, lastAt: now - 60 * 60 * 1000 }, now)
  };
})()`);

assert.deepEqual(outcome, {
  fresh: true,
  cooldown: false,
  expired: true,
  exhausted: false,
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 测试失败，因为当前实现仍是 2 次 / 10 分钟

- [ ] **Step 3: 调整实现**

把 `canStartAutomaticRecovery()` 改为：

```js
function canStartAutomaticRecovery(log,nowMs){
  const attempts=Math.max(0,Number(log&&log.attempts)||0);
  if(attempts>=10) return false;
  const rawLast=log&&log.lastAt;
  const lastAt=typeof rawLast==='number'?rawLast:(Date.parse(rawLast||'')||0);
  const now=Number(nowMs)||Date.now();
  return !lastAt||now-lastAt>=30*60*1000;
}
```

- [ ] **Step 4: 调整提示文案**

把 `runAutomaticRecovery()` 中的两条提示改为：

```js
'任务 '+taskId+' 已达到 10 次自动恢复上限，请人工处理'
'任务 '+taskId+' 正在自动恢复冷却期（30 分钟），请稍后再试或手动派发'
```

- [ ] **Step 5: 同步设计文档**

在 `docs/superpowers/specs/2026-11-12-safe-task-recovery-design.md` 把：

```text
- 每个任务最多自动恢复 2 次。
- 同一任务两次自动恢复之间至少间隔 10 分钟。
```

改为：

```text
- 每个任务最多自动恢复 10 次。
- 同一任务两次自动恢复之间至少间隔 30 分钟。
```

- [ ] **Step 6: 运行测试并确认通过**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 新恢复测试 PASS，其他测试不回退

- [ ] **Step 7: 提交**

```powershell
git add 多Agent协作创建与监控向导.html tests/wizard-flow.test.js docs/superpowers/specs/2026-11-12-safe-task-recovery-design.md
git commit -m "[CreateTask] raise recovery limit to 10 attempts / 30 minutes"
```

---

### Task 5: AI Hook 规则产品化（只读生成，不自动安装）

**Files:**
- Modify: `多Agent协作创建与监控向导.html`（新增 `HOOK_GUARD_PS1` 常量、`writeProjectHooks()`）
- Modify: `tests/wizard-flow.test.js`（新增测试 `generated hook guard contains core red lines`）
- Create（生成到项目）: `Agents/WorkFolder/.workspace/hooks/guard.ps1`
- Create（生成到项目）: `Agents/WorkFolder/.workspace/hooks/README.md`

- [ ] **Step 1: 写失败测试**

断言生成文本包含：

```text
tests/
--no-verify
gitleaks
assert
结论：通过
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 新测试失败，提示 `HOOK_GUARD_PS1 is not defined`

- [ ] **Step 3: 定义守卫模板**

在 HTML 常量区新增 `HOOK_GUARD_PS1`，内容为 PowerShell 脚本，职责限定为：

1. 从标准输入读取 JSON：`{"paths":["ProjectSource/...","tests/..."]}`；无 `paths` 时直接输出 `NO_INPUT` 并以 0 退出；
2. 命中 `tests/**` 的修改时输出 `BLOCKED_TEST_CHANGE`；
3. 命中 `.env*`、`*credentials*` 时输出 `BLOCKED_SECRET_CHANGE`；
4. 命中 `--no-verify` 时输出 `BLOCKED_HOOK_BYPASS`；
5. 命中删除 `assert`、降低 `timeout` 时输出 `REVIEW_TEST_WEAKENING`；
6. 退出码：纯建议规则用 0，硬拦截规则用 2。

- [ ] **Step 4: 生成到项目**

新增：

```js
async function writeProjectHooks(workspaceRel){
  await fsWriteText(App.projDir,workspaceRel+'/hooks/guard.ps1',HOOK_GUARD_PS1);
  await fsWriteText(App.projDir,workspaceRel+'/hooks/README.md',
    '# Project Hooks\n\n本脚本由 CreateTask 生成，默认只读检测，不自动安装 git hook。\n手工运行：powershell -File Agents/WorkFolder/.workspace/hooks/guard.ps1\n');
}
```

在 `confirmCreate()` 和 `workspaceDoctor()` 中调用。

- [ ] **Step 5: 运行测试并确认通过**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 新增测试 PASS，原有测试不回退

- [ ] **Step 6: 提交**

```powershell
git add 多Agent协作创建与监控向导.html tests/wizard-flow.test.js
git commit -m "[CreateTask] generate project hook guard"
```

---

### Task 6: 正式系统基线硬门禁

**Files:**
- Modify: `多Agent协作创建与监控向导.html`（新增 `baselineGatePassed()`，修改 `projectCompletionState()`、`renderDeliveryGate()`）
- Modify: `tests/wizard-flow.test.js`（新增测试 `formal baseline blocks completion when undecided`）

- [ ] **Step 1: 写失败测试**

构造 `App.wb.config.projectNature='formal'`，`baseline={permissions:'', registration:'', i18n:'', logging:'', version:''}`，断言：

```js
assert.equal(baselineGatePassed(App.wb), false);
assert.equal(projectCompletionState(App.wb, verification), false);
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 新测试失败，提示 `baselineGatePassed is not defined`

- [ ] **Step 3: 实现门禁**

```js
function baselineGatePassed(wb){
  const cfg=(wb&&wb.config)||{};
  if(cfg.projectNature==='temporary') return true;
  const b=cfg.baseline||{};
  return ['permissions','registration','logging','i18n','version'].every(k=>String(b[k]||'').trim().length>0);
}
```

- [ ] **Step 4: 接入完成状态**

把 `projectCompletionState()` 改为：

```js
return tasks.length>0
  && baselineGatePassed(wb)
  && tasks.every(t=>taskAccepted(t))
  && releaseGatePassed(verification)
  && verification.completionKey===currentKey;
```

并在 `renderDeliveryGate()` 显示 `基线结论：未填写/已填写`。

- [ ] **Step 5: 运行测试并确认通过**

Run: `node --test --test-reporter=spec tests/wizard-flow.test.js`
Expected: 新增测试 PASS，原有 100% 测试仍 PASS

- [ ] **Step 6: 提交**

```powershell
git add 多Agent协作创建与监控向导.html tests/wizard-flow.test.js
git commit -m "[CreateTask] add formal baseline gate"
```

---

### Task 7: 全量验证与收尾文档

**Files:**
- Modify: `六项要求核对与改造说明.md`
- Modify: `ProjectSource/docs/requirements/ACCEPTANCE.md`
- Test: `tests/wizard-flow.test.js`

- [ ] **Step 1: 运行语法检查**

```powershell
node --check "f:/Desktop/CreateTask/bridge_server.js"
node --check "f:/Desktop/CreateTask/auto_bridge_daemon.js"
```
Expected: 无输出

- [ ] **Step 2: 运行全量测试**

Run: `node --test --test-reporter=spec "f:/Desktop/CreateTask/tests/wizard-flow.test.js"`
Expected: `fail 0`，测试数大于 32

- [ ] **Step 3: 更新核对说明**

在 `六项要求核对与改造说明.md` 增加“2026-11-21 优化补充”章节，逐项记录本计划 D1–D6 的最终选择。

- [ ] **Step 4: 更新验收口径**

在 `ACCEPTANCE.md` 增加验收项：

```text
- 工作区自检可补齐 skills/runtime/state 及 `_mcp/server.ps1`、项目级 MCP 配置；
- GUI Agent 支持矩阵明确：Trae/Cursor/CodeBuddy 为 MCP 自动取任务，豆包/WorkBuddy 为任务卡 + 人工标记；
- 根目录 UI Skill 与项目阶段 Skill 说明不混淆；
- MCP 文档区分已实现与规划，且明确不新建根 MCP；
- 自动恢复上限为 10 次、冷却 30 分钟；
- request_agent 必须人工批准后才生效；
- Hook 守卫脚本默认不自动安装 git hook；
- 正式项目基线未填写结论时不得 100%。
```

- [ ] **Step 5: 提交**

```powershell
git add 六项要求核对与改造说明.md ProjectSource/docs/requirements/ACCEPTANCE.md
git commit -m "[docs] record CreateTask optimization acceptance"
```

---

## 已确认事项（Q1–Q6）

| 编号 | 用户确认 | 计划中的落地位置 |
|---|---|---|
| Q1 | 先判断 GUI Agent 是否可对接；可用则不新增 MCP，不可用再判断 MCP。核查结果：**GUI 链路可用，现有 MCP 满足要求**，因此沿用项目内 MCP，只补配置自检 | 设计决策 D1、Task 1 Step 4、Task 3 |
| Q2 | 自动恢复迭代 **10 次**，冷却 **30 分钟** | 设计决策 D2、Task 4A |
| Q3 | 询问“设计其他 Agent”的含义与作用；确认为**提议新 Agent 角色，经人工批准后注册**，不是自动生成新模型或可执行体 | 设计决策 D3、Task 4 |
| Q4 | Hook **不自动安装** git pre-commit | 设计决策 D4、Task 5 |
| Q5 | 正式系统基线做**硬门禁** | 设计决策 D5、Task 6 |
| Q6 | 立即修复当前工作区 | 设计决策 D6、Task 1 |

### Q3 说明：什么叫“设计其他 Agent”

这里的“设计其他 Agent”不是让 CreateTask 编写一个新 AI 模型、安装新 CLI 或生成可执行程序，而是指：

1. 当现有 Agent 能力矩阵中没有任何一个能合格承担某任务时，主 Agent 提出一个新角色建议，例如 `ui-reviewer`（界面审查）、`security-auditor`（安全审计）、`legacy-migration`（旧系统迁移）。
2. 建议内容只包含：`agentId`、职责描述、能力评分、适用任务类型、为什么不复用现有 Agent。
3. CreateTask 把建议写入 `.workspace/confirm/agent-<id>.json` 并弹窗请求人工批准。
4. 人工批准后，CreateTask 才把它写入 `agents.json`，生成 `Agents/<agentId>/` 工作区和上岗模板；**未批准前不生效**。

作用：补足现有 9 个预置 Agent 覆盖不到的专业角色，同时避免主 Agent 自行创建不可控执行体。按 Q3 的确认，本方案保留“提议 + 人工批准”模式。
