# CreateTask · MCP stdio 服务（由 CreateTask 自动生成，请勿改名）
# 暴露工具：next_task / get_task / report_status / request_confirm / list_progress
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$root = Split-Path -Parent $PSScriptRoot
if ($env:CREATE_TASK_ROOT) {
  $envRoot = $env:CREATE_TASK_ROOT
  if (Test-Path -LiteralPath (Join-Path $envRoot "Agents")) { $root = $envRoot }
}
$ws = Join-Path (Join-Path (Join-Path $root "Agents") "WorkFolder") ".workspace"
if (-not (Test-Path -LiteralPath $ws)) {
  # 回退：从当前工作目录向上最多 6 层寻找协作骨架（配置里使用相对路径时靠这里定位）
  $cand = (Get-Location).Path
  for ($i = 0; $i -lt 6; $i++) {
    $tryWs = Join-Path (Join-Path (Join-Path $cand "Agents") "WorkFolder") ".workspace"
    if (Test-Path -LiteralPath $tryWs) { $root = $cand; $ws = $tryWs; break }
    $legacy = Join-Path $cand ".workspace"
    if (Test-Path -LiteralPath $legacy) { $root = $cand; $ws = $legacy; break }
    $up = Split-Path -Parent $cand
    if (-not $up -or $up -eq $cand) { break }
    $cand = $up
  }
}
$utf8 = New-Object System.Text.UTF8Encoding($false)
$inS = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$outS = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$outS.AutoFlush = $true
$proto = "2024-11-05"

function EscJson($s) {
  $t = [string]$s
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $t.ToCharArray()) {
    if ($ch -eq [char]34) { [void]$sb.Append('\"') }
    elseif ($ch -eq [char]92) { [void]$sb.Append('\\') }
    elseif ($ch -eq [char]10) { [void]$sb.Append('\n') }
    elseif ($ch -eq [char]13) { [void]$sb.Append('\r') }
    elseif ($ch -eq [char]9) { [void]$sb.Append('\t') }
    elseif ([int]$ch -lt 32) { [void]$sb.Append(('\u{0:x4}' -f [int]$ch)) }
    else { [void]$sb.Append($ch) }
  }
  return ('"' + $sb.ToString() + '"')
}
function ToJson($o) {
  if ($null -eq $o) { return "null" }
  if ($o -is [bool]) { if ($o) { return "true" } else { return "false" } }
  if ($o -is [string]) { return (EscJson $o) }
  if ($o -is [int] -or $o -is [long] -or $o -is [double] -or $o -is [decimal]) { return ([string]$o) }
  if ($o -is [System.Collections.IDictionary]) {
    $parts = @(); foreach ($k in $o.Keys) { $parts += ((EscJson ([string]$k)) + ":" + (ToJson $o[$k])) }
    return ("{" + ($parts -join ",") + "}")
  }
  if ($o -is [pscustomobject]) {
    $parts = @(); foreach ($pr in $o.PSObject.Properties) { $parts += ((EscJson $pr.Name) + ":" + (ToJson $pr.Value)) }
    return ("{" + ($parts -join ",") + "}")
  }
  if (($o -is [System.Collections.IEnumerable]) -and -not ($o -is [string])) {
    $parts = @(); foreach ($x in $o) { $parts += (ToJson $x) }
    return ("[" + ($parts -join ",") + "]")
  }
  return (EscJson ([string]$o))
}
function Send($o) { $outS.WriteLine((ToJson $o)) }
function Now { (Get-Date).ToString("o") }
function P($a, $b) { Join-Path $a $b }
function RJ($p) {
  if (-not (Test-Path -LiteralPath $p)) { return $null }
  try { return (Get-Content -Raw -LiteralPath $p -Encoding UTF8 | ConvertFrom-Json) } catch { return $null }
}
function WJ($p, $o) {
  $d = Split-Path -Parent $p
  if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
  [System.IO.File]::WriteAllText($p, (ToJson $o), $utf8)   # 用内置序列化，规避 ConvertTo-Json 的兼容性问题
}
function ToHash($o) {
  if ($null -eq $o) { return $null }
  if ($o -is [System.Collections.IDictionary]) {
    $h = @{}; foreach ($k in $o.Keys) { $h[[string]$k] = ToHash $o[$k] }; return $h
  }
  if ($o -is [pscustomobject]) {
    $h = @{}; foreach ($pr in $o.PSObject.Properties) { $h[$pr.Name] = ToHash $pr.Value }; return $h
  }
  if (($o -is [System.Collections.IEnumerable]) -and -not ($o -is [string])) {
    $a = @(); foreach ($x in $o) { $a += ,(ToHash $x) }; return $a
  }
  return $o
}
function Wbs { RJ (P $ws "wbs.json") }
function AgentsCfg { RJ (P $ws "agents.json") }
function AssignMap {
  $m = @{}
  $a = AgentsCfg
  if ($a -and $a.assignment) { foreach ($pr in $a.assignment.PSObject.Properties) { $m[[string]$pr.Name] = [string]$pr.Value } }
  return $m
}
function IsTestTask($t) {
  if (-not $t) { return $false }
  return ([string]$t.name -match "测试|验证|回归|检查")
}
function RepairTarget($t) {
  $w = Wbs
  if (-not $w -or -not $t) { return $null }
  $explicit = [string]$t.repairTo
  if ($explicit) {
    foreach ($x in @($w.tasks)) { if ([string]$x.id -eq $explicit) { return $x } }
  }
  $found = $null
  foreach ($x in @($w.tasks)) {
    if ([string]$x.id -eq [string]$t.id) { break }
    if (-not (IsTestTask $x) -and ([string]$x.name -match "开发|编码|实现|设计|修复")) { $found = $x }
  }
  return $found
}
function FailedTestMap {
  $m = @{}
  $rd = P (P $ws "exchange") "results"
  if (-not (Test-Path -LiteralPath $rd)) { return $m }
  Get-ChildItem -LiteralPath $rd -Filter *.md -File -ErrorAction SilentlyContinue | ForEach-Object {
    if ($_.Name -eq "README.md") { return }
    try {
      $txt = Get-Content -Raw -LiteralPath $_.FullName -Encoding UTF8
      $match = [regex]::Match($txt, "结论[：:]\s*(不通过|通过)")
      if ($match.Success -and $match.Groups[1].Value -eq "不通过") { $m[$_.BaseName] = $true }
    } catch {}
  }
  return $m
}
function DoneSet {
  $d = @{}
  $reopened = @{}
  $sd = P $ws "state"
  $td = P $sd "task"
  if (Test-Path -LiteralPath $td) {
    Get-ChildItem -LiteralPath $td -Filter *.json -File -ErrorAction SilentlyContinue | ForEach-Object {
      $s = RJ $_.FullName
      $id = [string]$s.taskId
      if (-not $id) { $id = $_.BaseName }
      if ($s -and $s.reopenedAt -and ([string]$s.status -ne "done")) {
        $reopened[$id] = $true
      } elseif ($s -and ([string]$s.status -eq "done")) {
        $d[$id] = $true
      }
    }
  }
  if (Test-Path -LiteralPath $sd) {
    Get-ChildItem -LiteralPath $sd -Filter *.json -File -ErrorAction SilentlyContinue | ForEach-Object {
      $s = RJ $_.FullName
      if ($s -and $s.taskStates) { foreach ($pr in $s.taskStates.PSObject.Properties) { if ([string]$pr.Value -eq "done" -and -not $reopened.ContainsKey([string]$pr.Name)) { $d[[string]$pr.Name] = $true } } }
    }
  }
  return $d
}
function TaskDetailFor($id) {
  return ToHash (RJ (P (P (P $ws "state") "task") ($id + ".json")))
}
function LeaseActive($td, $agent) {
  if (-not $td -or -not $td["claimedBy"]) { return $false }
  $until = [DateTime]::MinValue; try { $until = [DateTime]::Parse([string]$td["leaseUntil"]) } catch {}
  if ($until -le (Get-Date)) { return $false }
  return ($agent -ne [string]$td["claimedBy"])
}
function ClaimTask($t, $agent) {
  $id = [string]$t.id
  $td = TaskDetailFor $id
  if (-not $td) { $td = @{} }
  $owner = $agent
  if (-not $owner) { $owner = "anonymous" }
  $now = Now
  $td["taskId"] = $id
  $td["agent"] = $owner
  $td["status"] = "dispatched"
  $td["claimedBy"] = $owner
  $td["leaseUntil"] = (Get-Date).AddMinutes(10).ToString("o")
  if (-not $td["startedAt"]) { $td["startedAt"] = $now }
  $td["dispatchedAt"] = $now
  $td["updatedAt"] = $now
  WJ (P (P (P $ws "state") "task") ($id + ".json")) $td
}
function ActiveClaimTask($agent) {
  if (-not $agent) { return $null }
  $w = Wbs
  if (-not $w) { return $null }
  foreach ($t in @($w.tasks)) {
    $td = TaskDetailFor ([string]$t.id)
    if (-not $td -or [string]$td["claimedBy"] -ne [string]$agent) { continue }
    $until = [DateTime]::MinValue; try { $until = [DateTime]::Parse([string]$td["leaseUntil"]) } catch {}
    if ($until -gt (Get-Date)) { return $t }
  }
  return $null
}
function ReadyList($agent) {
  $w = Wbs
  if (-not $w) { return @() }
  $done = DoneSet
  $failed = FailedTestMap
  $assign = AssignMap
  $res = @()
  foreach ($t in @($w.tasks)) {
    $id = [string]$t.id
    if ($done.ContainsKey($id)) { continue }
    if ($agent -and $assign.ContainsKey($id) -and [string]$assign[$id] -ne [string]$agent) { continue }
    $td = TaskDetailFor $id
    if ($td) {
      $status = [string]$td["status"]
      if ($status -eq "blocked" -or $status -eq "need_confirm") { continue }
      if (LeaseActive $td $agent) { continue }
      if (($status -eq "dispatched" -or $status -eq "working") -and -not $td["reopenedAt"]) {
        $until = [DateTime]::MinValue; try { $until = [DateTime]::Parse([string]$td["leaseUntil"]) } catch {}
        if (-not $td["claimedBy"] -or $until -gt (Get-Date)) { continue }
      }
    }
    $ok = $true
    foreach ($dep in @($t.deps)) { $k = [string]$dep; if ($k -and -not $done.ContainsKey($k)) { $ok = $false; break } }
    if ($ok -and $failed.Count -gt 0) {
      $allowed = $false
      foreach ($failedId in @($failed.Keys)) {
        if ($id -eq [string]$failedId) { $allowed = $true; break }
        $ft = $null
        foreach ($x in @($w.tasks)) { if ([string]$x.id -eq [string]$failedId) { $ft = $x; break } }
        $target = RepairTarget $ft
        if ($target -and $id -eq [string]$target.id) { $allowed = $true; break }
      }
      if (-not $allowed) { $ok = $false }
    }
    if ($ok) { $res += ,$t }
  }
  return $res
}
function CardText($t) {
  $id = [string]$t.id
  $card = P (P (P $ws "exchange") "inbox") ($id + ".md")
  $td = ToHash (RJ (P (P (P $ws "state") "task") ($id + ".json")))
  $repairLines = @()
  if ($td -and $td["repairCycle"] -and $td["repairFor"]) {
    $repairLines += ("- 回流修复（第 " + [string]$td["repairCycle"] + " 轮）：先读取 .workspace/exchange/results/" + [string]$td["repairFor"] + ".md，针对失败原因修复；完成后报告本任务 done，向导会自动重测 " + [string]$td["repairFor"])
  } elseif ($td -and $td["retestCycle"] -and $td["repairFor"]) {
    $repairLines += ("- 自动重测（第 " + [string]$td["retestCycle"] + " 轮）：开发任务 " + [string]$td["repairFor"] + " 已修复；完整复测并把通过/不通过写入 exchange/results/" + $id + ".md，测试执行完成后无论通过与否都报告本任务 done")
  }
  if (Test-Path -LiteralPath $card) {
    $old = Get-Content -Raw -LiteralPath $card -Encoding UTF8
    if ($repairLines.Count -gt 0 -and $old -notmatch "回流修复|自动重测") { $old = $old + [Environment]::NewLine + [Environment]::NewLine + ($repairLines -join [Environment]::NewLine) }
    return $old
  }
  $m = AssignMap
  $aid = ""
  if ($m.ContainsKey($id)) { $aid = $m[$id] }
  $deps =(@($t.deps) | ForEach-Object { [string]$_ } | Where-Object { $_ }) -join ","
  if (-not $deps) { $deps = "无" }
  $L = @()
  $L += "# 任务单"
  $L += ("- 任务ID：" + $id)
  $L += ("- 任务名称：" + [string]$t.name)
  $L += ("- 内容说明：" + [string]$t.desc)
  $L += ("- 依赖任务：" + $deps)
  $L += ("- 验收标准：" + [string]$t.accept)
  $L += ("- 测试方法：" + [string]$t.testMethod)
  $L += $repairLines
  $L += ("- 负责Agent：" + $aid)
  $L += "- 执行要求：全自动完成，不询问常规问题；在 ProjectSource/ 建分支 feat/<任务ID> 工作；完成后写 .workspace/exchange/handoff/<任务ID>.md，并调用 report_status(status=done)"
  return ($L -join [Environment]::NewLine)
}
function NextTaskText($agent) {
  $mutex = $null
  $locked = $false
  try {
    $mutex = [System.Threading.Mutex]::new($false, "Global\CreateTaskClaim")
    try { $locked = $mutex.WaitOne(5000) } catch [System.Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { return "任务领取队列繁忙，请稍后再次调用 next_task；不要并行重复领取。" }
    $active = ActiveClaimTask $agent
    if ($active) {
      return ("你当前已持有任务 " + [string]$active.id + " 的租约，完成并 report_status(done) 后才能领取下一任务。" + [Environment]::NewLine + [Environment]::NewLine + (CardText $active))
    }
    $list = @(ReadyList $agent)
    if (-not $list -or $list.Count -eq 0) {
      $failed = FailedTestMap
      if ($failed.Count -gt 0) {
        return ("测试未通过（" + (($failed.Keys | Sort-Object) -join "、") + "），后续任务已阻塞。系统会回流到对应开发任务修复并自动重测；请等待修复任务，或查看 exchange/results 中的失败报告。")
      }
      return "当前没有分配给你的、依赖已就绪的任务（可能都在执行中或已全部完成）。可调用 list_progress 查看整体进度。"
    }
    $t = $list[0]
    ClaimTask $t $agent
    $head = ("已为你领取任务 " + [string]$t.id + "（10 分钟租约）。完成后请调用 report_status（status=done）；随后可继续调用 next_task(agent='" + $agent + "')。" + [Environment]::NewLine + [Environment]::NewLine)
    return ($head + (CardText $t))
  } finally {
    if ($locked -and $mutex) { try { $mutex.ReleaseMutex() } catch {} }
    if ($mutex) { $mutex.Dispose() }
  }
}
function GetTaskText($id) {
  $w = Wbs
  $found = $null
  if ($w) { foreach ($x in @($w.tasks)) { if ([string]$x.id -eq $id) { $found = $x; break } } }
  if (-not $found) { return ("未找到任务 " + $id) }
  return (CardText $found)
}
function TestResultPass($taskId) {
  $rp = P (P (P $ws "exchange") "results") ($taskId + ".md")
  if (-not (Test-Path -LiteralPath $rp)) { return $false }
  $txt = Get-Content -Raw -LiteralPath $rp -Encoding UTF8
  $num = {
    param($pattern)
    $m = [regex]::Match($txt, $pattern)
    if ($m.Success) { return [int]$m.Groups[1].Value }
    return -1
  }
  $total = & $num '(?m)^\s*[-*]?\s*(?:总用例数|总数|用例总数)\s*[：:]\s*(\d+)'
  $passed = & $num '(?m)^\s*[-*]?\s*(?:通过数|通过)\s*[：:]\s*(\d+)'
  $failed = & $num '(?m)^\s*[-*]?\s*(?:失败数|失败)\s*[：:]\s*(\d+)'
  $skipped = & $num '(?m)^\s*[-*]?\s*(?:跳过数|跳过|未执行)\s*[：:]\s*(\d+)'
  $conclusion = [regex]::Match($txt, '结论\s*[：:]\s*(通过|不通过)')
  return ($total -gt 0 -and $passed -eq $total -and $failed -eq 0 -and $skipped -eq 0 -and $conclusion.Success -and $conclusion.Groups[1].Value -eq '通过')
}
function ReportStatus($aid, $taskId, $status, $log, $note) {
  if (-not $aid) { return "参数 agent 不能为空" }
  if (-not $taskId) { return "参数 taskId 不能为空" }
  if (@("working","done","blocked") -notcontains $status) { return "status 仅支持 working / done / blocked" }
  if ($status -eq "done") {
    $wcheck = Wbs
    $task = $null
    if ($wcheck) { foreach ($x in @($wcheck.tasks)) { if ([string]$x.id -eq $taskId) { $task = $x; break } } }
    if (-not $task) { return ("未找到任务 " + $taskId + "，不能标记 done") }
    $taskName = [string]$task.name
    $isTest = $taskName -match '测试|验证|回归|检查|集成联调'
    if ($isTest -and -not (TestResultPass $taskId)) {
      return ("拒绝标记 " + $taskId + " done：测试结果单缺失或未达到 0失败、0跳过、100%通过。请继续测试或回流修复，不得跳转。")
    }
    $handoffPath = P (P (P $ws "exchange") "handoff") ($taskId + ".md")
    if (-not $isTest -and -not (Test-Path -LiteralPath $handoffPath)) {
      return ("拒绝标记 " + $taskId + " done：缺少 exchange/handoff/" + $taskId + ".md。完成交接后才能标记 done。")
    }
  }
  $sp = P (P $ws "state") ($aid + ".json")
  $obj = ToHash (RJ $sp)
  if (-not $obj) { $obj = @{} }
  if (-not ($obj["taskStates"] -is [System.Collections.IDictionary])) { $obj["taskStates"] = @{} }
  $obj["taskStates"][$taskId] = $status
  $obj["updatedAt"] = Now
  if ($status -eq "working") {
    $obj["status"] = "working"
    $obj["currentTask"] = $taskId
  } elseif ($status -eq "blocked") {
    $obj["status"] = "blocked"
    $obj["currentTask"] = $taskId
  } else {
    $obj["currentTask"] = ""
    $m = AssignMap; $w = Wbs; $done = DoneSet; $done[$taskId] = $true
    $more = $false
    if ($w) { foreach ($t in @($w.tasks)) { $tid = [string]$t.id; if ($m.ContainsKey($tid) -and $m[$tid] -eq $aid -and -not $done.ContainsKey($tid)) { $more = $true; break } } }
    if ($more) { $obj["status"] = "working" } else { $obj["status"] = "done" }
  }
  if ($obj["log"] -is [System.Collections.IDictionary]) {
    $lg = $obj["log"]
    if ($status -eq "done") {
      $dn = @()
      if (($lg["done"] -is [System.Collections.IEnumerable]) -and -not ($lg["done"] -is [string])) { $dn = @($lg["done"]) }
      $dn += $taskId
      $lg["done"] = $dn
      $lg["current"] = ""
      $obj["log"] = $lg
    }
  }
  if ($log) {
    $ml = @()
    if (($obj["mcpLog"] -is [System.Collections.IEnumerable]) -and -not ($obj["mcpLog"] -is [string])) { $ml = @($obj["mcpLog"]) }
    $ml += ((Now) + " " + $log)
    if ($ml.Count -gt 60) { $ml = $ml[($ml.Count - 60)..($ml.Count - 1)] }
    $obj["mcpLog"] = $ml
  }
  WJ $sp $obj
  $tf = P (P (P $ws "state") "task") ($taskId + ".json")
  $td = ToHash (RJ $tf)
  if (-not $td) { $td = @{} }
  $td["taskId"] = $taskId; $td["agent"] = $aid; $td["status"] = $status; $td["updatedAt"] = Now
  if ($status -eq "working" -and -not $td["startedAt"]) { $td["startedAt"] = Now }
  if ($status -eq "done") { $td["finishedAt"] = Now }
  if ($status -eq "working") {
    $td["claimedBy"] = $aid
    $td["leaseUntil"] = (Get-Date).AddMinutes(10).ToString("o")
  } else {
    $td["claimedBy"] = ""
    $td["leaseUntil"] = ""
  }
  if ($note) { $td["note"] = $note }
  WJ $tf $td
  $failedNow = FailedTestMap
  if ($failedNow.ContainsKey($taskId)) {
    $target = $null
    $w = Wbs
    foreach ($x in @($w.tasks)) { if ([string]$x.id -eq $taskId) { $target = RepairTarget $x; break } }
    $targetId = "未配置 repairTo"
    if ($target) { $targetId = [string]$target.id }
    return ("已登记：" + $taskId + " = " + $status + "（agent=" + $aid + "）。测试结论不通过，后续任务已阻塞；请回流到 " + $targetId + " 修复并重测，直到结果单结论为通过。")
  }
  $next = @(ReadyList)
  $nx = "无"
  if ($next.Count -gt 0) { $nx = [string]$next[0].id }
  return ("已登记：" + $taskId + " = " + $status + "（agent=" + $aid + "）。下一个可领取：" + $nx)
}
function RequestConfirm($aid, $taskId, $question, $options, $reason, $impact) {
  if (-not $aid) { return "参数 agent 不能为空" }
  $sp = P (P $ws "state") ($aid + ".json")
  $obj = ToHash (RJ $sp)
  if (-not $obj) { $obj = @{} }
  if (-not ($obj["taskStates"] -is [System.Collections.IDictionary])) { $obj["taskStates"] = @{} }
  if ($taskId) { $obj["taskStates"][$taskId] = "need_confirm"; $obj["currentTask"] = $taskId }
  $obj["status"] = "need_confirm"
  # 旧项目维护：如果 Agent 已写好修改对比表，就把它挂到 needsConfirm，工作台直接弹左右对比确认
  $diffRel = ""
  if ($taskId) {
    if (Test-Path -LiteralPath (P (P $ws "maintenance") ($taskId + ".diff.json"))) { $diffRel = "maintenance/" + $taskId + ".diff.json" }
    elseif (Test-Path -LiteralPath (P (P $ws "tmp") ($taskId + ".diff.json"))) { $diffRel = "tmp/" + $taskId + ".diff.json" }
  }
  $nc = @{ taskId = $taskId; agent = $aid; question = $question; options = @($options); reason = $reason; impact = $impact; at = (Now) }
  if ($diffRel) { $nc["diffJson"] = $diffRel }
  $obj["needsConfirm"] = $nc
  $obj["updatedAt"] = Now
  WJ $sp $obj
  if ($taskId) {
    $tf = P (P (P $ws "state") "task") ($taskId + ".json")
    $td = ToHash (RJ $tf)
    if (-not $td) { $td = @{} }
    $td["taskId"] = $taskId; $td["agent"] = $aid; $td["status"] = "blocked"
    $td["claimedBy"] = ""; $td["leaseUntil"] = ""
    $td["note"] = ("等待人工确认：" + $question); $td["updatedAt"] = Now
    WJ $tf $td
  }
  $isMaint = $false
  $cfg = RJ (P $ws "config.json")
  if ($cfg -and [string]$cfg.projectType -eq "maintain") { $isMaint = $true }
  if ($isMaint -and $taskId -and -not $diffRel) {
    return ("已提交人工确认请求，但旧项目维护必须先出修改对比表：请把左右对比写入 .workspace/maintenance/" + $taskId + ".diff.json（items: file/before/after/note），再调用一次 request_confirm。人工逐项确认通过前不得改源文件。")
  }
  return "已提交人工确认请求（工作台会闪烁弹窗）。等待确认结果后再继续，不要自行推进该任务。"
}
function ProgressText {
  $w = Wbs
  if (-not $w) { return "未找到 wbs.json，请确认项目骨架已生成。" }
  $m = AssignMap; $done = DoneSet; $failed = FailedTestMap
  $tdir = P (P $ws "state") "task"
  $L = @()
  $L += "项目任务进度："
  foreach ($t in @($w.tasks)) {
    $id = [string]$t.id
    $st = "idle"
    if ($done.ContainsKey($id)) { $st = "done" }
    else {
      $tr = RJ (P $tdir ($id + ".json"))
      if ($tr -and $tr.status) { $st = [string]$tr.status }
    }
    if ($failed.ContainsKey($id)) { $st = "测试不通过（已阻塞后续任务）" }
    $owner = ""
    if ($m.ContainsKey($id)) { $owner = $m[$id] }
    $L += ("- " + $id + " " + [string]$t.name + " | 负责：" + $owner + " | 状态：" + $st)
  }
  return ($L -join [Environment]::NewLine)
}
function ToolDefs {
  $arr = @()
  $arr += @{ name = "next_task"; description = "领取下一个分配给你、依赖已就绪且未被其他 Agent 锁定的任务卡；会写入 10 分钟任务租约，防止重复领取。"; inputSchema = @{ type = "object"; properties = @{ agent = @{ type = "string"; description = "你的 Agent id，如 claude / codex / codebuddy" } }; required = @("agent") } }
  $arr += @{ name = "get_task"; description = "按任务ID读取任务卡全文。"; inputSchema = @{ type = "object"; properties = @{ taskId = @{ type = "string"; description = "任务ID，如 T1" } }; required = @("taskId") } }
  $arr += @{ name = "report_status"; description = "上报任务状态：working=开始/进行中，done=任务真实完成。普通任务必须有交接单；测试任务必须有结果单且0失败、0跳过、通过率100%、结论通过，否则拒绝done；blocked=卡住。"; inputSchema = @{ type = "object"; properties = @{ taskId = @{ type = "string" }; agent = @{ type = "string"; description = "你的 Agent id" }; status = @{ type = "string"; enum = @("working","done","blocked") }; log = @{ type = "string"; description = "可选：一句话进展说明" }; note = @{ type = "string" } }; required = @("taskId","agent","status") } }
  $arr += @{ name = "request_confirm"; description = "仅当遇到不可逆/高风险操作或需求歧义时调用，工作台会弹出闪烁确认窗。旧项目维护的代码修改必须先写 .workspace/maintenance/<taskId>.diff.json（左右对比：items[].file/before/after/note）再调用本工具，人工逐项确认通过前不得改源文件。"; inputSchema = @{ type = "object"; properties = @{ taskId = @{ type = "string" }; agent = @{ type = "string" }; question = @{ type = "string"; description = "需要用户确认的问题" }; options = @{ type = "array"; items = @{ type = "string" }; description = "可选项" }; reason = @{ type = "string" }; impact = @{ type = "string" }; diffJson = @{ type = "string"; description = "旧项目维护对比表路径，如 maintenance/T3.diff.json（已按约定写入可省略）" } }; required = @("agent","question") } }
  $arr += @{ name = "list_progress"; description = "查看全部任务、负责人与当前状态。"; inputSchema = @{ type = "object"; properties = @{}; additionalProperties = $false } }
  return ,$arr
}
function ResourceDefs {
  return ,@(
    @{ uri = "createtask://agents-md"; name = "Agents 协作规范"; description = "Agents/WorkFolder/AGENTS.md"; mimeType = "text/markdown" },
    @{ uri = "createtask://agent-prompt"; name = "Agent 上岗提示词"; description = "Agents/WorkFolder/AGENT_PROMPT.md"; mimeType = "text/markdown" }
  )
}
function ReadResource($uri) {
  $wf = P (Join-Path $root "Agents") "WorkFolder"
  $p = $null
  if ($uri -eq "createtask://agents-md") { $p = P $wf "AGENTS.md" }
  elseif ($uri -eq "createtask://agent-prompt") { $p = P $wf "AGENT_PROMPT.md" }
  if (-not $p -or -not (Test-Path -LiteralPath $p)) { return $null }
  $txt = Get-Content -Raw -LiteralPath $p -Encoding UTF8
  return @{ contents = @(@{ uri = $uri; mimeType = "text/markdown"; text = $txt }) }
}

while ($true) {
  $line = $inS.ReadLine()
  if ($null -eq $line) { break }
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $msg = $null
  try { $msg = $line | ConvertFrom-Json } catch { continue }
  if (-not $msg) { continue }
  $id = $msg.id
  $method = [string]$msg.method
  if (-not $method) { continue }
  try {
    if ($method -eq "initialize") {
      if ($msg.params -and $msg.params.protocolVersion) { $proto = [string]$msg.params.protocolVersion }
      Send (@{ jsonrpc = "2.0"; id = $id; result = @{ protocolVersion = $proto; capabilities = @{ tools = @{}; resources = @{} }; serverInfo = @{ name = "createtask"; version = "1.0.0" } } })
    }
    elseif ($method -eq "notifications/initialized") { }
    elseif ($method -eq "ping") { Send (@{ jsonrpc = "2.0"; id = $id; result = @{} }) }
    elseif ($method -eq "tools/list") { Send (@{ jsonrpc = "2.0"; id = $id; result = @{ tools = (ToolDefs) } }) }
    elseif ($method -eq "tools/call") {
      $name = [string]$msg.params.name
      $arg = $msg.params.arguments
      $text = ""
      $isErr = $false
      try {
        if ($name -eq "next_task") { $text = NextTaskText ([string]$arg.agent) }
        elseif ($name -eq "get_task") { $text = GetTaskText ([string]$arg.taskId) }
        elseif ($name -eq "report_status") { $text = ReportStatus ([string]$arg.agent) ([string]$arg.taskId) ([string]$arg.status) ([string]$arg.log) ([string]$arg.note) }
        elseif ($name -eq "request_confirm") { $text = RequestConfirm ([string]$arg.agent) ([string]$arg.taskId) ([string]$arg.question) (@($arg.options)) ([string]$arg.reason) ([string]$arg.impact) }
        elseif ($name -eq "list_progress") { $text = ProgressText }
        else { $text = ("未知工具：" + $name); $isErr = $true }
      } catch { $text = ("工具执行失败：" + $_.Exception.Message); $isErr = $true }
      Send (@{ jsonrpc = "2.0"; id = $id; result = @{ content = @(@{ type = "text"; text = $text }); isError = $isErr } })
    }
    elseif ($method -eq "resources/list") { Send (@{ jsonrpc = "2.0"; id = $id; result = @{ resources = (ResourceDefs) } }) }
    elseif ($method -eq "resources/read") {
      $r = ReadResource ([string]$msg.params.uri)
      if ($r) { Send (@{ jsonrpc = "2.0"; id = $id; result = $r }) }
      else { Send (@{ jsonrpc = "2.0"; id = $id; error = @{ code = -32602; message = "resource not found" } }) }
    }
    elseif ($method -eq "prompts/list") { Send (@{ jsonrpc = "2.0"; id = $id; result = @{ prompts = @() } }) }
    elseif ($method -eq "logging/setLevel") { Send (@{ jsonrpc = "2.0"; id = $id; result = @{} }) }
    else {
      if ($null -ne $id) { Send (@{ jsonrpc = "2.0"; id = $id; error = @{ code = -32601; message = ("method not found: " + $method) } }) }
    }
  } catch {
    if ($null -ne $id) { Send (@{ jsonrpc = "2.0"; id = $id; error = @{ code = -32603; message = $_.Exception.Message } }) }
  }
}
