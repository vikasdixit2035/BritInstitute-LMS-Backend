const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { setTimeout: pause } = require('node:timers/promises');
module.exports = async ({ base, token, exact, admin, staff }) => {
  const profile = await mkdtemp('/tmp/brit-lms-chrome-');
  const chrome = spawn(process.env.CHROME_BIN ?? '/usr/bin/google-chrome', [
    '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--disable-background-networking',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });
  let ws;
  try {
    const wait = async (predicate, label) => {
      for (let attempt = 0; attempt < 140; attempt++) {
        try { const value = await predicate(); if (value) return value; } catch {}
        await pause(75);
      }
      throw new Error('Timed out waiting for ' + label);
    };
    const port = await wait(async () => (await readFile(profile + '/DevToolsActivePort', 'utf8')).split('\n')[0], 'Chrome');
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    ws = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const requests = new Map();
    const events = [];
    let next = 0;
    ws.onmessage = event => {
      const data = JSON.parse(event.data);
      if (!data.id) {
        if (data.method === 'Runtime.exceptionThrown') events.push(data.params.exceptionDetails.exception?.description ?? 'runtime error');
        if (data.method === 'Network.responseReceived' && data.params.response.url.startsWith(base)) {
          events.push([data.params.response.status, new URL(data.params.response.url).pathname]);
        }
        return;
      }
      const handlers = requests.get(data.id);
      requests.delete(data.id);
      if (data.error) handlers.reject(data.error); else handlers.resolve(data.result);
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++next;
      requests.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const run = async expression => {
      const data = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (data.exceptionDetails) throw Error('Browser evaluation failed');
      return data.result.value;
    };
    const text = () => run('document.body?.innerText');
    const click = (label, selector = 'button,a') => run(
      `[...document.querySelectorAll(${JSON.stringify(selector)})].find(element => element.textContent.trim() === ${JSON.stringify(label)})?.click()`
    );
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Network.setBlockedURLs', { urls: ['*googleapis.com/*', '*gstatic.com/*', '*zoom.us/*'] });
    await send('Page.navigate', { url: base + '/login' });
    await wait(() => run("location.pathname === '/login'"), 'login route');
    const navigateAs = async (user, route) => {
      await run(`localStorage.setItem('brit_token', ${JSON.stringify(token(user))}); true`);
      await send('Page.navigate', { url: base + route });
      await wait(() => run(`location.pathname === ${JSON.stringify(route)}`), route);
    };
    await navigateAs(exact, '/dashboard');
    try {
      await wait(async () => (await text())?.includes('Live Classes'), 'Student Dashboard Live Classes');
    } catch (error) {
      console.log('Browser diagnostics', JSON.stringify({ body: (await text())?.slice(0, 700), events: events.slice(-25) }));
      throw error;
    }
    await click('Maybe later');
    await click('Live Classes');
    await wait(async () => (await text())?.includes('Class attendance history'), 'Student attendance history');
    await run("[...document.querySelectorAll('summary')].find(row => row.textContent.includes('Class attendance history')).click()");
    const studentHistory = await run("[...document.querySelectorAll('details')].find(row => row.textContent.includes('Class attendance history')).innerText");
    assert.match(studentHistory, /Historical repaired instance/);
    assert.match(studentHistory, /Present\s+Completed\s+Completed/);
    assert.doesNotMatch(studentHistory, /Zoom:|Class Class 32/);
    console.log('Browser passed: Student Dashboard attendance history and deduplicated live + recorded coverage.');

    await navigateAs(admin, '/admin');
    await wait(async () => (await text())?.includes('Quick Actions'), 'Admin Dashboard');
    await navigateAs(admin, '/admin/activity');
    await wait(async () => (await text())?.includes('ExactLearner'), 'Admin Activity learner');
    await run("[...document.querySelectorAll('tr')].find(row => row.textContent.includes('ExactLearner')).querySelector('button').click()");
    await wait(async () => (await text())?.includes('Weekend Classes & Recordings'), 'Admin report tabs');
    await click('Weekend Classes & Recordings');
    await wait(async () => (await text())?.includes('Historical repaired instance'), 'Admin student report');
    const adminReport = await text();
    assert.match(adminReport, /Class 32\s+Historical repaired instance/);
    assert.doesNotMatch(adminReport, /Zoom:|Class Class 32/);
    console.log('Browser passed: Admin Activity and Student Attendance Report with normalized class labels.');

    await navigateAs(admin, '/admin/batches');
    await wait(async () => (await text())?.includes('Current QA'), 'Admin batch list');
    await click('ExactLearner', '.batch-card-grid .card span');
    await wait(async () => (await text())?.includes('Delayed report'), 'Batch Attendance Report');
    assert.match(await text(), /Delayed report/);
    console.log('Browser passed: Admin Dashboard and Batch Attendance Report.');

    await navigateAs(staff, '/superadmin');
    await wait(async () => (await text())?.includes('Attendance Reconciliation'), 'Super Admin dashboard navigation');
    await click('Attendance Reconciliation');
    await wait(async () => (await text())?.includes('Missing evidence'), 'Super Admin reconciliation queue');
    await run("[...document.querySelectorAll('tr')].find(row => row.textContent.includes('Missing evidence')).querySelector('button').click()");
    await wait(async () => (await text())?.includes('RecordedLearner'), 'Super Admin learner-specific evidence');
    const queue = await text();
    assert.match(queue, /empty participant report/);
    assert.match(queue, /Evidence reference/i);
    assert.doesNotMatch(queue, /Class Class 33/);
    await run("[...document.querySelectorAll('summary')].find(row => row.textContent.includes('Saved attendance decisions')).click()");
    assert.match(await text(), /fixture report row ManualLearner/);
    console.log('Browser passed: Super Admin Dashboard navigation, reconciliation queue and learner-specific evidence.');
  } finally {
    ws?.close();
    const exit = new Promise(resolve => chrome.once('exit', resolve));
    chrome.kill();
    await Promise.race([exit, pause(1000)]);
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }
};
