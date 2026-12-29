/* auto_bridge_daemon.js — CreateTask 桥接常驻守护（v2）
 *
 * 与 v1 的区别：不再只探测 TCP 端口，而是请求 GET /health：
 *   - 端口空              -> 立即拉起 bridge_server.js
 *   - 端口通但 /health 不通 -> 连续 3 次判定为“挂起”，结束旧进程树后重启
 *   - /health 返回版本过旧 -> 结束旧进程并重启（保证页面拿到 v6 能力）
 *   - 正常                 -> 什么都不做
 *
 * 安装：install_autostart.bat（写 HKCU Run 键 + 立即后台启动本守护）。
 * 单实例：daemon.pid 锁；日志超过 512KB 自动轮转。
 * ASCII only.
 */
const { spawn, execFile } = require('child_process');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = 8765;
const MIN_VERSION = 6;
const DIR = __dirname;
const LOG = path.join(DIR, 'bridge_daemon.log');
const PIDFILE = path.join(DIR, 'daemon.pid');
const POLL_MS = 2000;
const SPAWN_COOLDOWN_MS = 8000;
const KILL_COOLDOWN_MS = 45000;
const HEALTH_TIMEOUT_MS = 10000;
const SELF_MTIME = fs.statSync(__filename).mtimeMs;

let lastSpawnAt = 0;
let lastKillAt = 0;
let badHealth = 0;
let spawnPending = false;
let selfRestartPending = false;

function rotateLog() {
  try {
    const st = fs.statSync(LOG);
    if (st.size > 512 * 1024) {
      try { fs.unlinkSync(LOG + '.1'); } catch (e) { /* ignore */ }
      fs.renameSync(LOG, LOG + '.1');
    }
  } catch (e) { /* no log yet */ }
}

function log(m) {
  rotateLog();
  try { fs.appendFileSync(LOG, new Date().toISOString() + ' ' + m + '\n'); } catch (e) { /* ignore */ }
}

/* ---------- single instance ---------- */
function otherDaemonAlive() {
  try {
    const pid = parseInt(fs.readFileSync(PIDFILE, 'utf8').trim(), 10);
    if (!pid || pid === process.pid) return false;
    process.kill(pid, 0);
    return true;
  } catch (e) { return false; }
}
function claimPidFile() {
  try { fs.writeFileSync(PIDFILE, String(process.pid), 'utf8'); } catch (e) { /* ignore */ }
}
function releasePidFile() {
  try {
    if (parseInt(fs.readFileSync(PIDFILE, 'utf8').trim(), 10) === process.pid) fs.unlinkSync(PIDFILE);
  } catch (e) { /* ignore */ }
}

/* ---------- probes ---------- */
function health(timeoutMs) {
  return new Promise(resolve => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const req = http.request({ host: HOST, port: PORT, path: '/health', method: 'GET', timeout: timeoutMs || 3000 }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', d => { body += d; if (body.length > 200000) req.destroy(); });
      res.on('end', () => {
        try { finish({ up: true, info: JSON.parse(body) }); }
        catch (e) { finish({ up: false, error: 'bad json' }); }
      });
    });
    req.on('timeout', () => { req.destroy(); finish({ up: false, error: 'timeout' }); });
    req.on('error', e => finish({ up: false, error: e.code || e.message }));
    req.end();
  });
}

function portOpen() {
  return new Promise(resolve => {
    const s = net.connect({ host: HOST, port: PORT });
    let done = false;
    const fin = (v) => { if (!done) { done = true; s.destroy(); resolve(v); } };
    s.once('connect', () => fin(true));
    s.once('error', () => fin(false));
    s.setTimeout(1500, () => fin(false));
  });
}

function pidsOnPort() {
  return new Promise(resolve => {
    execFile('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve([]);
      const pids = new Set();
      stdout.split(/\r?\n/).forEach(line => {
        const m = line.match(/^\s*TCP\s+\S+:8765\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
        if (m) pids.add(parseInt(m[1], 10));
      });
      resolve(Array.from(pids));
    });
  });
}

function killPid(pid) {
  return new Promise(resolve => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
  });
}

async function killBridgeOnPort(reason) {
  const now = Date.now();
  if (now - lastKillAt < KILL_COOLDOWN_MS) return false;
  const pids = await pidsOnPort();
  if (!pids.length) return false;
  lastKillAt = now;
  for (const pid of pids) {
    if (pid === process.pid) continue;
    log('killing bridge pid=' + pid + ' (' + reason + ')');
    await killPid(pid);
  }
  return true;
}

function spawnBridge() {
  if (spawnPending) return;
  const now = Date.now();
  if (now - lastSpawnAt < SPAWN_COOLDOWN_MS) return;
  lastSpawnAt = now;
  spawnPending = true;
  const script = path.join(DIR, 'bridge_server.js');
  try {
    const c = spawn(process.execPath, [script], {
      cwd: DIR, stdio: 'ignore', windowsHide: true, detached: true
    });
    c.on('error', e => log('spawn error: ' + e.message));
    c.unref();
    log('spawned bridge_server.js pid=' + c.pid);
  } catch (e) {
    log('spawn failed: ' + (e && e.message ? e.message : e));
  }
  setTimeout(() => { spawnPending = false; }, 6000);
}

function bridgeSourceVersion() {
  try {
    const source = fs.readFileSync(path.join(DIR, 'bridge_server.js'), 'utf8');
    const match = source.match(/\bconst\s+VERSION\s*=\s*(\d+)\s*;/);
    return match ? Number(match[1]) : MIN_VERSION;
  } catch (e) { return MIN_VERSION; }
}

function restartSelfIfSourceChanged() {
  if (selfRestartPending) return false;
  let changed = false;
  try { changed = fs.statSync(__filename).mtimeMs > SELF_MTIME + 100; }
  catch (e) { return false; }
  if (!changed) return false;
  selfRestartPending = true;
  log('daemon source changed; reloading latest daemon');
  releasePidFile();
  try {
    const child = spawn(process.execPath, [__filename], {
      cwd: DIR, detached: true, stdio: 'ignore', windowsHide: true
    });
    child.unref();
  } catch (e) {
    log('daemon self reload failed: ' + (e && e.message ? e.message : e));
  }
  setTimeout(() => process.exit(0), 150);
  return true;
}

/* ---------- main loop ---------- */
async function ensure() {
  if (restartSelfIfSourceChanged()) return;
  const targetVersion = Math.max(MIN_VERSION, bridgeSourceVersion());
  // A cold .NET/WPF build can briefly starve the machine while the bridge is
  // still healthy. Give the health request enough time before killing it.
  const h = await health(HEALTH_TIMEOUT_MS);
  if (h.up && h.info && Number(h.info.version) >= targetVersion) {
    if (badHealth) log('bridge healthy again v' + h.info.version);
    badHealth = 0;
    return;
  }
  if (h.up && h.info && Number(h.info.version) < targetVersion) {
    log('bridge stale v' + h.info.version + ' < v' + targetVersion + ' -> restart');
    await killBridgeOnPort('stale version');
    badHealth = 0;
    spawnBridge();
    return;
  }
  const open = await portOpen();
  if (open) {
    badHealth++;
    log('port open but /health failed (' + badHealth + '/3): ' + (h.error || '?'));
    if (badHealth >= 3) {
      await killBridgeOnPort('hung');
      badHealth = 0;
      spawnBridge();
    }
    return;
  }
  badHealth = 0;
  spawnBridge();
}

/* ---------- legacy one-shot T1 build hook ---------- */
function maybeT1Build() {
  const flag = path.join(DIR, 'ProjectSource', '_pending_t1_build');
  const script = path.join(DIR, 'ProjectSource', '_build_t1_commit.js');
  if (!fs.existsSync(flag) || !fs.existsSync(script)) return;
  try {
    const mod = require(script);
    if (typeof mod.runBuild === 'function') mod.runBuild();
    else if (typeof mod === 'function') mod();
    try { fs.unlinkSync(flag); } catch (e) { /* ignore */ }
    log('T1 git commit build completed');
  } catch (e) {
    log('T1 build failed: ' + (e && e.message ? e.message : e));
  }
}

if (otherDaemonAlive()) {
  log('another daemon already running, exit pid=' + process.pid);
  process.exit(0);
}
claimPidFile();
log('daemon v2 started pid=' + process.pid + ' minBridgeVersion=' + MIN_VERSION);
maybeT1Build();
ensure();
setInterval(ensure, POLL_MS);

process.on('SIGINT', () => { releasePidFile(); process.exit(0); });
process.on('SIGTERM', () => { releasePidFile(); process.exit(0); });
process.on('exit', releasePidFile);
