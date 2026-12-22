// Disposable, loopback-only AI preview. Never import the LMS application or its jobs.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const express = require('express');

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const backend = path.resolve(__dirname, '..');
const frontend = path.resolve(backend, '../BritInstitute-LMS-Front');
const host = '127.0.0.1';
const servers = [];
let database, work;

async function stop(code = 0) {
  for (const server of servers) server.close();
  await mongoose.disconnect();
  if (database) await database.stop();
  if (work) fs.rmSync(work, { recursive: true, force: true });
  process.exit(code);
}

async function preview() {
  const password = process.env.BRIT_AI_DEMO_PASSWORD;
  if (process.env.NODE_ENV === 'production' || !password || password.length < 16) {
    throw Error();
  }
  work = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'brit-ai-preview-'));
  const web = path.join(work, 'web');
  const build = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', web], {
    cwd: frontend,
    env: { PATH: process.env.PATH, NODE_ENV: 'production', VITE_API_URL: '/api' },
    stdio: 'ignore',
  });
  if (build.status !== 0) throw Error();
  // Load only the dedicated AI configuration. The auth module sees an empty temporary cwd.
  process.chdir(backend);
  const { configuration, modes } = require('../dist/services/aiGroq');
  if (!configuration().verified) throw Error();
  const binary = path.join(backend, 'node_modules/.cache/mongodb-memory-server/mongod-x64-ubuntu-7.0.24');
  if (!fs.existsSync(binary)) throw Error();
  database = await MongoMemoryServer.create({
    binary: { systemBinary: binary },
    instance: { ip: host },
  });
  process.chdir(work);
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = randomUUID();
  const { protect } = require('../dist/middleware/auth.middleware');
  const {
    login,
    getMe,
    heartbeat,
    logoutSession,
    getSessionConfig,
  } = require('../dist/controllers/auth.controller');
  const { Course } = require('../dist/models/Course.model');
  const router = require('../dist/routes/aiAssistant.routes').default;
  const { User } = require('../dist/models/User.model');
  const { Batch } = require('../dist/models/Batch.model');
  const { Settings, Knowledge } = require('../dist/models/AITutor.model');
  const { indexDocument } = require('../dist/services/aiKnowledge');
  await mongoose.connect(database.getUri('brit_ai_dummy'));
  const oid = () => new mongoose.Types.ObjectId();
  const people = ['student', 'superadmin'].map((role) => ({
    _id: oid(),
    name: 'Demo ' + role,
    username: 'preview_' + role,
    role,
    isActive: true,
  }));
  for (const person of people) await User.create({ ...person, password, password2: password });
  const group = {
    _id: oid(),
    name: 'Synthetic analytics lab',
    course: oid(),
    students: [people[0]._id],
    isActive: true,
  };
  await Course.create({
    _id: group.course,
    title: 'Data analytics',
    description: 'Demo',
    createdBy: people[1]._id,
  });
  await Batch.collection.insertOne(group);
  await indexDocument(
    { batch: String(group._id) },
    'Fictional retail lab',
    'Curriculum',
    'SQL joins combine rows. Python loops repeat tasks. Excel formulas can calculate totals.',
  );
  await Knowledge.updateOne({ status: 'Indexed' }, { $set: { enabled: true, share: true } });
  await Settings.create({
    _id: 'settings',
    enabled: false,
    global: 10,
    student: 5,
    output: 1024,
    modes: Object.keys(modes),
    batches: [String(group._id)],
    learners: [],
    blocked: [],
  });
  process.chdir(backend);
  process.env.AI_ASSISTANT_ENABLED = 'true';
  if (!configuration().enabled) throw Error();
  const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
  for (const [i, user] of people.entries()) {
    const port = 4187 + i,
      authority = host + ':' + port,
      origin = 'http://' + authority;
    const route = i ? '/superadmin/ai' : '/dashboard/ai-tutor';
    const app = express();
    app.use((req, res, next) => {
      res.set({
        'Cache-Control': 'no-store',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
      });
      if (
        req.headers.host !== authority ||
        (req.headers.origin && req.headers.origin !== origin) ||
        (req.headers['sec-fetch-site'] && !['none', 'same-origin'].includes(req.headers['sec-fetch-site']))
      )
        return res.sendStatus(403);
      next();
    });
    app.use(express.json({ limit: '5mb' }));
    app.get('/api/auth/session-config', getSessionConfig);
    app.post('/api/auth/login', login);
    app.get('/api/auth/me', protect, getMe);
    app.post('/api/auth/heartbeat', protect, heartbeat);
    app.post('/api/auth/logout', protect, logoutSession);
    app.get(route, (_req, res) => res.send(html));
    app.get('/login', (_req, res) =>
      res.send(`<!doctype html>
      <title>Local AI Tutor test</title><form>
      <label>Local account <input name="username" value="${user.username}" readonly></label>
      <label>Demo password <input name="password" type="password" required></label>
      <button>Sign in</button><p role="status"></p></form>
      <script>
      document.querySelector('form').onsubmit = async event => {
        event.preventDefault();
        const response = await fetch('/api/auth/login', {
          method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify(Object.fromEntries(new FormData(event.target)))
        });
        if (!response.ok) {
          document.querySelector('p').textContent = 'Sign in failed';
          return;
        }
        const result = await response.json();
        localStorage.setItem('brit_token',result.token);
        localStorage.setItem('brit_session_id',result.sessionId);
        location.replace('${route}');
      };
      </script>`),
    );
    app.get(i ? '/superadmin' : '/dashboard', (_req, res) => res.redirect(route));
    app.use('/api/ai-assistant', express.json({ limit: '5mb' }), router);
    app.use('/assets', express.static(path.join(web, 'assets')));
    app.get('/', (_req, res) => res.redirect('/login'));
    app.use((_req, res) => res.status(404).send('AI preview only. Return to ' + route));
    await new Promise((ok, fail) => {
      const server = app.listen(port, host, ok);
      servers.push(server);
      server.on('error', fail);
    });
    console.log(origin + '/login', user.username, '→', route);
  }
  console.log('Dummy preview only. Expires after two hours. Ctrl+C to stop.');
  setTimeout(() => stop(), 7200000);
}
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stop());
preview().catch(() => {
  console.error(
    'Preview unavailable. Set BRIT_AI_DEMO_PASSWORD (16+ characters). Check the builds, verified Free configuration, MongoDB binary and ports.',
  );
  stop(1);
});
