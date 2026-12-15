// Run after npm run build. Only the exported Express app is imported, never start().
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const root = path.resolve(__dirname, '..');
const port = Number(process.argv[2] || 5001);
const host = '127.0.0.1';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'brit-safe-lms-'));
let mongo, server;
async function stop(code = 0) {
  server?.close();
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  process.exit(code);
}
async function run() {
  if (![5001, 5101].includes(port) || process.env.NODE_ENV === 'production') throw Error('local only');
  for (const name of Object.keys(process.env)) {
    if (!['PATH', 'HOME', 'LANG', 'TZ', 'TMPDIR'].includes(name)) delete process.env[name];
  }
  process.chdir(work);
  const binary = path.join(root, 'node_modules/.cache/mongodb-memory-server/mongod-x64-ubuntu-7.0.24');
  if (!fs.existsSync(binary)) throw Error('missing local mongod');
  mongo = await MongoMemoryServer.create({ binary: { systemBinary: binary }, instance: { ip: host } });
  fs.cpSync(path.join(root, 'dist'), path.join(work, 'dist'), { recursive: true });
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(work, 'node_modules'), 'dir');
  Object.assign(process.env, {
    NODE_ENV: 'test',
    JWT_SECRET: crypto.randomUUID(),
    MONGO_URI: mongo.getUri('brit_local_dummy'),
    FRONTEND_URL: 'http://localhost:5173',
  });
  const ai = require('dotenv').parse(fs.readFileSync(path.join(root, '.env.ai.local')));
  for (const name of ['GROQ_API_KEY', 'AI_FREE_CONFIRMED', 'AI_VERIFIED', 'AI_PROVIDER', 'GROQ_MODEL']) {
    if (ai[name]) process.env[name] = ai[name];
  }
  process.env.AI_ASSISTANT_ENABLED = 'true';
  const load = (file) => require(path.join(work, 'dist', file));
  const { configuration, modes } = load('services/aiGroq');
  const allowed = configuration();
  // The existing JWT middleware populates req.user. Only the original demo learner may call Groq.
  const current = new (require('node:async_hooks').AsyncLocalStorage)();
  const request = global.fetch;
  global.fetch = async (url, options) => {
    if (
      !allowed.enabled ||
      current.getStore()?.user?.id !== student.id ||
      url !== 'https://api.groq.com/openai/v1/chat/completions' ||
      options?.headers?.Authorization !== 'Bearer ' + allowed.key ||
      options.redirect !== 'error'
    )
      throw Error('External integration offline in local development');
    return request(url, options);
  };
  for (const protocol of ['node:http', 'node:https']) {
    const transport = require(protocol);
    transport.get = transport.request = () => {
      throw Error('External integration offline in local development');
    };
  }
  const { app } = load('app');
  await mongoose.connect(process.env.MONGO_URI);
  const model = (name) => load('models/' + name + '.model')[name];
  const password = 'Lab-' + crypto.randomBytes(10).toString('hex');
  const courseId = new mongoose.Types.ObjectId();
  const [owner, admin, student, mentor] = await Promise.all(
    ['superadmin', 'admin', 'student', 'teacher'].map((role) =>
      model('User').create({
        name: 'Demo ' + role,
        username: 'demo.' + role,
        enrolledCourse: role === 'student' ? courseId : undefined,
        role,
        password,
        password2: password,
      }),
    ),
  );
  const course = await model('Course').create({
    _id: courseId,
    title: 'Data Analytics',
    description: 'Synthetic course',
    createdBy: owner._id,
  });
  const group = await model('Batch').create({
    name: 'Analytics Lab',
    course: course._id,
    students: [student._id],
    startDate: new Date(Date.now() - 86400000),
    createdBy: admin._id,
  });
  await model('BatchEnrollment').create({
    student: student._id,
    batch: group._id,
    joinedAt: new Date(),
    isActive: true,
    source: 'manual',
  });
  await model('Assignment').create({
    batch: group._id,
    title: 'Group sales by region',
    description: 'Write a SQL query for the synthetic OrchidLab dataset.',
    dueDate: new Date(Date.now() + 7 * 86400000),
    createdBy: admin._id,
  });
  await model('LiveClass').create({
    batch: group._id,
    topic: 'SQL joins workshop',
    classNumber: '1',
    scheduledAt: new Date(Date.now() + 86400000),
    duration: 60,
    instructor: mentor._id,
    meetingLink: 'https://example.invalid/class',
    createdBy: admin._id,
  });
  const slot = new Date(Date.now() + 2 * 86400000);
  slot.setUTCHours(16, 0, 0, 0);
  while (![1, 2, 3, 4].includes(slot.getUTCDay())) slot.setUTCDate(slot.getUTCDate() + 1);
  await model('Booking').create({
    mentor: mentor._id,
    student: student._id,
    topic: 'Review a dashboard',
    dateTime: slot,
    duration: 30,
    status: 'pending',
  });
  const { Settings, Knowledge } = load('models/AITutor.model');
  await Settings.create({
    _id: 'settings',
    enabled: true,
    global: 10,
    student: 5,
    output: 1024,
    modes: Object.keys(modes),
    learners: [student.id],
    batches: [],
    blocked: [],
  });
  await load('services/aiKnowledge').indexDocument(
    { batch: group.id },
    'Orchid lab',
    'Curriculum',
    'OrchidLab contains 37 synthetic sales rows. Group the sales by region.',
  );
  await Knowledge.updateOne({ status: 'Indexed' }, { $set: { enabled: true, share: true } });

  const http = require('node:http');
  server = http.createServer((req, res) => {
    if (
      !['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host) ||
      (req.headers.origin &&
        !['http://localhost:5173', 'http://127.0.0.1:5173'].includes(req.headers.origin))
    ) {
      res.writeHead(403);
      res.end();
      return;
    }
    current.run(req, () => app(req, res));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve));
  fs.writeFileSync(
    path.join(work, 'dummy-login.txt'),
    'Demo users: demo.student, demo.admin, demo.superadmin, demo.teacher\nTemporary password: ' +
      password +
      '\n',
    { mode: 0o600 },
  );
  console.log('Ready', port, work, 'AI verified', allowed.enabled);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop());
run().catch((e) => {
  console.error(
    'Local launcher failed',
    e.name,
    e.code,
    Object.keys(e.errors || {}),
    e.stack?.split('\n').find((v) => v.includes('safe-local.cjs')),
  );
  stop(1);
});
