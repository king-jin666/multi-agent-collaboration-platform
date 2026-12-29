# CreateTask Completion Gates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make CreateTask report and display 100% only after real task, test, build, release and launch verification.

**Architecture:** Keep the single-file HTML UI. Add pure gate classifiers in the page, enforce them in dispatch/poll/progress, and add bounded build/start verification to the existing local-only Node bridge. Generate three project-local Agent Skills and reference them from task cards and prompts.

**Tech Stack:** Single-file HTML/JavaScript, Node.js built-in HTTP/child_process/fs, existing Edge CDP test harness.

---

### Task 1: Add failing gate tests

**Files:**
- Modify: `tests/wizard-flow.test.js`

- [ ] **Step 1: Add one browser test that evaluates `isExplicitAgentFailure`, `parseTestReportText`, `taskAccepted`, `projectCompletionState`, `releaseGatePassed` and `taskSkillPath`.**
- [ ] **Step 2: Run `node --test tests/wizard-flow.test.js` and confirm the new test fails because the functions do not exist.**

### Task 2: Implement task and test gates

**Files:**
- Modify: `多Agent协作创建与监控向导.html`

- [ ] **Step 1: Add explicit failure detection and structured test report parsing.**
- [ ] **Step 2: Require result files for test tasks and 100% totals before `taskAccepted` succeeds.**
- [ ] **Step 3: Change dispatch completion to classify failures and missing evidence before writing `done`.**
- [ ] **Step 4: Re-dispatch missing/failed tests instead of unlocking dependent tasks.**
- [ ] **Step 5: Run the focused browser test and existing related tests.**

### Task 3: Add project runtime verification

**Files:**
- Modify: `bridge_server.js`
- Modify: `auto_bridge_daemon.js`

- [ ] **Step 1: Add path-safe `run.json` loading and validation.**
- [ ] **Step 2: Add `project-verify` with build, Release entry, launch and health checks.**
- [ ] **Step 3: Add persistent `project-start` with PID and log files.**
- [ ] **Step 4: Raise the bridge protocol version and test failure handling.**

### Task 4: Connect UI completion gate and launcher

**Files:**
- Modify: `多Agent协作创建与监控向导.html`

- [ ] **Step 1: Add `projectCompletionState` and a real 100% gate.**
- [ ] **Step 2: Trigger bridge verification when all task/test gates pass.**
- [ ] **Step 3: Show the completion modal once on transition to verified completion.**
- [ ] **Step 4: Add a `project-start` button with log/error display.**
- [ ] **Step 5: Keep a persistent launch button in the workbench.**

### Task 5: Generate project-local Skills

**Files:**
- Modify: `多Agent协作创建与监控向导.html`

- [ ] **Step 1: Add requirements-writing, development-plan and development-delivery Skill text.**
- [ ] **Step 2: Write Skills and README during skeleton creation and editing.**
- [ ] **Step 3: Add Skill paths and reading requirements to task cards, AGENTS.md and Agent prompts.**
- [ ] **Step 4: Protect the Skills directory from Agent modification.**
- [ ] **Step 5: Generate a default `runtime/run.json`.**

### Task 6: Verify

**Files:**
- Test: `tests/wizard-flow.test.js`

- [ ] **Step 1: Run `node --test tests/wizard-flow.test.js`.**
- [ ] **Step 2: Run `node --check bridge_server.js` and `node --check auto_bridge_daemon.js`.**
- [ ] **Step 3: Exercise a temporary project fixture through project-verify success and failure.**
- [ ] **Step 4: Confirm no changes were made under `F:\Desktop\TesileProj`.**
