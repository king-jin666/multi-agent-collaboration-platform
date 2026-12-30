const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const HTML = path.resolve(__dirname, '..', '多Agent协作创建与监控向导.html');

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForPageReady(client) {
  for (let i = 0; i < 60; i++) {
    const ready = await evaluate(client, `typeof App !== 'undefined' && typeof App.http !== 'undefined'`);
    if (ready) return;
    await delay(100);
  }
  throw new Error('Wizard page did not finish loading');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForDebugTarget(port) {
  for (let i = 0; i < 80; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      const target = targets.find(item => item.type === 'page' && item.webSocketDebuggerUrl);
      if (target) return target;
    } catch (error) {
      // Edge is still starting.
    }
    await delay(100);
  }
  throw new Error('Edge DevTools target did not become available');
}

function createCdpClient(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  const pending = new Map();
  let nextId = 1;

  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  });

  return {
    async open() {
      if (socket.readyState === WebSocket.OPEN) return;
      await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
      });
    },
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close() {
      socket.close();
    },
  };
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || result.exceptionDetails.exception?.description);
  }
  return result.result?.value;
}

test('hides the busy overlay while asking for the missing project root', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    App.mode = 'wizard';
    App.projName = 'CreateTaskMissingRootTest';
    App.projDir = { name: 'CreateTaskMissingRootTest' };
    localStorage.removeItem('ct_mcp_root_CreateTaskMissingRootTest');

    showBusy('正在整理开发方案…', '测试遮罩');
    document.getElementById('busyMask').style.display = 'flex';
    resolveWorkDir = async () => '';
    askProjectRoot = async () => {
      window.__busyVisibilityDuringPrompt =
        document.getElementById('busyMask')?.style.display || 'missing';
      return 'F:\\\\Desktop\\\\CreateTask';
    };

    const workDir = await ensureWorkDir();
    return {
      workDir,
      busyDuringPrompt: window.__busyVisibilityDuringPrompt,
      busyAfterPrompt: document.getElementById('busyMask')?.style.display || 'missing',
    };
  })()`);

  assert.deepEqual(outcome, {
    workDir: 'F:\\Desktop\\CreateTask',
    busyDuringPrompt: 'none',
    busyAfterPrompt: 'flex',
  });
});

test('answers the bridge health check without a missing helper', async () => {
  const originalCreateServer = http.createServer;
  let handler;
  http.createServer = callback => {
    handler = callback;
    return { on() {} };
  };

  try {
    delete require.cache[require.resolve('../bridge_server.js')];
    require('../bridge_server.js');
  } finally {
    http.createServer = originalCreateServer;
  }

  let statusCode;
  let body = '';
  const response = {
    setHeader() {},
    writeHead(code) {
      statusCode = code;
    },
    end(chunk = '') {
      body += chunk;
    },
  };

  await handler({ method: 'GET', url: '/health' }, response);

  assert.equal(statusCode, 200);
  assert.equal(JSON.parse(body).ok, true);
});

test('rejects a stale project directory with a recoverable error', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    const staleDir = {
      kind: 'directory',
      name: 'Agents',
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
      async *entries() {
        throw new DOMException(
          'A requested file or directory could not be found at the time an operation was processed.',
          'NotFoundError'
        );
      }
    };

    try {
      await ensureProjectDirAccess(staleDir);
      return { rejected: false };
    } catch (error) {
      return {
        rejected: true,
        name: error.name,
        recoverable: isProjectDirUnavailable(error),
        mentionsReselect: /重新选择/.test(error.message)
      };
    }
  })()`);

  assert.deepEqual(outcome, {
    rejected: true,
    name: 'ProjectDirUnavailableError',
    recoverable: true,
    mentionsReselect: true,
  });
});

test('offers directory reselection instead of a generic creation error', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    const staleDir = {
      kind: 'directory',
      name: 'Agents',
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
      async *entries() {
        throw new DOMException(
          'A requested file or directory could not be found at the time an operation was processed.',
          'NotFoundError'
        );
      }
    };
    const form = defForm();
    form.projectName = '售后智能体助手';
    form.description = '需求内容';
    form.tasks = [{ id: 'T1', name: '实现功能', deps: [], accept: '可运行', testMethod: '功能测试' }];
    form.assignment = { T1: 'codex' };
    App.mode = 'wizard';
    App.projDir = staleDir;
    App.wizard.form = form;
    App.wizard.editing = false;

    window.__recoveryCalled = '';
    window.__genericError = '';
    showProjectDirRecovery = async error => { window.__recoveryCalled = error.message; };
    toastAlert = (title) => { window.__genericError = title; };

    await confirmCreate();
    return {
      recoveryCalled: window.__recoveryCalled,
      genericError: window.__genericError,
    };
  })()`);

  assert.match(outcome.recoveryCalled, /重新选择项目文件夹/);
  assert.equal(outcome.genericError, '');
});

test('auto-dispatch can retry a task whose dispatch lease expired', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `({
    expired: shouldRetryStaleDispatch(
      { status: 'dispatched', leaseUntil: '2020-01-01T00:00:00.000Z' },
      Date.now(),
      false
    ),
    activeLease: shouldRetryStaleDispatch(
      { status: 'dispatched', leaseUntil: '2099-01-01T00:00:00.000Z' },
      Date.now(),
      false
    ),
    stillBusy: shouldRetryStaleDispatch(
      { status: 'dispatched', leaseUntil: '2020-01-01T00:00:00.000Z' },
      Date.now(),
      true
    )
  })`);

  const calls = await evaluate(client, `(async () => {
    const calls=[];
    App.http.online=true;
    App.wb={config:{},wbs:{tasks:[{id:'T1',name:'骨架',deps:[]}]},
      agents:{agents:[{id:'codex',name:'Codex'}],assignment:{T1:'codex'}},
      states:{codex:{status:'working',currentTask:'T1'}}, results:{},
      taskStates:{T1:{status:'dispatched',leaseUntil:'2020-01-01T00:00:00Z'}}};
    App.projDir={}; App.bridgeRoot='F:/Test';
    pollOnce=()=>{}; toast=()=>{};
    dispatchExecuteCore=async id=>{calls.push(id);};
    maybeAutoDispatch(); maybeAutoDispatch();
    await new Promise(r=>setTimeout(r,100));
    App.wb.taskStates.T1={status:'failed',updatedAt:'2020-01-01T00:00:00Z'};
    App.wb.states.codex.status='idle';App.dispatchAt={};
    maybeAutoDispatch();
    App.autoDispatch=false;
    await dispatchExecute('T2','codex',{automatic:true});
    await new Promise(r=>setTimeout(r,100));
    return calls;
  })()`);
  assert.deepEqual(calls, ['T1']);
  const recovered = await evaluate(client, `(async () => {
    const ds = App.wb.taskStates.T1 = {status:'working',agent:'codex',
      dispatchedAt:'2020-01-01T00:00:00Z',leaseUntil:'2020-01-01T00:05:00Z'};
    const state = App.wb.states.codex = {status:'done',taskStates:{T1:'done'},updatedAt:'2019-12-31T23:59:00Z'};
    let writes=0;
    writeTaskState=async()=>{writes++;};
    fsReadText=async()=>App.wb.handoffs.T1?'T1 交接单':'';
    App.wb.handoffs={T1:true};
    await reconcileTaskCompletionRecords();
    state.updatedAt='2020-01-01T00:03:00Z';
    App.wb.handoffs.T1=false;
    await reconcileTaskCompletionRecords();
    const before=writes;
    App.wb.handoffs.T1=true;
    await reconcileTaskCompletionRecords();
    await auditTaskCompletionEvidence();
    await auditTaskCompletionEvidence();
    const {status,resultRel}=App.wb.taskStates.T1;
    return {before,writes,status,resultRel};
  })()`);
  assert.deepEqual(recovered,{before:0,writes:2,status:'done',resultRel:'exchange/handoff/T1.md'});
  assert.deepEqual(outcome, {
    expired: true,
    activeLease: false,
    stillBusy: false,
  });
});

test('an execute call never falls back to the stale file bridge', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    App.http.online = true;
    App.http.outdated = false;
    App.bridge = { running: true, seq: 1, pending: {} };
    ensureWorkDir = async () => 'F:\\\\Desktop\\\\ServiceAgent';
    window.__usedFileFallback = false;
    bridgeCallFile = () => {
      window.__usedFileFallback = true;
      return Promise.resolve({ ok: true, result: 'unexpected' });
    };
    fetch = async () => { throw new TypeError('fetch failed'); };

    let errorText = '';
    try {
      await bridgeCall('claude', 'execute', '测试任务', 1);
    } catch (error) {
      errorText = error.message;
    }
    return {
      usedFileFallback: window.__usedFileFallback,
      errorText,
    };
  })()`);

  assert.equal(outcome.usedFileFallback, false);
  assert.match(outcome.errorText, /桥接/);
});

test('task execution waits for HTTP bridge readiness during a restart', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    App.http.online = false;
    App.http.outdated = false;
    App.bridge = { running: true, seq: 1, pending: {} };
    window.__healthChecks = 0;
    httpHealth = async () => {
      window.__healthChecks++;
      if (window.__healthChecks >= 2) App.http.online = true;
    };

    const ready = await waitForHttpBridgeReady(3000);
    return { ready, healthChecks: window.__healthChecks };
  })()`);

  assert.deepEqual(outcome, { ready: true, healthChecks: 2 });
});

test('normalizes agent issue values before rendering the monitor', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `({
    stringValue: normalizeIssues('无 git remote，未能 push'),
    objectValue: normalizeIssues({ message: '对象形式的问题' }),
    arrayValue: normalizeIssues(['重复问题', '重复问题', '另一个问题', null]),
    emptyValue: normalizeIssues(null)
  })`);

  assert.deepEqual(outcome, {
    stringValue: ['无 git remote，未能 push'],
    objectValue: ['对象形式的问题'],
    arrayValue: ['重复问题', '另一个问题'],
    emptyValue: [],
  });
});

test('cli-only auto assignment never chooses a GUI agent', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(() => {
    App.detected = {
      trea: { installed: true, kind: 'gui' },
      cursor: { installed: true, kind: 'cli' },
      codex: { installed: true, kind: 'cli' }
    };
    const agents = [
      { id: 'trea', name: 'Trae Work', enabled: true, capabilities: { ui: 5, coding: 4 } },
      { id: 'cursor', name: 'Cursor', enabled: true, capabilities: { ui: 4, coding: 5 } },
      { id: 'codex', name: 'Codex', enabled: true, capabilities: { ui: 3, coding: 5 } }
    ];
    return autoAgentFor(
      { id: 'T7', name: '功能实现：F3 响应式界面框架', deps: [], suggestedAgent: 'trea' },
      { executionPolicy: 'cli-only', agents, assignment: {} }
    );
  })()`);

  assert.equal(outcome, 'cursor');
});

test('migrates existing GUI task assignments to CLI agents once', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(() => {
    App.detected = {
      trea: { installed: true, kind: 'gui' },
      doubao: { installed: true, kind: 'gui' },
      cursor: { installed: true, kind: 'cli' },
      codex: { installed: true, kind: 'cli' }
    };
    const agentsDoc = {
      agents: [
        { id: 'trea', name: 'Trae Work', enabled: true, capabilities: { ui: 5 } },
        { id: 'doubao', name: '豆包 Work', enabled: true, capabilities: { documentation: 5 } },
        { id: 'cursor', name: 'Cursor', enabled: true, capabilities: { ui: 4, documentation: 3 } },
        { id: 'codex', name: 'Codex', enabled: true, capabilities: { ui: 3, documentation: 4 } }
      ],
      assignment: { T7: 'trea', T41: 'doubao' },
      roles: { demand: 'codex', devPlan: 'codex', decomposition: 'codex' }
    };
    const wbs = { tasks: [
      { id: 'T7', name: '功能实现：响应式界面框架' },
      { id: 'T41', name: '版本记录与交付' }
    ] };
    const migrated = migrateCliOnlyAssignments(agentsDoc, wbs);
    const second = migrateCliOnlyAssignments(migrated.agents, wbs);
    return {
      assignment: migrated.agents.assignment,
      enabled: Object.fromEntries(migrated.agents.agents.map(a => [a.id, a.enabled])),
      changed: migrated.changed,
      secondChanged: second.changed
    };
  })()`);

  assert.deepEqual(outcome, {
    assignment: { T7: 'cursor', T41: 'codex' },
    enabled: { trea: false, doubao: false, cursor: true, codex: true },
    changed: true,
    secondChanged: false,
  });
});

test('cli-only launcher excludes GUI applications', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(() => {
    App.detected = {
      trea: { installed: true, kind: 'gui' },
      doubao: { installed: true, kind: 'gui' },
      codex: { installed: true, kind: 'cli' }
    };
    const bat = startAgentsBat(
      { executionPolicy: 'cli-only' },
      { tasks: [] },
      { agents: [
        { id: 'trea', name: 'Trae Work', model: 'light' },
        { id: 'doubao', name: '豆包 Work', model: 'strong' },
        { id: 'codex', name: 'Codex', model: 'strong' }
      ] },
      '..'
    );
    return {
      containsTrae: /Trae CN|trae-cn/.test(bat),
      containsDoubao: /DoubaoWork/.test(bat),
      containsCodex: /Codex CLI/.test(bat)
    };
  })()`);

  assert.deepEqual(outcome, {
    containsTrae: false,
    containsDoubao: false,
    containsCodex: true,
  });
});

test('recovers a failed task when pass, handoff and commit evidence already exist', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `classifyRecoveryEvidence({
    resultText: '# T36 测试结果单\\n结论：通过\\n17 passed',
    handoffText: '# T36 交接单\\n分支 feat/T36\\n提交：18155d7\\n测试通过\\n覆盖内容命中、草稿排除、无上下文处理、关键词降级和三类角色权限。',
    taskState: { status: 'failed' }
  })`);

  assert.deepEqual(outcome, {
    action: 'mark_done',
    reason: '测试结果通过、交接单和提交记录均已存在',
    evidence: {
      resultPass: true,
      handoffPresent: true,
      commitPresent: true,
    },
  });
});

test('parses only supported main-agent recovery decisions', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `({
    valid: parseRecoveryDecision('\`\`\`json\\n{"action":"retry","agent":"codex","reason":"瞬时超时"}\\n\`\`\`'),
    unsupported: parseRecoveryDecision('{"action":"edit_code","agent":"codex","reason":"x"}'),
    missingAgent: parseRecoveryDecision('{"action":"reassign","reason":"换 Agent"}')
  })`);

  assert.deepEqual(outcome, {
    valid: { action: 'retry', agent: 'codex', reason: '瞬时超时' },
    unsupported: { action: 'needs_human', agent: '', reason: '主 Agent 返回了不受支持的动作' },
    missingAgent: { action: 'needs_human', agent: '', reason: '改派动作缺少目标 Agent' },
  });
});

test('limits automatic recovery to ten attempts with a thirty-minute cooldown', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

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
});

test('automatic recovery finalizes provable work without asking the main agent', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    App.projDir = { name: 'RecoveryTest' };
    App.wb = {
      config: { mainAgent: 'claude' },
      agents: {
        agents: [
          { id: 'claude', enabled: true },
          { id: 'codebuddy', enabled: true }
        ],
        assignment: { T1: 'codebuddy' }
      },
      wbs: { tasks: [{ id: 'T1', name: '测试任务', deps: [] }] },
      taskStates: { T1: { status: 'failed' } }
    };
    App.detected = {
      claude: { installed: true, kind: 'cli' },
      codebuddy: { installed: true, kind: 'cli' }
    };
    window.__recoveryWritten = [];
    window.__recoveryTaskState = null;
    window.__recoveryMainCalls = 0;
    fsReadJson = async (_dh, rel) => rel.indexOf('/recovery/') >= 0
      ? { attempts: 0, lastAt: '' }
      : { status: 'failed' };
    fsReadText = async (_dh, rel) => rel.indexOf('/results/') >= 0
      ? '结论：通过'
      : '# 交接单\\n提交：18155d7\\n分支 feat/T1\\n测试通过，改动和自测结果均已记录，可以交付后续依赖任务。';
    fsWriteJson = async (_dh, rel, value) => { window.__recoveryWritten.push({ rel, value }); };
    writeTaskState = async (_taskId, value) => { window.__recoveryTaskState = value; };
    pollOnce = async () => {};
    bridgeCall = async () => { window.__recoveryMainCalls++; return { ok: true, result: '{}' }; };

    await runAutomaticRecovery('T1', 'codebuddy', 'Agent call timeout');
    return {
      mainCalls: window.__recoveryMainCalls,
      taskStateStatus: window.__recoveryTaskState && window.__recoveryTaskState.status,
      recoveryLogs: window.__recoveryWritten.filter(x => x.rel.indexOf('/recovery/T1.json') >= 0).map(x => x.value)
    };
  })()`);

  assert.equal(outcome.mainCalls, 0);
  assert.equal(outcome.taskStateStatus, 'done');
  assert.equal(outcome.recoveryLogs.length, 1);
  assert.equal(outcome.recoveryLogs[0].action, 'mark_done');
  assert.equal(outcome.recoveryLogs[0].attempts, 1);
});

test('automatic recovery asks the main agent before reassigning an unproven failure', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    App.projDir = { name: 'RecoveryTest' };
    App.wb = {
      config: { mainAgent: 'claude' },
      agents: {
        agents: [
          { id: 'claude', name: 'Claude', enabled: true },
          { id: 'codex', name: 'Codex', enabled: true },
          { id: 'codebuddy', name: 'CodeBuddy', enabled: true }
        ],
        assignment: { T1: 'codebuddy' }
      },
      wbs: { tasks: [{ id: 'T1', name: '测试任务', deps: [] }] },
      taskStates: { T1: { status: 'failed' } }
    };
    App.detected = {
      claude: { installed: true, kind: 'cli' },
      codex: { installed: true, kind: 'cli' },
      codebuddy: { installed: true, kind: 'cli' }
    };
    window.__recoveryLog = null;
    window.__recoveryMainCalls = 0;
    fsReadJson = async (_dh,rel) => rel.endsWith('/agents.json') ? structuredClone(App.wb.agents) : { attempts: 0, lastAt: '' };
    fsReadText = async () => '';
    fsWriteText = async (_dh,rel,text) => {
      if(rel.endsWith('/inbox/T1.md')) window.__recoveryCard=text;
    };
    fsWriteJson = async (_dh, rel, value) => {
      if (rel.indexOf('/recovery/T1.json') >= 0) window.__recoveryLog = value;
    };
    writeTaskState = async () => {};
    pollOnce = async () => {};
    dispatchExecute = async () => {};
    bridgeCall = async (_agent, mode) => {
      window.__recoveryMainCalls++;
      return { ok: true, result: '{"action":"reassign","agent":"codex","reason":"CodeBuddy 持续超时"}' };
    };

    const result = await runAutomaticRecovery('T1', 'codebuddy', 'Agent call timeout');
    return {
      result,
      mainCalls: window.__recoveryMainCalls,
      stamped: window.__recoveryCard?.includes('agentId = codex'),
      assignment: App.wb.agents.assignment.T1,
      recoveryAction: window.__recoveryLog && window.__recoveryLog.action,
      recoveryTarget: window.__recoveryLog && window.__recoveryLog.targetAgent
    };
  })()`);

  assert.deepEqual(outcome, {
    result: { handled: true, action: 'reassign', agent: 'codex' },
    mainCalls: 1,
    stamped: true,
    assignment: 'codex',
    recoveryAction: 'reassign',
    recoveryTarget: 'codex',
  });
});

test('stale agent working state does not block a different ready task', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `({
    emptyCurrent: agentStateBlocksTask({ status: 'working', currentTask: '' }, 'T39', false),
    oldCurrent: agentStateBlocksTask({ status: 'working', currentTask: 'T35' }, 'T39', false),
    sameCurrent: agentStateBlocksTask({ status: 'working', currentTask: 'T39' }, 'T39', false),
    needConfirm: agentStateBlocksTask(
      { status: 'need_confirm', currentTask: 'T39', needsConfirm: { taskId: 'T39' } },
      'T39',
      false
    ),
    resumed: agentStateBlocksTask({ status: 'working', currentTask: 'T39' }, 'T39', true)
  })`);

  assert.deepEqual(outcome, {
    emptyCurrent: false,
    oldCurrent: false,
    sameCurrent: true,
    needConfirm: true,
    resumed: false,
  });
});

test('patrol finds a ready CLI task while excluding its dependent task', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(() => {
    App.detected = {
      cursor: { installed: true, kind: 'cli' },
      codex: { installed: true, kind: 'cli' }
    };
    App.wb = {
      config: {},
      wbs: { tasks: [
        { id: 'T38', name: '测试 F16', deps: [] },
        { id: 'T39', name: '集成联调', deps: ['T38'] },
        { id: 'T40', name: '回归验收', deps: ['T39'] }
      ] },
      agents: {
        agents: [
          { id: 'cursor', name: 'Cursor', enabled: true },
          { id: 'codex', name: 'Codex', enabled: true }
        ],
        assignment: { T38: 'codex', T39: 'cursor', T40: 'codex' }
      },
      states: {
        cursor: { status: 'working', currentTask: '', taskStates: {} },
        codex: { status: 'idle', currentTask: '', taskStates: { T38: 'done' } }
      },
      taskStates: { T38: { status: 'done' } },
      results: { T38: { pass: true, total: 1, passed: 1, failed: 0, skipped: 0, passRate: 100 } },
      handoffs: { T38: true }
    };
    App.dispatchBusy = {};
    return findPatrolReadyTasks().map(t => t.id);
  })()`);

  assert.deepEqual(outcome, ['T39']);
});

test('GUI task clipboard contains only the task card for non-MCP agents', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(() => {
    const card = '# 任务单\\n- 任务ID：T41\\n- 任务名称：版本记录与交付';
    const payload = guiOnboardPayload('qianwen', 'T41', card);
    const restamped = stampTaskCardAgent(
      '# 任务单\\n- 任务ID：T41\\n- 负责Agent：豆包 Work（agentId = doubao）\\n- 验收标准：完整',
      '千问工作',
      'qianwen'
    );
    return {
      exact: payload === card,
      hasPreamble: /请整段粘贴/.test(payload),
      hasReplyInstruction: /完成后请回复/.test(payload),
      correctedAgent: /负责Agent：千问工作（agentId = qianwen）/.test(restamped),
      removedOldAgent: !/豆包 Work/.test(restamped)
    };
  })()`);

  assert.deepEqual(outcome, {
    exact: true,
    hasPreamble: false,
    hasReplyInstruction: false,
    correctedAgent: true,
    removedOldAgent: true,
  });

  await t.test('manual T22 dispatch persists the chosen owner and respects real claims', async () => {
    const result = await evaluate(client, `(async()=>{
      $('app').innerHTML=$('tpl-work').innerHTML;
      const agents={agents:[{id:'cursor',name:'Cursor'},{id:'claude',name:'Claude Code'}],assignment:{T22:'cursor'}};
      const now=new Date().toISOString();
      const card={agent:'cursor',status:'dispatched',mode:'card',claimedBy:'cursor',note:'已派发任务卡（GUI）',
        dispatchedAt:now,startedAt:now,updatedAt:now,leaseUntil:new Date(Date.now()+300000).toISOString()};
      const wb=App.wb={agents,wbs:{tasks:[{id:'T22',name:'界面',deps:[]}]},config:{},results:{},
        states:{cursor:{status:'working',currentTask:'T22',updatedAt:'2020-01-01'}},taskStates:{T22:card}};
      const files={[WF('agents.json')]:JSON.stringify(agents),[WF('state/task/T22.json')]:JSON.stringify(card),
        [WF('exchange/inbox/T22.md')]:'- 负责Agent：Cursor（agentId = cursor）\\n5. 汇报：同步更新 .workspace/state/cursor.json'};
      App.projDir={}; App.autoDispatch=false; App.running=false; App.http.online=true; App.http.outdated=false;
      App.detected={cursor:{kind:'cli',installed:true},claude:{kind:'cli',installed:true}};
      fsReadText=async(d,p)=>files[p]; fsWriteText=async(d,p,v)=>{files[p]=v;};
      ensureWorkDir=async()=>'F:/test'; waitForHttpBridgeReady=async()=>true; updateGraphData=()=>{};
      const calls=[],errors=[];
      toastAlert=(msg,detail)=>{if(msg.includes('派发异常')) errors.push(detail);};
      bridgeCall=async(a,m,p)=>{calls.push(a);return {busy:true,error:'busy'};};
      const choose=async()=>{
        await openDispatch('T22');
        const sel=$('dpAgent');sel.value='claude';sel.onchange();await $('dpGo').onclick();
      };
      await choose();
      const rolledBack=(await fsReadJson(null,WF('agents.json'))).assignment.T22==='cursor'&&
        files[WF('exchange/inbox/T22.md')].includes('state/cursor.json');
      const state=WF('state/task/T22.json');
      files[state]=JSON.stringify({...card,mode:'execute'});
      await choose();
      files[state]=JSON.stringify({...card,dispatchedAt:new Date(Date.now()+2000).toISOString()});
      await choose();
      const attempts=calls.length;
      files[state]=JSON.stringify(card);
      let prompt,active;
      bridgeCall=async(a,m,p)=>{
        calls.push(a);prompt=p;
        active=['cursor','claude'].map(id=>displayAgentState(wb,id).currentTask);
        return {ok:true,result:'ok'};
      };
      await choose();
      const owner=document.querySelector('#taskList .ag-chip')?.textContent;
      const groups=[...document.querySelectorAll('#agentList .agent-card')].map(el=>!!el.querySelector('.ag-chip'));
      wb.agents=await fsReadJson(null,WF('agents.json'));
      await openDispatch('T22');
      const quotaFallback=isCliExecutionFailure('Agent 无输出: Weekly usage limit reached.');
      return {errors,rolledBack,attempts,calls,owner,groups,next:$('dpAgent').value,active,quotaFallback,
        saved:wb.agents.assignment.T22,record:JSON.parse(files[state]).agent,
        correct:[prompt,files[WF('exchange/inbox/T22.md')]].every(x=>x&&x.includes('agentId = claude')&&
          x.includes('state/claude.json')&&!x.includes('state/cursor.json'))};
    })()`);
    assert.deepEqual(result,{errors:[],rolledBack:true,attempts:1,calls:['claude','claude'],owner:'Claude Code',
      groups:[false,true],next:'claude',saved:'claude',record:'claude',correct:true,active:['','T22'],quotaFallback:false});
    const gui=await evaluate(client,`(async()=>{
      $('dpCancel').click();
      const state=WF('state/task/T22.json'),wb=App.wb;
      const write=fsWriteText;
      fsWriteText=async(d,p,v)=>{if(p===state) throw Error('read only');await write(d,p,v);};
      await dispatchExecute('T22','cursor');
      const restored=(await fsReadJson(null,WF('agents.json'))).assignment.T22;
      fsWriteText=write;
      App.detected.cursor.kind='gui';wb.config.executionPolicy='mixed';
      ensureGuiRoot=async()=>'F:/test';
      bridgeCall=async()=>({ok:true});
      navigator.clipboard.writeText=async()=>{throw Error('Document is not focused');};
      document.hasFocus=()=>true;
      await openDispatch('T22');
      $('dpAgent').value='cursor';$('dpAgent').onchange();
      await $('dpGo').onclick();
      const ds=await fsReadJson(null,state);
      const copy=document.querySelector('[data-manual-agent="cursor"] button');
      return {restored,owner:wb.agents.assignment.T22,pending:pendingGuiCard(ds),claimed:ds.claimedBy,
        manualCopy:!!copy?.textContent.includes('点击复制'),label:document.querySelector('#taskList .ag-chip').textContent};
    })()`);
    assert.deepEqual(gui,{restored:'claude',owner:'cursor',pending:true,claimed:'',manualCopy:true,label:'Cursor'});
  });
});

test('completion gates distinguish verified success from failed work', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-edge-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      // Edge can briefly retain the temporary profile after its process exits.
    }
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  await t.test('explicit failure text is never accepted as success', async () => {
    const outcome = await evaluate(client, `(() => ({
      readonly: isExplicitAgentFailure('T2 未能执行：当前文件系统为只读沙箱，无法创建工程骨架'),
      missingResult: isExplicitAgentFailure('测试结果单缺失，无法完成'),
      nonzeroExit: isExplicitAgentFailure('任务输出看似完成', 7),
      success: isExplicitAgentFailure('任务已完成，测试 124/124 全部通过', 0)
    }))()`);
    assert.deepEqual(outcome, { readonly: true, missingResult: true, nonzeroExit: true, success: false });
  });

  await t.test('test reports require zero failures, zero skips and 100 percent', async () => {
    const outcome = await evaluate(client, `(() => {
      const full = parseTestReportText('# 测试结果单\\n- 总数：3\\n- 通过：3\\n- 失败：0\\n- 跳过：0\\n- 结论：通过');
      const failure = parseTestReportText('# 测试结果单\\n- 总数：3\\n- 通过：2\\n- 失败：1\\n- 跳过：0\\n- 结论：不通过');
      const skipped = parseTestReportText('# 测试结果单\\n- 总数：3\\n- 通过：2\\n- 失败：0\\n- 跳过：1\\n- 结论：通过');
      const malformed = parseTestReportText('# 测试结果单\\n- 结论：通过');
      return { full, failure, skipped, malformed };
    })()`);
    assert.equal(outcome.full.pass, true);
    assert.equal(outcome.full.passRate, 100);
    assert.equal(outcome.failure.pass, false);
    assert.equal(outcome.failure.rerunOnly, false);
    assert.equal(outcome.skipped.pass, false);
    assert.equal(outcome.skipped.rerunOnly, true);
    assert.equal(outcome.malformed.artifactComplete, false);
    assert.equal(outcome.malformed.rerunOnly, true);
  });

  await t.test('missing test evidence blocks task acceptance and project completion', async () => {
    const outcome = await evaluate(client, `(() => {
      const dev = { id: 'T1', name: '功能实现：登录', deps: [] };
      const testTask = { id: 'T2', name: '测试：登录', deps: ['T1'], repairTo: 'T1' };
      App.wb = {
        config: { baseline: { permissions:'轻量', registration:'延后', logging:'必须', i18n:'延后', version:'必须' } },
        wbs: { tasks: [dev, testTask] },
        agents: {
          agents: [{ id: 'codex', name: 'Codex', enabled: true }],
          assignment: { T1: 'codex', T2: 'codex' }
        },
        states: { codex: { status: 'idle', taskStates: { T1: 'done', T2: 'done' } } },
        taskStates: { T1: { status: 'done' }, T2: { status: 'done' } },
        handoffs: { T1: true, T2: true },
        results: {}
      };
      const verified = { ok: true, checks: [
        { id: 'build', pass: true },
        { id: 'release', pass: true },
        { id: 'start', pass: true }
      ] };
      verified.completionKey = projectVerificationKey();
      const missing = { dev: taskAccepted(dev), test: taskAccepted(testTask), project: projectCompletionState(App.wb, verified) };
      App.wb.results.T2 = parseTestReportText('- 总数：1\\n- 通过：1\\n- 失败：0\\n- 跳过：0\\n- 结论：通过');
      verified.completionKey = projectVerificationKey();
      const progressWithoutDelivery = projectProgressPercent(App.wb);
      App.wb.verification = verified;
      const complete = {
        test: taskAccepted(testTask),
        project: projectCompletionState(App.wb, verified),
        progress: projectProgressPercent(App.wb),
        progressWithoutDelivery
      };
      return { missing, complete };
    })()`);
    assert.deepEqual(outcome.missing, { dev: true, test: false, project: false });
    assert.deepEqual(outcome.complete, { test: true, project: true, progress: 100, progressWithoutDelivery: 99 });
  });

  await t.test('release verification and task skills are explicit', async () => {
    const outcome = await evaluate(client, `(() => ({
      release: releaseGatePassed({ ok: true, checks: [
        { id: 'build', pass: true },
        { id: 'release', pass: true },
        { id: 'start', pass: true }
      ] }),
      requirements: taskSkillPath({ name: '需求确认' }),
      plan: taskSkillPath({ name: '设计方案' }),
      delivery: taskSkillPath({ name: '单元测试' }),
      skillFiles: projectSkillFiles().map(item => item.path),
      mcpGate: MCP_SERVER_PS1.includes('function TestResultPass') && MCP_SERVER_PS1.includes('拒绝标记'),
      docSections: devDocHasSections('## 1 软件功能与 LLD\\n## 2 开发计划、分支与工程规范\\n## 3 测试、联调与调试\\n## 4 验收、发布与运行')
    }))()`);
    assert.deepEqual(outcome, {
      release: true,
      requirements: 'Agents/WorkFolder/.workspace/skills/requirements-writing/SKILL.md',
      plan: 'Agents/WorkFolder/.workspace/skills/development-plan/SKILL.md',
      delivery: 'Agents/WorkFolder/.workspace/skills/development-delivery/SKILL.md',
      skillFiles: [
        'skills/requirements-writing/SKILL.md',
        'skills/development-plan/SKILL.md',
        'skills/development-delivery/SKILL.md',
        'skills/README.md',
      ],
      mcpGate: true,
      docSections: true,
    });
  });

  await t.test('verified completion opens a launch prompt and invokes project-start', async () => {
    const outcome = await evaluate(client, `(async () => {
      const dev = { id: 'T1', name: '功能实现：登录', deps: [] };
      const testTask = { id: 'T2', name: '测试：登录', deps: ['T1'], repairTo: 'T1' };
      App.projName = 'CompletionModalTest';
      App.wb = {
        config: { baseline: { permissions:'轻量', registration:'延后', logging:'必须', i18n:'延后', version:'必须' } },
        wbs: { tasks: [dev, testTask] },
        agents: { agents: [{ id: 'codex', name: 'Codex', enabled: true }], assignment: { T1: 'codex', T2: 'codex' } },
        states: { codex: { status: 'done', taskStates: { T1: 'done', T2: 'done' } } },
        taskStates: {
          T1: { status: 'done', finishedAt: '2026-11-16T00:00:00.000Z' },
          T2: { status: 'done', finishedAt: '2026-11-16T00:01:00.000Z' }
        },
        handoffs: { T1: true, T2: true },
        results: { T2: { pass: true, total: 1, passed: 1, failed: 0, skipped: 0, passRate: 100 } }
      };
      const verification = {
        ok: true,
        completionKey: projectVerificationKey(),
        checks: [
          { id: 'build', pass: true, detail: 'build ok' },
          { id: 'release', pass: true, detail: 'release ok' },
          { id: 'start', pass: true, detail: 'start ok' }
        ]
      };
      App.wb.verification = verification;
      App.http.outdated = false;
      localStorage.removeItem('ct_completion_seen_CompletionModalTest');
      showProjectCompletionModal(verification);
      const modalText = document.getElementById('modalArea').innerText;
      const hasStartButton = !!document.getElementById('completionStart');
      document.getElementById('completionLater').click();
      const calls = [];
      bridgeCall = async (agent, mode, prompt, timeout, extra) => {
        calls.push({ agent, mode, timeout, extra });
        return { ok: true, result: { pid: 123, log: 'runtime.log' } };
      };
      ensureWorkDir = async () => 'F:\\\\Desktop\\\\CompletionModalTest';
      await startCurrentProject();
      return {
        hasCompletionText: /项目开发已完成并通过交付验证/.test(modalText),
        hasStartButton,
        calls
      };
    })()`);
    assert.equal(outcome.hasCompletionText, true);
    assert.equal(outcome.hasStartButton, true);
    assert.deepEqual(outcome.calls, [{
      agent: 'system',
      mode: 'project-start',
      timeout: 60,
      extra: { root: 'F:\\Desktop\\CompletionModalTest' },
    }]);
  });

  await t.test('final report aggregates only verified 100 percent test results', async () => {
    const outcome = await evaluate(client, `(async () => {
      App.projName = 'FinalReportTest';
      App.projDir = { name: 'FinalReportTest' };
      App.wb = {
        wbs: { tasks: [
          { id: 'T1', name: '功能实现：登录' },
          { id: 'T2', name: '测试：登录', repairTo: 'T1' },
          { id: 'T3', name: '集成联调' }
        ] },
        results: {
          T2: { pass: true, total: 3, passed: 3, failed: 0, skipped: 0, passRate: 100 },
          T3: { pass: true, total: 2, passed: 2, failed: 0, skipped: 0, passRate: 100 }
        }
      };
      const writes = [];
      fsWriteText = async (dir, rel, text) => writes.push({ rel, text });
      const md = await writeFinalTestReport({ checks: [
        { id: 'build', pass: true, detail: 'build ok' },
        { id: 'release', pass: true, detail: 'release ok' },
        { id: 'start', pass: true, detail: 'start ok' }
      ] });
      return {
        hasTotal: /- 总数：5/.test(md),
        hasPassed: /- 通过：5/.test(md),
        hasConclusion: /- 结论：通过/.test(md),
        paths: writes.map(item => item.rel)
      };
    })()`);
    assert.deepEqual(outcome, {
      hasTotal: true,
      hasPassed: true,
      hasConclusion: true,
      paths: ['测试报告.md', 'Agents/WorkFolder/.workspace/testing/测试报告.md'],
    });
  });

  await t.test('planning and delivery artifacts are generated under the workspace', async () => {
    const outcome = await evaluate(client, `(async () => {
      App.projDir = { name: 'ArtifactTest' };
      const writes = [];
      fsWriteText = async (dir, rel, text) => writes.push({ rel, text });
      const plan = '# 方案\\n## 3 技术选型与 ADR\\n- ADR-1\\n## 4 HLD 分层模块与职责\\n- 分层\\n## 5 领域模型与数据模型\\n- 模型\\n## 6 接口契约与错误模型\\n- API\\n## 7 非功能设计、风险与 POC\\n- NFR\\n## 8 WBS 与需求追踪\\n- T1\\n## 9 关键路径、里程碑与迭代计划\\n- 里程碑';
      await writeDevPlanArtifacts({ projectName: 'ArtifactTest' }, plan);
      await writeDeliveryArtifacts({ projectName: 'ArtifactTest' }, '# 开发文档');
      return writes.map(item => item.rel);
    })()`);
    assert.deepEqual(outcome, [
      'Agents/WorkFolder/.workspace/design/HLD.md',
      'Agents/WorkFolder/.workspace/design/domain-model.md',
      'Agents/WorkFolder/.workspace/design/interface-spec.md',
      'Agents/WorkFolder/.workspace/design/nfr.md',
      'Agents/WorkFolder/.workspace/design/adr/ADR-0001.md',
      'Agents/WorkFolder/.workspace/planning/project-plan.md',
      'Agents/WorkFolder/.workspace/planning/iteration-plan.md',
      'Agents/WorkFolder/.workspace/delivery/LLD.md',
      'Agents/WorkFolder/.workspace/delivery/engineering-standard.md',
      'Agents/WorkFolder/.workspace/delivery/test-plan.md',
      'Agents/WorkFolder/.workspace/delivery/release-checklist.md',
    ]);
  });

  await t.test('outdated bridge starts the hidden upgrade protocol even when file bridge looks online', async () => {
    const outcome = await evaluate(client, `(() => {
      const originalCreate = document.createElement.bind(document);
      const originalAppend = document.body.appendChild.bind(document.body);
      let protocolUrl = '';
      document.createElement = tag => tag === 'iframe'
        ? { style:{}, setAttribute(){}, remove(){}, set src(value){ protocolUrl = value; }, get src(){ return protocolUrl; } }
        : originalCreate(tag);
      document.body.appendChild = () => {};
      App.bridge.running = true;
      App.http = { online:true, outdated:true, version:4, warned:false, upgrading:false, upgradeAttempts:0, upgradeNextAt:0 };
      const launched = autoLaunchBridge(true);
      document.createElement = originalCreate;
      document.body.appendChild = originalAppend;
      return { launched, protocolUrl };
    })()`);
    assert.deepEqual(outcome, { launched: true, protocolUrl: 'createtask://start' });
  });

  await t.test('WBS edits invalidate stale task evidence and missing tests respect dependencies', async () => {
    const outcome = await evaluate(client, `(() => {
      const oldTasks = [{ id:'T19', name:'功能实现：单位换算', deps:[], repairTo:'' }, { id:'T20', name:'集成联调', deps:['T19'], repairTo:'' }];
      const sameTasks = JSON.parse(JSON.stringify(oldTasks));
      const changedTasks = JSON.parse(JSON.stringify(oldTasks));
      changedTasks[0].name = '功能实现：新版单位换算';
      const dev = changedTasks[0];
      const testTask = changedTasks[1];
      App.wb = {
        config: { constraints: { fixRound: 3 } },
        wbs: { tasks: [dev, testTask] },
        agents: { assignment: { T19:'codex', T20:'claude' }, agents: [
          { id:'codex', name:'Codex', enabled:true },
          { id:'claude', name:'Claude', enabled:true }
        ] },
        states: {
          codex:{ status:'idle', taskStates:{ T19:'idle' } },
          claude:{ status:'idle', taskStates:{ T20:'idle' } }
        },
        taskStates: {
          T19:{ status:'idle' },
          T20:{ status:'failed', missingResultRetryCount:0, nextRetryAt:'2026-01-01T00:00:00.000Z' }
        },
        results: { T20:{ pass:false, missing:true, artifactComplete:false, rerunOnly:true, total:0, passed:0, failed:0, skipped:0 } },
        handoffs: {}
      };
      const blockedByDependency = canAutoRetryTest(testTask, Date.now());
      App.wb.states.codex.taskStates.T19 = 'done';
      App.wb.taskStates.T19 = { status:'done' };
      App.wb.handoffs.T19 = true;
      const allowedWhenReady = canAutoRetryTest(testTask, Date.now());
      return {
        same: taskPlanSignature(oldTasks) === taskPlanSignature(sameTasks),
        changed: taskPlanSignature(oldTasks) !== taskPlanSignature(changedTasks),
        blockedByDependency,
        allowedWhenReady
      };
    })()`);
    assert.deepEqual(outcome, {
      same: true,
      changed: true,
      blockedByDependency: false,
      allowedWhenReady: true,
    });
  });

  await t.test('new dispatch clears stale completion timestamps and exposes active task', async () => {
    const outcome = await evaluate(client, `(() => {
      const next = nextTaskState(
        { taskId:'T1', status:'failed', startedAt:'2026-11-16T12:09:40.384Z', finishedAt:'2026-11-17T04:05:16.635Z', result:'旧失败', resultRel:'old.md' },
        { status:'dispatched', agent:'codex', note:'已派发' },
        '2026-11-17T04:06:16.997Z'
      );
      App.wb = {
        config:{}, agents:{ assignment:{ T1:'codex' }, agents:[{ id:'codex', enabled:true }] },
        states:{ codex:{ status:'idle', taskStates:{ T1:'idle' } } },
        taskStates:{ T1:{ status:'dispatched', agent:'codex' } },
        wbs:{ tasks:[{ id:'T1', name:'工程骨架初始化', deps:[] }] },
        results:{}, handoffs:{}
      };
      return { next, active: projectActiveTaskSummary(App.wb) };
    })()`);
    assert.equal(outcome.next.startedAt, '2026-11-17T04:06:16.997Z');
    assert.equal(outcome.next.finishedAt, '');
    assert.equal(outcome.next.result, '');
    assert.equal(outcome.active, 'T1 执行中');
  });

  await t.test('new projects carry formal baseline and initial version', async () => {
    const outcome = await evaluate(client, `(() => {
      const form = DEFAULT_FORM();
      const doc = buildRequirementsMd(form);
      return { baseline: form.baseline, version: form.version, hasBaselineDoc: /正式系统基线/.test(doc), hasVersionDoc: /V1\.0\.0\.0/.test(doc) };
    })()`);
    assert.deepEqual(outcome, {
      baseline: { permissions:'轻量', registration:'延后', logging:'必须', i18n:'延后可扩展', version:'必须' },
      version: 'V1.0.0.0',
      hasBaselineDoc: true,
      hasVersionDoc: true,
    });
  });

  await t.test('approved agent request registers a disabled workspace agent', async () => {
    const outcome = await evaluate(client, `(async () => {
      const writes = [];
      App.projDir = { name:'AgentRequestTest' };
      App.wb = { agents:{ agents:[], assignment:{} }, states:{} };
      fsWriteJson = async (_dir, rel, value) => writes.push({ rel, value });
      fsWriteText = async (_dir, rel, text) => writes.push({ rel, text });
      fsDir = async (_dir, rel) => writes.push({ rel, dir:true });
      const result = await applyAgentRequest({ agentId:'UI Reviewer', reason:'缺少 UI 审查能力' });
      return { result, agent:App.wb.agents.agents[0], paths:writes.map(x => x.rel) };
    })()`);
    assert.equal(outcome.result.applied, true);
    assert.equal(outcome.agent.id, 'uireviewer');
    assert.equal(outcome.agent.enabled, false);
    assert.deepEqual(outcome.paths, [
      'Agents/WorkFolder/.workspace/agents.json',
      'Agents/uireviewer',
      'Agents/uireviewer/README.md',
      'Agents/WorkFolder/.workspace/state/uireviewer.json',
    ]);
  });

  await t.test('CLI dispatch instructions stop after one task', async () => {
    const outcome = await evaluate(client, `(() => ({
      taskCard: TASK_TEMPLATE,
      launch: AGENT_LAUNCH.codex.join('\\n'),
      hasSingleTaskRule: /本次派发只执行当前任务/.test(TASK_TEMPLATE),
      hasExitRule: /finish only the current task and exit/.test(AGENT_LAUNCH.codex.join('\\n'))
    }))()`);
    assert.equal(outcome.hasSingleTaskRule, true);
    assert.equal(outcome.hasExitRule, true);
    assert.doesNotMatch(outcome.taskCard, /完成后不要结束会话/);
  });
});

test('project runtime verification executes real build and launch checks', async t => {
  delete require.cache[require.resolve('../bridge_server.js')];
  const bridge = require('../bridge_server.js');
  assert.equal(typeof bridge.verifyProjectRuntime, 'function');
  assert.equal(bridge.VERSION, 10);
  assert.ok(bridge.CLI_SPECS.codex.args.includes('workspace-write'));

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-runtime-test-'));
  const runtimeDir = path.join(root, 'Agents', 'WorkFolder', '.workspace', 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'Release'), { recursive: true });
  t.after(async () => {
    await delay(300);
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) {
      // Windows may release a just-killed child process handle a little later.
    }
  });

  const manifestPath = path.join(runtimeDir, 'run.json');
  fs.writeFileSync(manifestPath, '\uFEFF' + JSON.stringify({
    build: {
      program: process.execPath,
      args: ['-e', "require('fs').writeFileSync('Release/entry.txt','ok')"],
      cwd: '.',
      timeoutSec: 10,
    },
    release: { entry: 'Release/entry.txt' },
    launch: {
      program: process.execPath,
      args: ['-e', 'setTimeout(()=>{}, 1500)'],
      cwd: 'Release',
      aliveMs: 200,
      readyTimeoutSec: 2,
    },
  }, null, 2));

  const success = await bridge.verifyProjectRuntime(root, 'tasks-v1');
  assert.equal(success.ok, true);
  assert.equal(success.completionKey, 'tasks-v1');
  assert.deepEqual(
    success.checks.filter(check => ['build', 'release', 'start'].includes(check.id)).map(check => [check.id, check.pass]),
    [['build', true], ['release', true], ['start', true]],
  );

  const started = await bridge.startProjectRuntime(root);
  assert.equal(started.ok, true);
  assert.equal(typeof started.result.pid, 'number');
  try { process.kill(started.result.pid); } catch (error) {}
  await delay(200);

  const failedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').trim());
  failedManifest.build.args = ['-e', 'process.exit(7)'];
  fs.writeFileSync(manifestPath, JSON.stringify(failedManifest, null, 2));
  const failure = await bridge.verifyProjectRuntime(root);
  assert.equal(failure.ok, false);
  assert.equal(failure.checks.find(check => check.id === 'build').pass, false);

  failedManifest.build.cwd = '..';
  fs.writeFileSync(manifestPath, JSON.stringify(failedManifest, null, 2));
  const unsafe = await bridge.verifyProjectRuntime(root);
  assert.equal(unsafe.ok, false);
  assert.match(unsafe.error, /cwd|项目根|outside/i);

  fs.writeFileSync(manifestPath, JSON.stringify({
    build: { program: process.execPath, args: ['-e', 'process.exit(0)'], cwd: '.', timeoutSec: 10 },
    release: { entry: 'Release/entry.txt' },
    launch: { program: process.execPath, args: ['-e', 'process.exit(0)'], cwd: 'Release', aliveMs: 50, allowQuickExit: true }
  }, null, 2));
  await new Promise(resolve => bridge.server.listen(0, '127.0.0.1', resolve));
  t.after(() => bridge.server.close());
  const address = bridge.server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'runtime-http-test', mode: 'project-verify', root, completionKey: 'http-key' }),
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.result.ok, true);
  assert.equal(body.result.completionKey, 'http-key');
});

test('bridge retries a transient CLI version probe before rejecting the call', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-cli-probe-test-'));
  const cliPath = path.join(root, 'codex.cmd');
  const markerPath = path.join(root, 'first-probe.marker');
  fs.writeFileSync(cliPath, [
    '@echo off',
    `if "%~1"=="--version" (`,
    `  if not exist "${markerPath}" (`,
    `    echo first>"${markerPath}"`,
    '    powershell -NoProfile -Command "Start-Sleep -Milliseconds 200"',
    '  )',
    '  echo fake-codex 1.0.0',
    '  exit /b 0',
    ')',
    'echo fake-response',
  ].join('\r\n'));
  const previous = process.env.CREATETASK_CLI_CODEX;
  process.env.CREATETASK_CLI_CODEX = cliPath;
  delete require.cache[require.resolve('../bridge_server.js')];
  const bridge = require('../bridge_server.js');
  t.after(() => {
    if (previous === undefined) delete process.env.CREATETASK_CLI_CODEX;
    else process.env.CREATETASK_CLI_CODEX = previous;
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (error) {}
  });

  const detected = bridge.detectAgents();
  await bridge.probeOne({ id: 'codex' }, { codex: detected.codex }, 50);
  assert.equal(bridge.detectAgents().codex.cliOk, false);

  const outcome = await bridge.runAgent({
    agent: 'codex',
    mode: 'chat',
    prompt: 'hello',
    workDir: root,
    timeoutSec: 5,
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.result, 'fake-response');
});

test('execute locks task and agent independently and reaps orphan processes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-job-'));
  const cli = path.join(root, 'fake.cmd');
  const previous = process.env.CREATETASK_CLI_CODEX;
  t.after(() => {
    if (previous === undefined) delete process.env.CREATETASK_CLI_CODEX;
    else process.env.CREATETASK_CLI_CODEX = previous;
    delete require.cache[require.resolve('../bridge_server.js')];
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  fs.writeFileSync(cli, '@echo off\r\n"' + process.execPath + '" worker.js\r\n');
  fs.writeFileSync(path.join(root, 'worker.js'), `
    const child = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], {stdio:'ignore'});
    child.unref();
    console.log(process.env.DOTNET_PROCESSOR_COUNT,process.env.MSBUILDDISABLENODEREUSE,child.pid);
    if(require('fs').readFileSync(0,'utf8')==='hang') setTimeout(()=>{},30000);
  `);
  process.env.CREATETASK_CLI_CODEX = cli;
  delete require.cache[require.resolve('../bridge_server.js')];
  const { runAgent, server } = require('../bridge_server.js');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const req = { mode:'execute', taskId:'T1', agent:'codex', workDir:root, prompt:'hang', timeoutSec:6 };
  const first = runAgent(req);
  assert.equal((await runAgent({...req,agent:'cursor',workDir:root.toUpperCase()})).busy, true);
  assert.equal((await runAgent({...req,taskId:'T2'})).busy, true);
  assert.match((await first).error, /timeout/);
  const response = await fetch('http://127.0.0.1:'+server.address().port+'/call', {
    method: 'POST', body: JSON.stringify({...req,prompt:'ok',timeoutSec:15})
  });
  assert.equal(response.headers.get('transfer-encoding'),'chunked');
  const result = await response.json();
  assert.equal(result.ok, true, result.error);
  assert.match(result.result, /^1 1 [0-9]+$/);
  await delay(300);
  assert.throws(() => process.kill(Number(result.result.split(' ')[2]), 0), {code:'ESRCH'});
});

test('bridge upgrade helpers detect stale and current protocol versions', () => {
  delete require.cache[require.resolve('../bridge_upgrade.js')];
  const upgrade = require('../bridge_upgrade.js');
  assert.equal(upgrade.expectedBridgeVersion(), 10);
  assert.equal(upgrade.needsUpgrade({ server: 'createtask-bridge', version: 9 }, 10), true);
  assert.equal(upgrade.needsUpgrade({ server: 'createtask-bridge', version: 7 }, 9), true);
  assert.equal(upgrade.needsUpgrade({ server: 'createtask-bridge', version: 8 }, 9), true);
  assert.equal(upgrade.needsUpgrade({ server: 'createtask-bridge', version: 9 }, 9), false);
  assert.equal(upgrade.needsUpgrade({ server: 'unrelated', version: 1 }, 9), false);
});

test('workspace doctor classifies missing skeleton and mcp config', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-doctor-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {}
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `({
    missing: workspaceIssueList({}, []),
    complete: workspaceIssueList({}, ['wbs.json','agents.json','config.json','state','skills','runtime/run.json','_mcp/server.ps1','.cursor/mcp.json','.trae/mcp.json','.mcp.json']),
    summary: workspaceDoctorSummary([])
  })`);

  assert.deepEqual(outcome.missing, [
    'wbs.json','agents.json','config.json','state','skills','runtime/run.json',
    '_mcp/server.ps1','.cursor/mcp.json','.trae/mcp.json','.mcp.json'
  ]);
  assert.deepEqual(outcome.complete, []);
  assert.match(outcome.summary, /工作区与 MCP 配置完整/);
});

test('generated skills distinguish UI skills from phase skills', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-skills-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {}
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(() => {
    const readme = projectSkillFiles().find(x => x.path === 'skills/README.md').text;
    return {
      phase: /阶段 Skill/.test(readme),
      ui: /ui-ux-pro-max[\\s\\S]*qt-ui-design[\\s\\S]*unslop/.test(readme)
    };
  })()`);

  assert.deepEqual(outcome, { phase: true, ui: true });
});

test('recovery accepts request_agent only after validation', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-agentreq-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {}
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(() => {
    const valid = JSON.stringify({action:'request_agent',agent:'newui',reason:'缺 UI 专才'});
    const missing = JSON.stringify({action:'request_agent',reason:'无 id'});
    return {
      valid: parseRecoveryDecision(valid),
      missing: parseRecoveryDecision(missing)
    };
  })()`);

  assert.deepEqual(outcome, {
    valid: { action: 'request_agent', agent: 'newui', reason: '缺 UI 专才' },
    missing: { action: 'needs_human', agent: '', reason: 'Agent 请求缺少目标 id' },
  });
});

test('generated hook guard contains core red lines', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-hook-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {}
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(() => {
    const text = projectHookFiles().find(x => x.path === 'hooks/guard.ps1').text;
    return {
      tests: /tests/.test(text),
      bypass: /--no-verify/.test(text),
      secret: /credentials|gitleaks/.test(text),
      assertion: /assert/.test(text),
      gate: /结论：通过/.test(text)
    };
  })()`);

  assert.deepEqual(outcome, { tests: true, bypass: true, secret: true, assertion: true, gate: true });
});

test('formal baseline blocks completion when undecided', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-baseline-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {}
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(() => {
    const task = { id:'T1', name:'功能实现：登录', deps:[] };
    App.wb = {
      config: { projectNature:'formal', baseline:{ permissions:'', registration:'', logging:'', i18n:'', version:'' } },
      wbs: { tasks:[task] },
      agents: { agents:[{id:'codex',name:'Codex',enabled:true}], assignment:{T1:'codex'} },
      states: { codex:{ status:'done', taskStates:{T1:'done'} } },
      taskStates: { T1:{ status:'done' } },
      handoffs: { T1:true },
      results: {}
    };
    const verification = { ok:true, checks:[
      {id:'build',pass:true},{id:'release',pass:true},{id:'start',pass:true}
    ] };
    verification.completionKey = projectVerificationKey();
    const blocked = projectCompletionState(App.wb, verification);
    App.wb.config.baseline = { permissions:'轻量', registration:'延后', logging:'必须', i18n:'延后', version:'必须' };
    verification.completionKey = projectVerificationKey();
    return { blocked, allowed: projectCompletionState(App.wb, verification) };
  })()`);

  assert.deepEqual(outcome, { blocked: false, allowed: true });
});

test('cli dispatch uses configured timeout and stays single-task', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-timeout-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {}
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `({
    defaultTimeout: executeTimeoutSec({ config: {} }),
    configuredTimeout: executeTimeoutSec({ config: { executeTimeoutSec: 420 } }),
    chainNote: cliContinueNote('codex'),
    buildConcurrencyGuard: document.documentElement.innerHTML.includes('dotnet build -m:1')
  })`);

  assert.deepEqual(outcome, {
    defaultTimeout: 900,
    configuredTimeout: 420,
    chainNote: '',
    buildConcurrencyGuard: true,
  });
});

test('recent project click opens workbench with repaired config', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-recent-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {}
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    const handle = { name: 'CreateTask' };
    window.fsExists = async () => true;
    window.fsReadJson = async (_dh, rel) => {
      if (/config\\.json$/.test(rel)) return { projectName:'CreateTask', executionPolicy:'cli-only', baseline:{ permissions:'p', registration:'r', logging:'l', i18n:'i', version:'v' } };
      if (/wbs\\.json$/.test(rel)) return { tasks:[] };
      if (/agents\\.json$/.test(rel)) return { agents:[], assignment:{} };
      return {};
    };
    window.fsList = async () => [];
    window.fsWriteJson = async () => {};
    window.fsWriteText = async () => {};
    window.autoResolveProjectRoot = async () => {};
    await openProject(handle);
    return { mode: App.mode, name: App.projName };
  })()`);

  assert.deepEqual(outcome, { mode: 'work', name: 'CreateTask' });
});

test('recent project requests directory permission without losing user gesture', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-perm-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {}
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    const calls = [];
    const handle = {
      name: 'PermTest',
      requestPermission: async () => { calls.push('request'); return 'granted'; },
      queryPermission: async () => { calls.push('query'); return 'prompt'; }
    };
    const ok = await ensureDirPermission(handle);
    return { ok, calls };
  })()`);

  assert.deepEqual(outcome, { ok: true, calls: ['request'] });
});

test('recent row click actually binds and opens workbench', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-rowclick-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {}
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    const handle = { name: 'RowClickTest', requestPermission: async () => 'granted' };
    window.recentLoad = async () => [{ name:'RowClickTest', handle, lastOpen:Date.now(), progress:0, model:'' }];
    window.fsExists = async () => true;
    window.openProject = async () => { window.__opened = true; };
    App.mode = 'home';
    render();
    await new Promise(r => setTimeout(r, 20));
    const row = document.querySelector('#recentList .row');
    const existed = !!row;
    if (row) row.click();
    await new Promise(r => setTimeout(r, 20));
    return { existed, opened: !!window.__opened };
  })()`);

  assert.deepEqual(outcome, { existed: true, opened: true });
});

test('recent row falls back to folder picker when stored handle is invalid', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-fallback-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {}
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    window.recentLoad = async () => [{ name:'BrokenHandle', handle:null, lastOpen:Date.now(), progress:0, model:'' }];
    window.fsExists = async () => true;
    window.pickDir = async () => ({ name:'BrokenHandle' });
    window.openProject = async () => { window.__opened = true; };
    window.confirmDialog = (title, msg, opts, cb) => { window.__repick = () => cb(opts[0]); };
    App.mode = 'home';
    render();
    await new Promise(r => setTimeout(r, 20));
    const row = document.querySelector('#recentList .row');
    if (row) row.click();
    await new Promise(r => setTimeout(r, 20));
    if (window.__repick) window.__repick();
    await new Promise(r => setTimeout(r, 20));
    return { opened: !!window.__opened };
  })()`);

  assert.deepEqual(outcome, { opened: true });
});

test('recent project denied permission offers visible re-pick action', async t => {
  assert.ok(fs.existsSync(EDGE), `Edge not found at ${EDGE}`);

  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'createtask-denied-test-'));
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(HTML).href,
  ], { windowsHide: true, stdio: 'ignore' });

  let client;
  t.after(async () => {
    client?.close();
    if (browser.pid) {
      await new Promise(resolve => {
        execFile('taskkill', ['/PID', String(browser.pid), '/T', '/F'], () => resolve());
      });
    }
    await delay(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {}
  });

  const target = await waitForDebugTarget(port);
  client = createCdpClient(target.webSocketDebuggerUrl);
  await client.open();
  await client.send('Runtime.enable');
  await waitForPageReady(client);

  const outcome = await evaluate(client, `(async () => {
    let dialogTitle = '';
    window.confirmDialog = (title, msg, opts, cb) => { dialogTitle = title; if (cb) cb({label:'取消'}); };
    window.recentLoad = async () => [{ name:'DeniedProject', handle:{ requestPermission:async () => 'denied' }, lastOpen:Date.now(), progress:0, model:'' }];
    App.mode = 'home';
    render();
    await new Promise(r => setTimeout(r, 20));
    const row = document.querySelector('#recentList .row');
    if (row) row.click();
    await new Promise(r => setTimeout(r, 20));
    return { dialogTitle };
  })()`);

  assert.deepEqual(outcome, { dialogTitle: '最近项目需要重新选择文件夹' });
});
