/*
 * bridge_server.js — CreateTask 本地 HTTP+SSE 桥接服务（v10）
 * 零 npm 依赖，仅用 Node 内置模块；只绑定 127.0.0.1，不对外网暴露。
 *
 * v6 重点（真实完成门禁 + CLI 无人值守对接）：
 *   - 直接解析 npm shim / Cursor 启动器，用 node + JS 入口启动，绕开会自更新、
 *     正在改写自身的 .cmd/.ps1 启动器（cursor-agent 在自动更新期间会解析失败）。
 *   - 每个 CLI 做健康探测（--version），/health、/detect 返回 cliOk/cliVersion/cliError，
 *     页面据此选择 CLI 或自动回退 GUI，不再把"装了一个坏启动器"当成可用 CLI。
 *   - 强制 workDir：所有 chat/decompose/execute 调用必须带项目根绝对路径，
 *     避免 Agent 在桥接服务目录（CreateTask）里读不到 AGENTS.md、改错仓库。
 *   - /resolve：按项目文件夹名自动在桌面/文档/盘符常见位置找到项目根，免手工填写路径。
 *   - Windows 执行任务由 windows_job.js 限制并回收整组子进程。
 *   - grok 用 --prompt-file 传递长提示词，避免 Windows 命令行长度/引号问题。
 *   - project-verify/project-start 执行受控构建、Release 和启动验证。
 *
 * 端点：
 *   GET  /health            健康检查，返回 {ok, server, version, ts, detected}
 *   GET  /detect            同步检测本机 Agent（CLI / GUI）及 CLI 健康状态
 *   GET  /resolve?name=xxx  按文件夹名解析项目根绝对路径
 *   POST /call              {id,agent,mode,prompt,timeoutSec,workDir|root} -> {id,ok,...}
 *                           mode: detect | chat | decompose | execute | open | setup |
 *                                 project-verify | project-start
 *   GET  /stream            SSE 推送 call 生命周期事件（started/done/error）与心跳
 */
const http = require('http');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const HOST = '127.0.0.1';
const PORT = 8765;
const VERSION = 10;
const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

/* 说明：历史的一次性 T1 构建钩子已移除。
   _build_t1_commit.js 顶部的 autoRunIfFlagged() 会在每次 require 时同步跑一次 git 构建，
   而 _pending_t1_build 标记一直没被清除，之前每个 /health 都会同步执行并抛错（拖慢健康检查）。 */

/* ---------- 路径与 CLI 解析 ---------- */
let pathDirsCache = null;
function winPathDirs() {
  if (pathDirsCache) return pathDirsCache;
  const out = (process.env.PATH || '').split(';').filter(Boolean);
  const extra = [
    path.join(process.env.APPDATA || '', 'npm'),
    path.join(LOCAL, 'Microsoft', 'WinGet', 'Links'),
    path.join(os.homedir(), '.local', 'bin'),
    path.join(os.homedir(), '.cursor', 'bin'),
    path.join(LOCAL, 'cursor-agent'),
    'C:\\Program Files\\nodejs',
    'D:\\Program Files\\nodejs'
  ];
  for (const d of extra) if (d && !out.some(x => x.toLowerCase() === d.toLowerCase())) out.push(d);
  pathDirsCache = out;
  return out;
}

/* CLI 路径查找缓存：/health 每 2~5 秒被调用一次，没必要每次都把整个 PATH 扫一遍 */
const cliLookupCache = new Map();   // name -> { path, at }
const CLI_LOOKUP_TTL = 60 * 1000;
function findCli(name) {
  if (!name) return null;
  if (path.isAbsolute(name)) {
    try { return fs.existsSync(name) ? name : null; } catch (e) { return null; }
  }
  const cached = cliLookupCache.get(name);
  if (cached && Date.now() - cached.at < CLI_LOOKUP_TTL) return cached.path;
  let found = null;
  for (const d of winPathDirs()) {
    for (const ext of ['.exe', '.cmd', '.bat', '']) {
      const p = path.join(d, name + ext);
      try { if (fs.existsSync(p) && fs.statSync(p).isFile()) { found = p; break; } } catch (e) { /* ignore */ }
    }
    if (found) break;
  }
  cliLookupCache.set(name, { path: found, at: Date.now() });
  return found;
}

function qwenGuiCandidates() {
  const base = path.join(LOCAL, 'Programs', 'QwenWorkCN');
  const out = [path.join(base, 'Launcher.exe'), path.join(base, 'QwenWorkCN.exe')];
  try {
    fs.readdirSync(base, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .sort((a, b) => b.name.localeCompare(a.name))
      .forEach(entry => out.push(path.join(base, entry.name, 'QwenWorkCN.exe')));
  } catch (e) { /* ignore */ }
  return out;
}

/* 把 npm 的 .cmd 垫片解析成 node + 真实 JS 入口，避免 cmd/shell 引号与 PATH 问题 */
function resolveNpmShim(shimPath) {
  if (!shimPath || !/\.(cmd|bat)$/i.test(shimPath)) return null;
  let txt = '';
  try { txt = fs.readFileSync(shimPath, 'utf8'); } catch (e) { return null; }
  const re = /"(?:%dp0%|%~dp0)[\\/](node_modules[\\/][^"]+)"\s*%\*/i;
  const m = txt.match(re);
  if (!m) return null;
  const entry = path.join(path.dirname(shimPath), m[1].replace(/\//g, '\\'));
  try { if (!fs.existsSync(entry)) return null; } catch (e) { return null; }
  const localNode = path.join(path.dirname(shimPath), 'node.exe');
  const command = fs.existsSync(localNode) ? localNode : process.execPath;
  return { command: command, args: [entry], via: 'node-entry' };
}

/* Cursor 的 .cmd/.ps1 会先跑自更新（promote-staged），更新期间读到半截脚本会解析失败。
   直接定位 versions/<版本>/node.exe + index.js，稳定可执行。 */
function resolveCursorPayload(shimPath) {
  const dir = path.dirname(shimPath || '');
  const versions = path.join(dir, 'versions');
  let names = [];
  try {
    names = fs.readdirSync(versions, { withFileTypes: true })
      .filter(e => e.isDirectory() && /^\d{4}\.\d{1,2}\.\d{1,2}(?:-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/i.test(e.name))
      .map(e => e.name)
      .sort((a, b) => {
        const pa = a.split('-')[0].split('.').map(Number);
        const pb = b.split('-')[0].split('.').map(Number);
        return (pb[0] - pa[0]) || (pb[1] - pa[1]) || (pb[2] - pa[2]);
      });
  } catch (e) { return null; }
  for (const n of names) {
    const base = path.join(versions, n);
    const node = path.join(base, 'node.exe');
    const entry = path.join(base, 'index.js');
    try {
      if (fs.existsSync(node) && fs.existsSync(entry)) return { command: node, args: [entry], via: 'cursor-payload:' + n };
    } catch (e) { /* ignore */ }
  }
  return null;
}

function resolveLaunch(id, foundPath) {
  if (!foundPath) return null;
  if (id === 'cursor') {
    const payload = resolveCursorPayload(foundPath);
    if (payload) return payload;
  }
  if (/\.(cmd|bat)$/i.test(foundPath)) {
    const npm = resolveNpmShim(foundPath);
    if (npm) return npm;
    return { command: foundPath, args: [], via: 'cmd', shell: true };
  }
  return { command: foundPath, args: [], via: 'exe' };
}

/* ---------- 本机 Agent 检测 ---------- */
const AGENT_CHECKS = [
  { id: 'claude',    cli: ['claude'],                          paths: [] },
  { id: 'codex',     cli: ['codex'],                           paths: [] },
  { id: 'codebuddy', cli: ['codebuddy', 'cbc'],                paths: [path.join(LOCAL, 'Programs', 'CodeBuddy CN', 'CodeBuddy CN.exe')] },
  { id: 'cursor',    cli: ['cursor-agent'],                     paths: [path.join(LOCAL, 'Programs', 'cursor', 'Cursor.exe'), path.join(LOCAL, 'Programs', 'Cursor', 'Cursor.exe')] },
  { id: 'doubao',    cli: [],                                   paths: [path.join(LOCAL, 'DoubaoWork', 'Application', 'DoubaoWork.exe')] },
  { id: 'workbuddy', cli: [],                                   paths: [path.join(LOCAL, 'Programs', 'WorkBuddy', 'WorkBuddy.exe')] },
  { id: 'trea',      cli: [],                                   paths: [path.join(LOCAL, 'Programs', 'Trae CN', 'bin', 'trae-cn.cmd'), path.join(LOCAL, 'Programs', 'Trae CN', 'Trae CN.exe'), path.join(LOCAL, 'Programs', 'TRAE SOLO CN', 'TRAE SOLO CN.exe')] },
  { id: 'qianwen',   cli: ['qwen', 'qianwen'],                  paths: qwenGuiCandidates() },
  { id: 'grok',      cli: ['grok'],                             paths: [path.join(LOCAL, 'Programs', 'Grok Bot', 'Grok Bot.exe')] }
];
const HEADLESS_CLI_IDS = new Set(['claude', 'codex', 'cursor', 'codebuddy', 'qianwen', 'grok']);

const healthCache = {};   // id -> {path, ok, version, error, at}
const HEALTH_TTL = 60 * 1000;
const HEALTH_FAILURE_TTL = 5 * 1000;
const CLI_PROBE_TIMEOUT_MS = 15000;

function detectAgents() {
  const out = {};
  for (const c of AGENT_CHECKS) {
    const override = HEADLESS_CLI_IDS.has(c.id) ? process.env['CREATETASK_CLI_' + c.id.toUpperCase()] : '';
    const cliNames = override ? [override].concat(c.cli) : c.cli;
    let cliPath = null;
    let guiPath = null;
    for (const cn of cliNames) { const p = findCli(cn); if (p) { cliPath = p; break; } }
    for (const p of c.paths) { if (p && fs.existsSync(p)) { guiPath = p; break; } }
    const launch = resolveLaunch(c.id, cliPath);
    const h = healthCache[c.id];
    const healthTtl = h && h.ok ? HEALTH_TTL : HEALTH_FAILURE_TTL;
    const fresh = !!(h && h.path === cliPath && Date.now() - h.at < healthTtl);
    out[c.id] = {
      installed: !!(cliPath || guiPath),
      kind: cliPath ? 'cli' : (guiPath ? 'gui' : null),
      path: cliPath || guiPath || null,
      cliPath: cliPath,
      launchVia: launch ? launch.via : '',
      guiInstalled: !!guiPath,
      guiPath: guiPath,
      cliOk: fresh ? h.ok : null,
      cliVersion: fresh ? h.version : '',
      cliError: fresh ? h.error : ''
    };
  }
  return out;
}

/* 检测结果缓存：/health、/call 等热路径共用，避免每次请求都重新扫描 */
let detectCache = { at: 0, data: null };
let detectRefreshing = false;
function detectAgentsCached(maxAgeMs) {
  if (detectCache.data && Date.now() - detectCache.at <= maxAgeMs) return detectCache.data;
  detectCache = { at: Date.now(), data: detectAgents() };
  return detectCache.data;
}
/* /health 专用：先返回已有结果，缓存过期时在后台刷新，绝不让健康检查被同步检测拖到超时 */
function detectionForHealth() {
  if (!detectCache.data) {
    detectCache = { at: Date.now(), data: detectAgents() };
    return detectCache.data;
  }
  if (Date.now() - detectCache.at > 10000 && !detectRefreshing) {
    detectRefreshing = true;
    setTimeout(() => {
      try { detectCache = { at: Date.now(), data: detectAgents() }; }
      finally { detectRefreshing = false; }
    }, 0);
  }
  return detectCache.data;
}

function parseVersionOutput(s) {
  const m = String(s || '').match(/\b(\d+\.\d+(?:\.\d+)*)\b/);
  return m ? m[1] : String(s || '').trim().split(/\r?\n/)[0].slice(0, 80);
}

function probeOne(c, detected, timeoutMs = CLI_PROBE_TIMEOUT_MS) {
  return new Promise(resolve => {
    const d = detected[c.id];
    if (!d || d.kind !== 'cli' || !d.cliPath) return resolve();
    const launch = resolveLaunch(c.id, d.cliPath);
    if (!launch) {
      healthCache[c.id] = { path: d.cliPath, ok: false, version: '', error: '无法解析 CLI 启动入口', at: Date.now() };
      return resolve();
    }
    const args = launch.args.concat(['--version']);
    let out = '', err = '', done = false;
    const finish = (ok, error) => {
      if (done) return; done = true;
      const text = (out + '\n' + err).trim();
      healthCache[c.id] = {
        path: d.cliPath,
        ok: ok,
        version: ok ? parseVersionOutput(text) : '',
        error: ok ? '' : (error || text.slice(-500) || '版本探测失败'),
        at: Date.now()
      };
      resolve();
    };
    try {
      execFile(launch.command, args, {
        cwd: os.tmpdir(),
        windowsHide: true,
        shell: !!launch.shell,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024
      }, (error, stdout, stderr) => {
        out = String(stdout || '');
        err = String(stderr || '');
        const text = (out + '\n' + err).trim();
        if (!error || /\d+\.\d+/.test(text)) return finish(true, '');
        if (error.killed || error.code === 'ETIMEDOUT' || /timed out/i.test(error.message || '')) {
          return finish(false, '版本探测超时（' + Math.round(timeoutMs / 1000) + ' 秒）');
        }
        finish(false, '退出码 ' + (error.code == null ? 'unknown' : error.code) + (text ? '：' + text.slice(-400) : ''));
      });
    } catch (e) { finish(false, 'spawn 失败：' + e.message); }
  });
}

async function refreshAgentHealth(agentId, detected) {
  const check = AGENT_CHECKS.find(item => item.id === agentId);
  if (!check) return null;
  await probeOne(check, { [agentId]: detected });
  return healthCache[agentId] || null;
}

let healthRunning = false;
async function refreshHealth() {
  if (healthRunning) return;
  healthRunning = true;
  try {
    const detected = detectAgents();
    await Promise.all(AGENT_CHECKS.map(c => probeOne(c, detected)));
  } catch (e) {
    console.error('health probe failed:', e && e.message);
  } finally {
    healthRunning = false;
  }
}

/* ---------- CLI 执行 ---------- */
const CLI_SPECS = {
  claude:    { args: ['-p', '--dangerously-skip-permissions', '--output-format', 'text'], stdin: true },
  codex:     { args: ['exec', '--skip-git-repo-check', '--sandbox', 'workspace-write', '--color', 'never'], stdin: true },
  cursor:    { args: ['-p', '--force', '--trust', '--approve-mcps', '--output-format', 'text'], stdin: true, promptArgIfShort: true },
  codebuddy: { args: ['-p', '-y', '--output-format', 'text'], stdin: true },
  qianwen:   { args: ['-y', '--approval-mode', 'yolo', '-o', 'text'], stdin: true },
  grok:      { args: ['--always-approve', '--permission-mode', 'bypassPermissions', '--output-format', 'plain'], promptFile: true }
};

/* 启动时后台探测一次 `claude --help`，确认是否支持 --strict-mcp-config。
   规划类调用用它跳过全局 MCP 服务的启动等待；不支持的旧版 claude 不加该参数。 */
let claudeStrictMcp = false;
let claudeHelpProbed = false;
function probeClaudeHelpOnce() {
  if (claudeHelpProbed) return;
  claudeHelpProbed = true;
  try {
    const det = detectAgentsCached(60000)['claude'];
    if (!det || det.kind !== 'cli' || !det.cliPath) return;
    const launch = resolveLaunch('claude', det.cliPath);
    if (!launch) return;
    const child = spawn(launch.command, launch.args.concat(['--help']), {
      cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: !!launch.shell
    });
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* ignore */ } }, 6000);
    child.stdout.on('data', d => { out += d.toString('utf8'); });
    child.stderr.on('data', d => { out += d.toString('utf8'); });
    child.on('error', () => { clearTimeout(timer); });
    child.on('close', () => { clearTimeout(timer); claudeStrictMcp = /--strict-mcp-config/.test(out); });
  } catch (e) { /* ignore */ }
}

function killTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else child.kill('SIGKILL');
  } catch (e) { /* ignore */ }
}

function classifyFailure(text) {
  const s = String(text || '');
  if (/not logged in|login required|please log in|unauthorized|invalid api key|authentication|auth token|未登录|请先登录/i.test(s)) return 'auth';
  if (/ENOENT|not recognized|command not found|不是内部或外部命令/i.test(s)) return 'spawn';
  if (/ECONNREFUSED|ETIMEDOUT|network|proxy/i.test(s)) return 'network';
  return 'cli';
}

const activeExecutions = new Set();
async function runAgent(req) {
  if (req.mode !== 'execute' || !req.workDir) return runAgentCli(req);
  let dir;
  try { dir = fs.realpathSync(req.workDir); }
  catch (error) { return { ok: false, error: 'workDir inaccessible: ' + error.message }; }
  const root = process.platform === 'win32' ? dir.toLowerCase() : dir;
  const keys = [root + '\0agent:' + req.agent];
  if (req.taskId) keys.push(root + '\0task:' + String(req.taskId).toLowerCase());
  if (keys.some(k => activeExecutions.has(k))) {
    return { ok: false, busy: true, error: '该项目的任务或 Agent 正在执行，已阻止重复派发' };
  }
  keys.forEach(k => activeExecutions.add(k));
  try { return await runAgentCli(req); }
  finally { keys.forEach(k => activeExecutions.delete(k)); }
}

function spawnBuildJob(command, args, options) {
  if (process.platform !== 'win32') return spawn(command, args, options);
  const env = { ...process.env, ...options.env, DOTNET_PROCESSOR_COUNT: '1',
    MSBUILDDISABLENODEREUSE: '1', MSBUILDUSESERVER: '0',
    BuildInParallel: 'false', RestoreBuildInParallel: 'false', UseSharedCompilation: 'false' };
  return spawn(process.execPath, [path.join(__dirname, 'windows_job.js'), String(!!options.shell), command, ...args],
    { ...options, env, shell: false });
}

function runAgentCli(req) {
  return new Promise(async resolve => {
    const mode = req.mode || 'chat';
    const prompt = String(req.prompt || '');
    if (!prompt.trim()) return resolve({ ok: false, error: 'prompt missing' });
    const timeoutMs = (parseInt(req.timeoutSec, 10) || 240) * 1000;
    const wd = String(req.workDir || '').trim();
    if (!wd) return resolve({ ok: false, error: 'workDir missing：请在调用中传入项目根绝对路径（CreateTask 页面会自动解析）' });
    if (!fs.existsSync(wd)) return resolve({ ok: false, error: 'workDir not found：' + wd });

    const spec = CLI_SPECS[req.agent];
    if (!spec) return resolve({ ok: false, error: 'unsupported agent CLI: ' + (req.agent || '(empty)') });

    const detected = detectAgentsCached(5000)[req.agent];
    if (!detected || detected.kind !== 'cli' || !detected.cliPath) {
      return resolve({ ok: false, error: 'CLI not detected for ' + req.agent + '; use GUI dispatch fallback' });
    }
    if (detected.cliOk === false) {
      const retried = await refreshAgentHealth(req.agent, detected);
      if (!retried || !retried.ok) {
        return resolve({ ok: false, error: 'CLI 启动器异常（' + req.agent + '）：' + ((retried && retried.error) || detected.cliError || '版本探测失败') + '；请改用 GUI 通道或修复该 CLI' });
      }
    }
    const launch = resolveLaunch(req.agent, detected.cliPath);
    if (!launch) return resolve({ ok: false, error: 'CLI 启动入口解析失败：' + detected.cliPath });

    const args = launch.args.concat(spec.args.slice());
    const projectMcp = path.join(wd, '.mcp.json');
    if ((req.agent === 'codebuddy' || req.agent === 'qianwen') && fs.existsSync(projectMcp)) {
      args.push('--mcp-config', projectMcp);
    }
    // 规划/分解类调用是纯文本任务，不需要 MCP：跳过全局 MCP 服务启动等待（仅限支持该参数的新版 claude）
    if (req.agent === 'claude' && claudeStrictMcp && (mode === 'chat' || mode === 'decompose')) {
      args.push('--strict-mcp-config');
    }
    // Cursor 的 -p 配位置参数最稳；长提示词才退回 stdin
    let positionalPrompt = '';
    if (spec.promptArgIfShort && prompt.length < 6000) {
      positionalPrompt = prompt;
      args.push(prompt);
    }

    let promptFile = '';
    const usePromptFile = !!spec.promptFile;
    if (usePromptFile) {
      try {
        promptFile = path.join(os.tmpdir(), 'createtask-prompt-' + process.pid + '-' + Date.now() + '.txt');
        fs.writeFileSync(promptFile, prompt, 'utf8');
        args.push('--prompt-file', promptFile);
      } catch (e) {
        return resolve({ ok: false, error: '写入提示词临时文件失败：' + e.message });
      }
    }

    let child;
    try {
      const start = mode === 'execute' ? spawnBuildJob : spawn;
      child = start(launch.command, args, {
        cwd: wd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: !!launch.shell,
        env: Object.assign({}, process.env, {
          NO_COLOR: '1',
          FORCE_COLOR: '0',
          CI: '1',
          // Do not leave MSBuild worker nodes behind after a dispatched task.
          MSBUILDDISABLENODEREUSE: '1'
        })
      });
    } catch (e) {
      if (promptFile) { try { fs.unlinkSync(promptFile); } catch (_) {} }
      return resolve({ ok: false, error: 'spawn failed for ' + launch.command + ': ' + e.message });
    }

    let out = '', err = '';
    let settled = false;
    const finish = (obj) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (promptFile) { try { fs.unlinkSync(promptFile); } catch (_) {} }
      resolve(obj);
    };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (mode === 'execute' && process.platform === 'win32') child.kill();
      else {
        killTree(child);
        finish({ ok: false, error: 'Agent call timeout (> ' + Math.round(timeoutMs / 1000) + 's)' });
      }
    }, timeoutMs);

    child.stdin.on('error', () => {}); // An early CLI exit closes stdin before the prompt is flushed.
    child.stdout.on('data', d => { out += d.toString('utf8'); });
    child.stderr.on('data', d => { err += d.toString('utf8'); });
    child.on('error', e => finish({ ok: false, error: 'spawn error for ' + launch.command + ': ' + e.message }));
    child.on('close', code => {
      if (timedOut) return finish({ ok: false, error: 'Agent call timeout (> ' + Math.round(timeoutMs / 1000) + 's)' });
      const text = out.trim();
      if (code !== 0 && !text) {
        const detail = (err || '').trim().slice(-2000) || ('exit ' + code);
        return finish({ ok: false, error: '[' + classifyFailure(err) + '] Agent 无输出：' + detail });
      }
      finish({ ok: true, result: text, exitCode: code, stderr: err.trim().slice(-1000) });
    });

    if (usePromptFile || positionalPrompt) {
      try { child.stdin.end(); } catch (e) {}
    } else {
      try { child.stdin.write(prompt); child.stdin.end(); } catch (e) {}
    }
  });
}

/* ---------- open：启动 GUI Agent ---------- */
const FOLDER_AGENTS = new Set(['codebuddy', 'cursor', 'trea']);
function openAgent(agentId, rootArg) {
  const det = detectAgents();
  const a = det[agentId];
  const appPath = a && (a.guiPath || (a.kind === 'gui' ? a.path : null));
  if (!a || !appPath) return { ok: false, error: 'GUI app not detected for ' + agentId };
  const root = typeof rootArg === 'string' ? rootArg.trim() : '';
  const withFolder = FOLDER_AGENTS.has(agentId) && root && fs.existsSync(root);
  const args = withFolder ? [root] : [];
  const opts = { detached: true, stdio: 'ignore', windowsHide: true, shell: /\.(cmd|bat)$/i.test(appPath) };
  if (withFolder) opts.cwd = root;
  try {
    const c = spawn(appPath, args, opts);
    c.unref();
  } catch (e) {
    return { ok: false, error: 'open failed: ' + e.message };
  }
  return {
    ok: true,
    result: 'opened ' + agentId + ' -> ' + appPath + (withFolder
      ? '（已加载项目 ' + root + '）'
      : (FOLDER_AGENTS.has(agentId) ? '（未传项目路径：请手动在该应用内打开项目文件夹）' : '（该应用不支持以目录打开，已仅启动窗口）'))
  };
}

/* ---------- setup：给 GUI 客户端写入 MCP 配置 ---------- */
function setupGuiMcp(rootArg) {
  const root = typeof rootArg === 'string' ? rootArg.trim() : '';
  if (!root) return { ok: false, error: 'root missing' };
  const ps1 = path.join(root, '_mcp', 'server.ps1');
  if (!fs.existsSync(ps1)) return { ok: false, error: '未找到 ' + ps1 + '，请确认项目根路径' };
  const entry = { command: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1] };
  const targets = [
    path.join(os.homedir(), '.codebuddy', 'mcp.json'),
    path.join(root, '.trae', 'mcp.json'),
    path.join(root, '.cursor', 'mcp.json'),
    path.join(root, '.mcp.json')
  ];
  const done = [], failed = [];
  for (const f of targets) {
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      let j = {};
      try { const t = fs.readFileSync(f, 'utf8').trim(); if (t) j = JSON.parse(t); } catch (e) { j = {}; }
      if (!j || typeof j !== 'object') j = {};
      j.mcpServers = Object.assign({}, (j.mcpServers || {}), { createtask: entry });
      fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n', 'utf8');
      done.push(f);
    } catch (e) { failed.push(f + ' (' + e.message + ')'); }
  }
  return {
    ok: done.length > 0,
    result: '已写入 ' + done.length + ' 处 createtask MCP 配置' + (failed.length ? '；失败 ' + failed.length + ' 处：' + failed.join('；') : ''),
    files: done
  };
}

/* ---------- 按项目名解析项目根（免手工填路径） ---------- */
const SKIP_DIRS = new Set(['node_modules', '.git', '$recycle.bin', 'system volume information', 'windows', 'program files', 'program files (x86)', 'programdata', 'appdata', 'agents', 'projectsource']);
function hasProjectMarker(dir) {
  return fs.existsSync(path.join(dir, 'Agents', 'WorkFolder', '.workspace', 'wbs.json')) ||
         fs.existsSync(path.join(dir, 'Agents', 'WorkFolder', '.workspace', 'config.json')) ||
         fs.existsSync(path.join(dir, '.workspace', 'wbs.json')) ||
         fs.existsSync(path.join(dir, '.workspace', 'config.json'));
}
function resolveSearchBases() {
  const home = os.homedir();
  const bases = [
    path.join(home, 'Desktop'),
    path.join(home, 'OneDrive', 'Desktop'),
    path.join(home, 'Documents'),
    path.join(home, 'Downloads')
  ];
  for (const d of ['C:', 'D:', 'E:', 'F:', 'G:']) {
    try { if (fs.existsSync(d + '\\')) bases.push(d + '\\'); } catch (e) {}
  }
  return bases.filter(b => { try { return fs.existsSync(b); } catch (e) { return false; } });
}
function resolveProjectRootByName(name) {
  const target = String(name || '').trim().toLowerCase();
  if (!target) return null;
  const deadline = Date.now() + 6000;
  const bases = resolveSearchBases();
  const queue = bases.map(b => ({ dir: b, depth: 0 }));
  const seen = new Set();
  while (queue.length) {
    if (Date.now() > deadline) break;
    const cur = queue.shift();
    const dir = cur.dir;
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (cur.depth > 0 && path.basename(dir).toLowerCase() === target && hasProjectMarker(dir)) return dir;
    if (cur.depth >= 4) continue;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const n = e.name;
      if (n.startsWith('.') || SKIP_DIRS.has(n.toLowerCase())) continue;
      queue.push({ dir: path.join(dir, n), depth: cur.depth + 1 });
    }
  }
  return null;
}

/* ---------- 项目运行/交付验证 ---------- */
const RUNTIME_MAX_OUTPUT = 2_000_000;
function runtimeStateDir(root){
  const current=path.join(root,'Agents','WorkFolder','.workspace','runtime');
  const legacy=path.join(root,'.workspace','runtime');
  return fs.existsSync(current)?current:legacy;
}
function resolveRuntimePath(root,rel,opts){
  const allowMissing=!!(opts&&opts.allowMissing);
  const abs=path.isAbsolute(String(rel||''))?path.resolve(String(rel)):path.resolve(root,String(rel||'.'));
  let checked=abs;
  try{ checked=fs.realpathSync.native(abs); }
  catch(e){ if(!allowMissing) throw new Error('路径不存在：'+abs); }
  const rootReal=fs.realpathSync.native(root);
  const same=checked.toLowerCase()===rootReal.toLowerCase();
  const inside=checked.toLowerCase().startsWith(rootReal.toLowerCase()+path.sep);
  if(!same&&!inside) throw new Error('运行路径超出项目根目录（outside project root）：'+abs);
  if(!allowMissing&&!fs.existsSync(checked)) throw new Error('路径不存在：'+abs);
  return checked;
}
function loadRuntimeManifest(rootArg){
  const root=path.resolve(String(rootArg||''));
  if(!root||!fs.existsSync(root)) throw new Error('项目根目录不存在');
  const dir=runtimeStateDir(root);
  const file=path.join(dir,'run.json');
  if(!fs.existsSync(file)) throw new Error('运行清单缺失：'+file);
  let manifest;
  try{ manifest=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')); }
  catch(e){ throw new Error('运行清单不是有效 JSON：'+e.message); }
  if(!manifest||typeof manifest!=='object') throw new Error('运行清单格式错误');
  if(!manifest.build||typeof manifest.build.program!=='string'||!manifest.build.program.trim()) throw new Error('运行清单缺少 build.program');
  if(!manifest.release||typeof manifest.release.entry!=='string'||!manifest.release.entry.trim()) throw new Error('运行清单缺少 release.entry');
  if(!manifest.launch||typeof manifest.launch.program!=='string'||!manifest.launch.program.trim()) throw new Error('运行清单缺少 launch.program');
  manifest.build.cwd=resolveRuntimePath(root,manifest.build.cwd||'.',{allowMissing:false});
  manifest.launch.cwd=resolveRuntimePath(root,manifest.launch.cwd||'.',{allowMissing:false});
  if(!fs.statSync(manifest.build.cwd).isDirectory()) throw new Error('build.cwd 不是目录');
  if(!fs.statSync(manifest.launch.cwd).isDirectory()) throw new Error('launch.cwd 不是目录');
  manifest.releaseEntryPath=resolveRuntimePath(root,manifest.release.entry,{allowMissing:true});
  return {root,dir,file,manifest};
}
function runtimeCommandSpec(program,args){
  const p=String(program||'').trim();
  const resolved=path.isAbsolute(p)?p:(findCli(p)||p);
  const isScript=/\.(cmd|bat)$/i.test(resolved);
  return {command:resolved,args:Array.isArray(args)?args.map(String):[],shell:isScript};
}
function writeRuntimeLog(dir,name,text){
  const logs=path.join(dir,'logs');
  fs.mkdirSync(logs,{recursive:true});
  const file=path.join(logs,name+'-'+Date.now()+'.log');
  fs.writeFileSync(file,String(text||''),'utf8');
  return file;
}
function runRuntimeBuild(spec,timeoutSec){
  return new Promise(resolve=>{
    const launch=runtimeCommandSpec(spec.program,spec.args);
    let child;
    try{
      const start=/^(dotnet|msbuild)(\.exe)?$/i.test(path.basename(launch.command))?spawnBuildJob:spawn;
      child=start(launch.command,launch.args,{cwd:spec.cwd,shell:launch.shell,windowsHide:true,stdio:['ignore','pipe','pipe']});
    }catch(e){ return resolve({ok:false,error:'spawn failed: '+e.message,output:''}); }
    let out='',err='',settled=false;
    const finish=(obj)=>{ if(settled) return; settled=true; clearTimeout(timer); resolve(obj); };
    const timer=setTimeout(()=>{ killTree(child); finish({ok:false,error:'构建超时',output:(out+'\n'+err).slice(-RUNTIME_MAX_OUTPUT)}); },Math.max(5,Number(timeoutSec)||300)*1000);
    child.stdout.on('data',d=>{ if(out.length<RUNTIME_MAX_OUTPUT) out+=d.toString('utf8'); });
    child.stderr.on('data',d=>{ if(err.length<RUNTIME_MAX_OUTPUT) err+=d.toString('utf8'); });
    child.on('error',e=>finish({ok:false,error:'构建进程启动失败：'+e.message,output:(out+'\n'+err).slice(-RUNTIME_MAX_OUTPUT)}));
    child.on('close',code=>finish({ok:code===0,error:code===0?'':'构建退出码 '+code,output:(out+'\n'+err).slice(-RUNTIME_MAX_OUTPUT)}));
  });
}
function waitForRuntimeReady(child,url,timeoutSec){
  return new Promise(resolve=>{
    if(!url) return resolve({ok:true,detail:'未配置健康地址，改为进程存活检查'});
    let target;
    try{ target=new URL(url); }
    catch(e){ return resolve({ok:false,detail:'健康地址格式错误：'+url}); }
    const transport=target.protocol==='https:'?require('https'):require('http');
    const deadline=Date.now()+Math.max(1,Number(timeoutSec)||30)*1000;
    let closed=false,lastError='';
    const onClose=()=>{ closed=true; };
    child.once('close',onClose);
    const poll=()=>{
      if(closed) return resolve({ok:false,detail:'启动进程提前退出'});
      if(Date.now()>deadline) return resolve({ok:false,detail:'健康检查超时'+(lastError?('：'+lastError):'')});
      const req=transport.get(target,res=>{
        res.resume();
        if(res.statusCode>=200&&res.statusCode<500) return resolve({ok:true,detail:'健康地址 HTTP '+res.statusCode});
        lastError='HTTP '+res.statusCode;
        setTimeout(poll,300);
      });
      req.on('error',e=>{ lastError=e.message; setTimeout(poll,300); });
      req.setTimeout(1500,()=>req.destroy(new Error('request timeout')));
    };
    poll();
  });
}
async function verifyProjectRuntime(rootArg,completionKey){
  let loaded;
  try{ loaded=loadRuntimeManifest(rootArg); }
  catch(e){ return {ok:false,error:e.message,checks:[],completionKey:String(completionKey||''),at:new Date().toISOString()}; }
  const {dir,manifest}=loaded;
  const checks=[];
  const build=await runRuntimeBuild({program:manifest.build.program,args:manifest.build.args,cwd:manifest.build.cwd},manifest.build.timeoutSec);
  const buildLog=writeRuntimeLog(dir,'build',build.output||build.error||'');
  checks.push({id:'build',pass:build.ok,detail:build.ok?'构建命令成功':build.error,log:buildLog});
  if(!build.ok){
    const result={ok:false,error:build.error,checks,manifest:loaded.file,completionKey:String(completionKey||''),at:new Date().toISOString()};
    fs.writeFileSync(path.join(dir,'verification.json'),JSON.stringify(result,null,2),'utf8');
    return result;
  }
  const release=fs.existsSync(manifest.releaseEntryPath);
  checks.push({id:'release',pass:release,detail:release?'Release 入口存在':'Release 入口不存在：'+manifest.release.entry});
  if(!release){
    const result={ok:false,error:'Release 入口不存在',checks,manifest:loaded.file,completionKey:String(completionKey||''),at:new Date().toISOString()};
    fs.writeFileSync(path.join(dir,'verification.json'),JSON.stringify(result,null,2),'utf8');
    return result;
  }
  const launch=runtimeCommandSpec(manifest.launch.program,manifest.launch.args);
  let child=null,out='',err='';
  try{
    child=spawn(launch.command,launch.args,{cwd:manifest.launch.cwd,shell:launch.shell,windowsHide:true,stdio:['ignore','pipe','pipe']});
    child.stdout.on('data',d=>{ if(out.length<RUNTIME_MAX_OUTPUT) out+=d.toString('utf8'); });
    child.stderr.on('data',d=>{ if(err.length<RUNTIME_MAX_OUTPUT) err+=d.toString('utf8'); });
    const start=await new Promise(resolve=>{
      let settled=false;
      const finish=obj=>{ if(settled)return; settled=true; clearTimeout(timer); resolve(obj); };
      const timer=setTimeout(async()=>{
        if(manifest.launch.readyUrl){
          const health=await waitForRuntimeReady(child,manifest.launch.readyUrl,manifest.launch.readyTimeoutSec);
          finish(health);
        }else{
          finish(child.exitCode==null||manifest.launch.allowQuickExit===true
            ?{ok:true,detail:'启动进程运行正常'}
            :{ok:false,detail:'启动进程提前退出，退出码 '+child.exitCode});
        }
      },Math.max(50,Number(manifest.launch.aliveMs)||1000));
      child.once('error',e=>finish({ok:false,detail:'启动进程失败：'+e.message}));
      child.once('close',code=>{
        if(manifest.launch.allowQuickExit===true&&code===0) return finish({ok:true,detail:'启动器正常退出'});
      });
    });
    checks.push({id:'start',pass:start.ok,detail:start.detail});
  }catch(e){
    checks.push({id:'start',pass:false,detail:'启动失败：'+e.message});
  }finally{
    if(child&&child.exitCode==null) killTree(child);
  }
  const startLog=writeRuntimeLog(dir,'verify-start',out+(err?('\n'+err):''));
  const startCheck=checks.find(c=>c.id==='start'); if(startCheck) startCheck.log=startLog;
  const result={ok:checks.every(c=>c.pass),checks,manifest:loaded.file,completionKey:String(completionKey||''),at:new Date().toISOString()};
  fs.writeFileSync(path.join(dir,'verification.json'),JSON.stringify(result,null,2),'utf8');
  return result;
}
async function startProjectRuntime(rootArg){
  let loaded;
  try{ loaded=loadRuntimeManifest(rootArg); }
  catch(e){ return {ok:false,error:e.message}; }
  const {dir,manifest}=loaded;
  if(!fs.existsSync(manifest.releaseEntryPath)) return {ok:false,error:'Release 入口不存在：'+manifest.release.entry};
  const launch=runtimeCommandSpec(manifest.launch.program,manifest.launch.args);
  fs.mkdirSync(path.join(dir,'logs'),{recursive:true});
  const logFile=path.join(dir,'logs','start-'+Date.now()+'.log');
  let outFd=null,errFd=null,child;
  try{
    outFd=fs.openSync(logFile,'a'); errFd=fs.openSync(logFile,'a');
    child=spawn(launch.command,launch.args,{cwd:manifest.launch.cwd,shell:launch.shell,windowsHide:true,detached:true,stdio:['ignore',outFd,errFd]});
    child.unref();
  }catch(e){
    if(outFd!==null) try{ fs.closeSync(outFd); }catch(_){}
    if(errFd!==null) try{ fs.closeSync(errFd); }catch(_){}
    return {ok:false,error:'项目启动失败：'+e.message};
  }
  if(outFd!==null) try{ fs.closeSync(outFd); }catch(_){}
  if(errFd!==null) try{ fs.closeSync(errFd); }catch(_){}
  const launchResult=await new Promise(resolve=>{
    let settled=false;
    const finish=obj=>{ if(settled)return; settled=true; clearTimeout(timer); resolve(obj); };
    const timer=setTimeout(async()=>{
      if(manifest.launch.readyUrl){
        resolve(await waitForRuntimeReady(child,manifest.launch.readyUrl,manifest.launch.readyTimeoutSec));
      }else finish({ok:child.exitCode==null||manifest.launch.allowQuickExit===true,detail:child.exitCode==null?'项目进程运行中':'启动器已退出'});
    },Math.max(50,Number(manifest.launch.aliveMs)||1000));
    child.once('error',e=>finish({ok:false,detail:'项目启动失败：'+e.message}));
    child.once('close',code=>{
      if(manifest.launch.allowQuickExit===true&&code===0) return finish({ok:true,detail:'启动器正常退出'});
      if(code!==0) finish({ok:false,detail:'项目启动进程退出，退出码 '+code});
    });
  });
  if(!launchResult.ok){
    if(child&&child.exitCode==null) killTree(child);
    return {ok:false,error:launchResult.detail+'；日志：'+logFile,log:logFile};
  }
  const state={ok:true,pid:child.pid,startedAt:new Date().toISOString(),program:launch.command,args:launch.args,cwd:manifest.launch.cwd,log:logFile,detail:launchResult.detail};
  fs.writeFileSync(path.join(dir,'start.json'),JSON.stringify(state,null,2),'utf8');
  return {ok:true,result:state};
}

/* ---------- SSE ---------- */
const sseClients = new Set();
function broadcast(ev) {
  const payload = 'data: ' + JSON.stringify(ev) + '\n\n';
  for (const res of sseClients) { try { res.write(payload); } catch (e) { /* ignore */ } }
}

/* ---------- HTTP ---------- */
function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const u = new URL(req.url, 'http://' + HOST + ':' + PORT);

  if (req.method === 'GET' && u.pathname === '/health') {
    return sendJson(res, 200, {
      ok: true,
      server: 'createtask-bridge',
      version: VERSION,
      ts: new Date().toISOString(),
      pid: process.pid,
      workDir: process.cwd(),
      detected: detectAgents()
    });
  }

  if (req.method === 'GET' && u.pathname === '/detect') {
    return sendJson(res, 200, { ok: true, result: detectAgents(), at: new Date().toISOString() });
  }

  if (req.method === 'GET' && u.pathname === '/resolve') {
    const name = u.searchParams.get('name') || '';
    const root = resolveProjectRootByName(name);
    return sendJson(res, 200, { ok: !!root, name: name, root: root || '', at: new Date().toISOString() });
  }

  if (req.method === 'GET' && u.pathname === '/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    });
    res.write('data: ' + JSON.stringify({ type: 'hello', ts: new Date().toISOString() }) + '\n\n');
    sseClients.add(res);
    const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch (e) { /* ignore */ } }, 15000);
    req.on('close', () => { clearInterval(hb); sseClients.delete(res); });
    return;
  }

  if (req.method === 'POST' && u.pathname === '/call') {
    let raw = '';
    req.on('data', d => { raw += d.toString('utf8'); if (raw.length > 4_000_000) req.destroy(); });
    req.on('end', async () => {
      let r;
      try { r = JSON.parse(raw || '{}'); }
      catch (e) { return sendJson(res, 400, { ok: false, error: 'bad json' }); }
      const id = r.id || ('h' + Date.now());
      const mode = r.mode || 'chat';
      // Leading JSON whitespace keeps long builds alive through HTTP idle timeouts.
      let heartbeat;
      if (mode === 'execute') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.flushHeaders();
        heartbeat = setInterval(() => res.write(' '), 30000);
        res.once('close', () => clearInterval(heartbeat));
      }
      broadcast({ type: 'started', id, mode, agent: r.agent || '', ts: new Date().toISOString() });
      let outcome;
      try {
        if (mode === 'detect') { await refreshHealth(); outcome = { ok: true, result: detectAgents() }; }
        else if (mode === 'open') outcome = openAgent(r.agent, r.root || r.workDir);
        else if (mode === 'setup') outcome = setupGuiMcp(r.root || r.workDir);
        else if (mode === 'project-verify') outcome = { ok: true, result: await verifyProjectRuntime(r.root || r.workDir, r.completionKey) };
        else if (mode === 'project-start') outcome = await startProjectRuntime(r.root || r.workDir);
        else outcome = await runAgent(r);
      } catch (e) { outcome = { ok: false, error: String(e && e.message || e) }; }
      const resp = { id, ok: outcome.ok, busy: outcome.busy, agent: r.agent || '', mode, result: outcome.result, error: outcome.error, exitCode: outcome.exitCode, stderr: outcome.stderr, at: new Date().toISOString() };
      broadcast({ type: outcome.ok ? 'done' : 'error', id, mode, agent: r.agent || '', ok: outcome.ok, ts: resp.at });
      if (heartbeat) {
        clearInterval(heartbeat);
        if (!res.destroyed) res.end(JSON.stringify(resp));
      } else sendJson(res, 200, resp);
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: 'not found: ' + u.pathname });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log('CreateTask bridge server v' + VERSION + ' listening on http://' + HOST + ':' + PORT);
    console.log('Endpoints: GET /health  GET /detect  GET /resolve?name=  POST /call  GET /stream');
    refreshHealth();
    setInterval(refreshHealth, HEALTH_TTL).unref();
  });

  server.on('error', e => {
    if (e.code === 'EADDRINUSE') {
      console.error('Port ' + PORT + ' already in use. Is another bridge server running?');
    } else {
      console.error('Server error: ' + e.message);
    }
    process.exit(1);
  });
}

module.exports = {
  detectAgents, runAgent, CLI_SPECS, resolveLaunch, resolveProjectRootByName,
  probeOne, refreshAgentHealth,
  loadRuntimeManifest, verifyProjectRuntime, startProjectRuntime,
  server, HOST, PORT, VERSION
};
