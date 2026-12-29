/* CreateTask bridge upgrade helper.
 * Safe, bounded local migration used by createtask://start and restart scripts.
 */
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');

const ROOT = __dirname;
const HOST = '127.0.0.1';
const PORT = 8765;
const DAEMON = path.join(ROOT, 'auto_bridge_daemon.js');
const PIDFILE = path.join(ROOT, 'daemon.pid');
const LOGFILE = path.join(ROOT, 'bridge_upgrade.log');

function log(message) {
  try {
    const line = new Date().toISOString() + ' ' + message + '\n';
    fs.appendFileSync(LOGFILE, line, 'utf8');
  } catch (error) { /* best effort */ }
}

function expectedBridgeVersion() {
  const source = fs.readFileSync(path.join(ROOT, 'bridge_server.js'), 'utf8');
  const match = source.match(/\bconst\s+VERSION\s*=\s*(\d+)\s*;/);
  if (!match) throw new Error('bridge_server.js VERSION not found');
  return Number(match[1]);
}

function needsUpgrade(info, expected) {
  return !!(info && info.server === 'createtask-bridge' &&
    Number(info.version) < Number(expected));
}

function health(timeoutMs = 2500) {
  return new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const request = http.request({
      host: HOST,
      port: PORT,
      path: '/health',
      method: 'GET',
      timeout: timeoutMs,
    }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        body += chunk;
        if (body.length > 200000) request.destroy();
      });
      response.on('end', () => {
        try { finish({ up: true, info: JSON.parse(body) }); }
        catch (error) { finish({ up: false, error: 'bad json' }); }
      });
    });
    request.on('timeout', () => {
      request.destroy();
      finish({ up: false, error: 'timeout' });
    });
    request.on('error', error => finish({ up: false, error: error.code || error.message }));
    request.end();
  });
}

function portOpen() {
  return new Promise(resolve => {
    const socket = net.connect({ host: HOST, port: PORT });
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(1500, () => finish(false));
  });
}

function pidsOnPort() {
  return new Promise(resolve => {
    execFile('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) return resolve([]);
      const pids = new Set();
      stdout.split(/\r?\n/).forEach(line => {
        const match = line.match(/^\s*TCP\s+\S+:8765\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
        if (match) pids.add(Number(match[1]));
      });
      resolve(Array.from(pids).filter(pid => Number.isInteger(pid) && pid > 0));
    });
  });
}

function daemonPid() {
  try {
    const pid = Number(fs.readFileSync(PIDFILE, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch (error) { return 0; }
}

function killPid(pid) {
  if (!pid || pid === process.pid) return Promise.resolve();
  return new Promise(resolve => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
  });
}

function startDaemon() {
  try {
    const child = spawn(process.execPath, [DAEMON], {
      cwd: ROOT,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', error => log('daemon spawn error: ' + error.message));
    child.unref();
    log('spawned daemon pid=' + child.pid);
    return true;
  } catch (error) {
    log('daemon spawn failed: ' + error.message);
    return false;
  }
}

async function waitForExpected(timeoutMs = 20000) {
  const expected = expectedBridgeVersion();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await health(1200);
    if (result.up && result.info && result.info.server === 'createtask-bridge' &&
        Number(result.info.version) >= expected) {
      return { ok: true, expected, info: result.info };
    }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  return { ok: false, expected, error: 'bridge did not reach expected version' };
}

async function upgrade() {
  const expected = expectedBridgeVersion();
  const current = await health();
  if (current.up && current.info && current.info.server === 'createtask-bridge' &&
      Number(current.info.version) >= expected) {
    log('bridge already current v' + current.info.version);
    return { ok: true, expected, info: current.info, changed: false };
  }
  if (current.up && current.info && current.info.server !== 'createtask-bridge') {
    const error = 'port 8765 is owned by a non-CreateTask service';
    log(error);
    return { ok: false, expected, error };
  }
  if ((await portOpen()) && !current.up) {
    const error = 'port 8765 is open but /health is unavailable; refusing unsafe replacement';
    log(error);
    return { ok: false, expected, error };
  }

  const oldDaemon = daemonPid();
  if (oldDaemon) {
    log('stopping old daemon pid=' + oldDaemon);
    await killPid(oldDaemon);
  }
  const bridgePids = await pidsOnPort();
  for (const pid of bridgePids) {
    log('stopping old bridge pid=' + pid);
    await killPid(pid);
  }
  await new Promise(resolve => setTimeout(resolve, 350));
  startDaemon();
  const result = await waitForExpected();
  log(result.ok
    ? 'upgrade complete v' + (result.info && result.info.version)
    : 'upgrade failed: ' + result.error);
  return Object.assign({ changed: true }, result);
}

if (require.main === module) {
  (async () => {
    if (process.argv.includes('--check')) {
      const current = await health();
      const expected = expectedBridgeVersion();
      console.log(JSON.stringify({ expected, current, needsUpgrade: needsUpgrade(current.info, expected) }));
      return;
    }
    const result = await upgrade();
    if (!result.ok) process.exitCode = 1;
  })().catch(error => {
    log('unexpected upgrade failure: ' + String(error && error.stack || error));
    process.exitCode = 1;
  });
}

module.exports = {
  expectedBridgeVersion,
  needsUpgrade,
  health,
  portOpen,
  pidsOnPort,
  daemonPid,
  upgrade,
};
