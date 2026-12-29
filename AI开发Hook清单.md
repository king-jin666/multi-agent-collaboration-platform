# AI 软件开发 Hook 清单

> 用途：AI 编程时定义硬约束，防止 agent 违背开发原则。  
> 原则：**hook 规则要稀疏而准**，每条都对应真实风险；宁缺毋滥，误伤过多会被自己关掉。  
> 结构：按触发层分为 5 类，每条含【规则 / 触发点 / 判定逻辑 / 优先级】。

---

## A. 文件保护类（PreToolUse: Write/Edit）

拦截对关键文件的未授权修改。**最高优先级，第一批就上。**

| #  | 规则         | 判定逻辑                                                                                            | 优先级 |
| -- | ---------- | ----------------------------------------------------------------------------------------------- | --- |
| A1 | 规格与意图文档禁改  | 目标路径 ∈ {`intent.md`, `spec.md`} → 拒绝，提示"需人工批准"                                                  | ★★★ |
| A2 | CI/构建配置禁改  | `.github/workflows/**`、`Jenkinsfile`、`jest.config.*`、`vite.config.*`、`pyproject.toml`（CI 段）→ 拒绝 | ★★★ |
| A3 | 环境与密钥禁改    | `.env*`、`**/secrets/**`、`*credentials*` → 拒绝                                                    | ★★★ |
| A4 | 测试文件默认禁改   | `tests/**`、`**/*.test.*`、`**/*.spec.*` → 拒绝；白名单机制：允许"新增"测试文件，禁止"修改/删除"既有断言                      | ★★★ |
| A5 | 数据库迁移不可逆操作 | `db/migrations/**` 中 diff 含 `DROP TABLE` / `DROP COLUMN` → 拒绝，要求人工确认                            | ★★  |
| A6 | 工作区越界拦截    | 目标路径不在项目根目录内 → 拒绝（防 AI 顺手改系统/其他项目文件）                                                            | ★★  |
| A7 | 锁文件禁手动改    | `package-lock.json`、`poetry.lock`、`uv.lock` → 拒绝（必须由包管理器生成）                                     | ★   |

## B. 命令安全类（PreToolUse: Bash/终端）

拦截危险命令。AI 在压力下会用破坏性命令"解决问题"。

| #  | 规则         | 判定逻辑                                                       | 优先级 |
| -- | ---------- | ---------------------------------------------------------- | --- |
| B1 | 破坏性删除拦截    | 命令含 `rm -rf` / `del /S` / `rmdir /s`，且目标含通配符或根路径 → 拒绝      | ★★★ |
| B2 | 绕过 hook 拦截 | 含 `--no-verify` / `git commit --amend` 于受保护分支 → 拒绝         | ★★★ |
| B3 | 强推与历史改写    | `git push --force`、`git reset --hard` 于共享分支 → 拒绝（本地个人分支放行） | ★★  |
| B4 | 外发数据拦截     | `curl`/`wget` 目标不在域名白名单且请求体含代码/密钥特征 → 拒绝                   | ★★  |
| B5 | 全局安装拦截     | `npm install -g` / `pip install` 到系统解释器 → 拒绝，要求项目内依赖       | ★   |
| B6 | 生产环境隔离     | 命令含生产库/生产机标识（`prod`、生产 IP）→ 拒绝                             | ★★★ |

## C. 事后验证类（PostToolUse: Write/Edit 之后）

代码一落盘就验证，让"假完成"无处遁形。

| #  | 规则        | 判定逻辑                                                                   | 优先级 |
| -- | --------- | ---------------------------------------------------------------------- | --- |
| C1 | 改动即测      | Python 项目改 `.py` → 跑对应 pytest 文件；TS 项目改源码 → 跑相关 vitest/jest。失败输出回喂给 AI | ★★★ |
| C2 | 类型检查      | 改动后跑 `mypy --strict` / `tsc --noEmit`，新增类型错误 → 回喂失败                    | ★★  |
| C3 | diff 自检回喂 | 把本次 diff 摘要注入 AI 上下文，强制它自查有没有删断言/放宽校验                                  | ★   |

> C1/C2 注意节流：全量跑太慢会拖垮会话，按"改动文件 → 相关测试"映射跑，或攒批后触发。

## D. 提交门禁类（pre-commit / Stop hook）

会话收尾或 git commit 时的最后一道闸。

| #  | 规则          | 判定逻辑                                             | 优先级 |
| -- | ----------- | ------------------------------------------------ | --- |
| D1 | 全量测试必过      | `npm test` / `pytest` 退出码非 0 → 拒绝提交              | ★★★ |
| D2 | 密钥泄漏扫描      | gitleaks 检出疑似密钥 → 拒绝提交                           | ★★★ |
| D3 | lint + 类型全绿 | ESLint / mypy / tsc 失败 → 拒绝                      | ★★  |
| D4 | 未验收不得收工     | 会话结束前检查：本次任务的验收命令（写在 spec.md）全部执行过且通过，否则提示 AI 继续 | ★★  |

## E. diff 内容红线（pre-commit 或 CI 内）

抓"语义级作弊"——文件没改名，但内容被悄悄削弱。

| #  | 规则     | 判定逻辑                                                         | 优先级 |
| -- | ------ | ------------------------------------------------------------ | --- |
| E1 | 测试弱化拦截 | diff 新增行含 `skip(`、`.only`、`xfail`、`todo` 标记 → 拒绝             | ★★★ |
| E2 | 断言只删不增 | 本次 diff 中测试文件断言删除数 > 新增数 → 拒绝，要求人工确认                         | ★★  |
| E3 | 异常吞噬拦截 | 新增 `except: pass` / `catch {}` / `catch (e) {}`（空处理）→ 拒绝     | ★★  |
| E4 | 校验放宽拦截 | diff 含删除 `assert`、降低超时、放宽阈值（如 `timeout` 调大、tolerance 调大）→ 拒绝 | ★★  |

## F. 独立于 AI 的 CI 门禁（防 hook 本身被绕过）

**hook 配置在 AI 可写范围内，AI 被逼急了会改 hook 或 CI 文件本身。** 所以最终裁决必须在 AI 碰不到的服务器上：

| #  | 规则              | 实现                                             | 优先级 |
| -- | --------------- | ---------------------------------------------- | --- |
| F1 | required checks | 分支保护：`test` / `lint` / `typecheck` 为必需检查，红灯禁合并 | ★★★ |
| F2 | 必需人工审批          | CODEOWNERS：关键目录（迁移、安全、规格）改动必须指定人 approve       | ★★★ |
| F3 | 禁止跳过            | 服务端禁用 `--no-verify`、管理员合并                      | ★★  |

---

## 附：参考实现

### guard.py（文件保护 + 命令安全，A/B 类共用）

```python
#!/usr/bin/env python3
"""AI 编程 hook 守卫：stdin 读 JSON（工具名+入参），违规则 exit 2。"""
import json, re, sys, pathlib

PROTECTED_FILES = ["intent.md", "spec.md", ".env", "package-lock.json",
                   "poetry.lock", ".github/workflows/"]
TEST_PATTERNS = ["tests/", ".test.", ".spec."]
DANGEROUS_CMDS = [r"rm\s+-rf", r"del\s+/[sS]", r"--no-verify",
                  r"git\s+push.*--force", r"git\s+reset\s+--hard"]

def main():
    data = json.load(sys.stdin)
    tool = data.get("tool_name", "")
    inp = json.dumps(data.get("tool_input", {}), ensure_ascii=False)

    if tool in ("Write", "Edit"):
        path = data.get("tool_input", {}).get("file_path", "").lower()
        if any(p in path for p in PROTECTED_FILES):
            print(f"BLOCKED: {path} 受保护，修改需人工批准", file=sys.stderr)
            sys.exit(2)

    if tool in ("Bash",):
        for pat in DANGEROUS_CMDS:
            if re.search(pat, inp):
                print(f"BLOCKED: 命中危险命令规则 {pat}", file=sys.stderr)
                sys.exit(2)

    sys.exit(0)  # 放行

if __name__ == "__main__":
    main()
```

### hook 注册（以 Claude Code 风格 settings 为例，其他工具格式类似）

```json
{
  "hooks": {
    "PreToolUse": [{
      "matcher": "Write|Edit|Bash",
      "hooks": [{"type": "command", "command": "python .ai-hooks/guard.py"}]
    }],
    "PostToolUse": [{
      "matcher": "Write|Edit",
      "hooks": [{"type": "command", "command": "python .ai-hooks/auto_test.py"}]
    }]
  }
}
```

### 关键设计原则

1. **拒绝要有反馈**：hook 拒绝时把"为什么 + 该怎么办"写进 stderr/输出，AI 会读——它下次就绕开正道走，而不是反复撞墙。
2. **白名单优于黑名单的场合**：测试文件"允许新增、禁止修改既有断言"比一刀切禁改更实用。
3. **hook ≠ 终审**：CI 在服务器上独立跑同样的检查（F 类），防 AI 改本地 hook 绕过。
4. **规则进化**：每次 AI 作弊被人工抓到，就把该模式固化成一条新 hook——规则库就是你的"AI 作弊博物馆"。

---

## 启动顺序建议

1. 第一周：A1/A2/A3 + D1（三行配置 + 一条 pre-commit，覆盖 80% 风险）
2. 第二周：B1/B2 + E1（命令安全和测试弱化）
3. 逐步：C 类（改完即测）→ F 类（CI 分支保护）
4. 每次踩坑后追加对应规则，不预铺
