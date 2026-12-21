const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const mongoose = require('mongoose');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');

// Never run the application bootstrap, model index maintenance or jobs.
mongoose.set('autoCreate', false);
mongoose.set('autoIndex', false);
const { User } = require('../src/models/User.model');
const { normalizeUsername } = require('../src/utils/validation');
const { getSuperAdminStats, getTeachers } = require('../src/controllers/superadmin.controller');
const { getLearnerEngagement, getEngagementSummary, getEngagementDetails } =
  require('../src/controllers/learnerEngagement.controller');

function verifyRole(info, db, username) {
  const roles = info?.authenticatedUserRoles;
  const users = info?.authenticatedUsers;
  if (users?.length !== 1 || users[0].user !== username || users[0].db !== 'admin' ||
      roles?.length !== 1 || roles[0].role !== 'read' || roles[0].db !== db) {
    throw Error('Expected only the read role on the selected database');
  }
}

function previewApp(mountReads, mountStudentReads) {
  const roles = mountStudentReads ? ['superadmin', 'student'] : ['superadmin'];
  const app = express();
  const origin = 'http://localhost:5173';
  app.use(helmet());
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers.host !== 'localhost:5001' ||
        (req.headers.origin && req.headers.origin !== origin)) return res.sendStatus(403);
    next();
  });
  app.use(cors({ origin, methods: ['GET', 'POST'] }));
  app.use(express.json({ limit: '8kb' }));
  const settings = { success: true, readOnlyPreview: true, attendancePreview: Boolean(mountReads), inactivityTimeoutMinutes: 30 };
  app.get('/', (_, res) => res.json({ status: 'ok', mode: 'read-only preview' }));
  app.get('/api/auth/session-config', (_, res) => res.json(settings));

  // One process-local session. No production signing key or UserSession records.
  let session;
  let attempts = [];
  app.post('/api/auth/login', async (req, res) => {
    attempts = attempts.filter(t => Date.now() - t < 60000);
    if (attempts.length >= 10) return res.sendStatus(429);
    attempts.push(Date.now());
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !password) return res.sendStatus(400);
    try {
      const user = await User.findOne({ username: normalizeUsername(username), role: { $in: roles } }).select('+password');
      if (!user?.isActive || !roles.includes(user.role) || !await user.comparePassword(password)) {
        return res.status(401).json({ message: 'Invalid credentials or inactive account' });
      }
      const token = randomBytes(32).toString('hex');
      session = { token, id: user.id, role: user.role, expires: Date.now() + 1800000 };
      res.json({ ...settings, token, user: { id: user.id, name: user.name, username: user.username, role: user.role } });
    } catch { res.sendStatus(503); }
  });

  app.use(async (req, res, next) => {
    const current = session;
    if (!current || Date.now() >= current.expires ||
        req.headers.authorization !== 'Bearer ' + current.token) return res.sendStatus(401);
    try {
      const user = await User.findById(current.id).select('name username role isActive enrolledCourse');
      if (session !== current || !user?.isActive || user.role !== current.role) return res.sendStatus(403);
      req.user = user;
      next();
    } catch { res.sendStatus(503); }
  });
  app.get('/api/auth/me', async (req, res) => {
    try {
      if (req.user.role === 'student' && req.user.enrolledCourse) {
        await req.user.populate('enrolledCourse', 'title description');
      }
      res.json({ success: true, user: req.user });
    } catch { res.sendStatus(503); }
  });
  app.post('/api/auth/heartbeat', (_, res) => res.json(settings));
  app.post('/api/auth/logout', (_, res) => {
    session = undefined;
    res.json({ success: true });
  });
  // Student requests terminate here, even for unmatched paths or unsupported methods.
  const student = express.Router();
  if (mountStudentReads) mountStudentReads(student);
  app.use((req, res, next) => {
    if (req.user.role === 'superadmin') return next();
    const deny = () => res.status(403).json({ message: 'Unavailable in student preview' });
    if (req.user.role !== 'student' || req.method !== 'GET') return deny();
    return student(req, res, err => err ? next(err) : deny());
  });
  app.get('/api/superadmin/stats', getSuperAdminStats);
  app.get('/api/superadmin/teachers', getTeachers);
  app.get('/api/superadmin/engagement', getLearnerEngagement);
  app.get('/api/superadmin/engagement/summary', getEngagementSummary);
  app.get('/api/superadmin/engagement/students/:studentId', getEngagementDetails);
  if (mountReads) mountReads(app);
  app.use((_, res) => res.status(403).json({ message: 'Unavailable in read-only preview' }));
  app.use((_err, _req, res, _next) => res.sendStatus(400));
  return app;
}

async function start() {
  const [db, username, password] = fs.readFileSync(0, 'utf8').split('\n');
  const original = new URL(require('dotenv').parse(fs.readFileSync('.env')).MONGO_URI);
  if (process.env.NODE_ENV === 'production' || original.protocol !== 'mongodb+srv:' ||
      !original.hostname.endsWith('.mongodb.net') || !/^[\w-]{1,63}$/.test(db) ||
      ['admin', 'local', 'config', 'brit_lms_dev'].includes(db) ||
      !username || username === decodeURIComponent(original.username) || !password) throw Error();
  const client = new mongoose.mongo.MongoClient('mongodb+srv://' + original.hostname + '/' + db, {
    auth: { username, password }, authSource: 'admin', tls: true, retryWrites: false,
    serverSelectionTimeoutMS: 10000,
  });
  await client.connect();
  const status = await client.db('admin').command({ connectionStatus: 1 });
  verifyRole(status.authInfo, db, username);
  mongoose.connection.setClient(client);
  if (!await User.exists({ role: 'superadmin', isActive: true })) throw Error();
  previewApp().listen(5001, '127.0.0.1', () =>
    console.log('Read-only preview ready. Sign in at http://localhost:5173/superadmin'))
    .on('error', fail);
}

function fail() {
  console.error('Preview refused. Check port 5001, Atlas network access, database, read role and active Super Admin.');
  process.exit(1);
}
if (require.main === module) start().catch(fail);
module.exports = { previewApp, verifyRole };
