'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const cron = require('node-cron');
const { test } = require('node:test');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.NODE_ENV = 'test';
process.env.RESEND_API_KEY = 'fake-normal-key';
process.env.TEST_RESEND_API_KEY = 'fake-test-key';
process.env.JWT_SECRET = 'isolated-email-safety-test-secret';
process.env.CLASS_FEEDBACK_FROM = '2000-01-01T00:00:00Z';

const { app } = require('../dist/app');
const { config, LMS_EMAIL_ORIGIN } = require('../dist/config/env');
const { connectDB } = require('../dist/config/db');
const { User } = require('../dist/models/User.model');
const { Batch } = require('../dist/models/Batch.model');
const { BatchEnrollment } = require('../dist/models/BatchEnrollment.model');
const { LiveClass } = require('../dist/models/LiveClass.model');
const { ClassFeedback } = require('../dist/models/ClassFeedback.model');
const { Booking } = require('../dist/models/Booking.model');
const { TestEmail } = require('../dist/models/TestEmail.model');
const { generateClassFeedback } = require('../dist/services/classFeedback.service');
const { startClassFeedbackJob } = require('../dist/jobs/classFeedback.job');
const { createBookingEmails, processDueBookingEmails } = require('../dist/services/bookingEmail.service');
const { canSendSessionEmail, MAX_EMAIL_ATTEMPTS, sendSessionEmail, sendTestEmail, setEmailFixtureEndpoint } = require('../dist/services/resend.service');

test('email safety through HTTP routes and isolated MongoDB workers', async t => {
  const addresses = { staff: 'verified-mailbox@example.invalid', learner: 'learner@example.invalid' };
  config.liveTestEmailEnabled = true;
  config.testEmailRecipients = [addresses.staff, addresses.learner];

  await t.test('credentials alone cannot enable email in development or test', async () => {
    const originalMongoUri = config.mongoUri;
    const fetchSpy = t.mock.method(global, 'fetch', () => { throw new Error('unexpected network request'); });
    try {
      assert.equal(canSendSessionEmail(), false);
      await assert.rejects(sendSessionEmail({ to: [addresses.learner] }, 'blocked-test'), /disabled/);
      await assert.rejects(sendTestEmail(addresses.staff, randomUUID()), /disabled/);
      config.nodeEnv = 'development';
      assert.equal(canSendSessionEmail(), false);
      await assert.rejects(sendSessionEmail({ to: [addresses.learner] }, 'blocked-dev'), /disabled/);
      config.mongoUri = 'mongodb+srv://remote-db.example.invalid/brit_lms';
      await assert.rejects(connectDB(), /named MongoDB database on loopback/);
      assert.equal(fetchSpy.mock.callCount(), 0);
    } finally {
      fetchSpy.mock.restore();
      config.nodeEnv = 'test';
      config.mongoUri = originalMongoUri;
    }
  });

  await t.test('a production transport rejects a saved localhost payload before calling Resend', async () => {
    const originalOrigin = config.frontendUrl;
    const fetchSpy = t.mock.method(global, 'fetch', async () => Response.json({ id: 'isolated-production-fixture' }));
    try {
      config.nodeEnv = 'production';
      config.frontendUrl = 'http://localhost:5173';
      for (const url of ['http://localhost:5173', 'https://127.0.0.1:5173', 'https://[::1]:5173', 'https://localhost.:5173']) {
        await assert.rejects(sendSessionEmail({ text: '', html: `<a href="${url}">Login</a>` }, 'loopback'), /loopback URL/);
      }
      await assert.rejects(sendSessionEmail(
        { text: 'https://wrong.example.invalid', html: '<p>https://wrong.example.invalid</p>' }, 'wrong-host', 'learner'
      ), /missing the live LMS link/);
      assert.equal(fetchSpy.mock.callCount(), 0);
      assert.equal(await sendSessionEmail(
        { text: LMS_EMAIL_ORIGIN, html: `<p>${LMS_EMAIL_ORIGIN}</p>` }, 'public-link', 'learner'
      ), 'isolated-production-fixture');
      assert.equal(fetchSpy.mock.callCount(), 1);
    } finally {
      fetchSpy.mock.restore();
      config.nodeEnv = 'test';
      config.frontendUrl = originalOrigin;
    }
  });

  const mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
  t.after(async () => { await mongoose.disconnect(); await mongo.stop(); });
  await mongoose.connect(mongo.getUri(), { dbName: 'email_safety_test' });
  await Promise.all([ClassFeedback.init(), TestEmail.init()]);
  const requests = [];
  let providerResponse = 'accepted';
  const accepted = new Map();
  const provider = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const key = req.headers['idempotency-key'];
    requests.push({ raw, key, body: JSON.parse(raw) });
    if (providerResponse === 'transient') return res.writeHead(429).end(JSON.stringify({ name: 'rate_limit_exceeded' }));
    if (accepted.has(key) && accepted.get(key).raw !== raw) {
      return res.writeHead(409).end(JSON.stringify({ name: 'invalid_idempotent_request' }));
    }
    const message = accepted.get(key) || { raw, id: `fixture-${accepted.size + 1}` };
    accepted.set(key, message);
    res.end(JSON.stringify({ id: message.id }));
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  setEmailFixtureEndpoint(`http://127.0.0.1:${provider.address().port}/emails`);
  t.after(async () => {
    setEmailFixtureEndpoint();
    await new Promise(resolve => provider.close(resolve));
  });

  const user = (role, email) => User.create({
    role, email, name: role, username: `fixture-${role}`, password: 'FixturePassword1', password2: 'fixture-only',
  });
  const [learner, admin, superadmin] = await Promise.all([
    user('student', addresses.learner), user('admin', 'admin@example.invalid'), user('superadmin', addresses.staff),
  ]);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = (account, recipient, requestId = randomUUID()) => fetch(
    `http://127.0.0.1:${server.address().port}/api/auth/test-email`, {
      method: 'POST', headers: {
        'Content-Type': 'application/json',
        ...(account && { Authorization: `Bearer ${jwt.sign({ id: account.id }, config.jwtSecret)}` }),
      },
      body: JSON.stringify({ recipient, requestId }),
    },
  );

  await t.test('Super Admin test delivery only goes to an explicit approved mailbox and can be replayed safely', async () => {
    assert.equal((await post(null, addresses.staff)).status, 401);
    assert.equal((await post(admin, addresses.staff)).status, 403);
    assert.equal((await post(superadmin, addresses.learner)).status, 400);
    assert.equal((await post(superadmin, 'unapproved@example.invalid')).status, 400);
    assert.equal((await post(superadmin)).status, 400);
    config.testEmailRecipients = [];
    assert.equal((await post(superadmin, addresses.staff)).status, 400);
    config.testEmailRecipients = [addresses.staff, addresses.learner];
    config.liveTestEmailEnabled = false;
    assert.equal((await post(superadmin, addresses.staff)).status, 503);
    config.liveTestEmailEnabled = true;
    assert.equal(requests.length, 0);
    const id = randomUUID();
    const concurrent = await Promise.all([post(superadmin, addresses.staff, id), post(superadmin, addresses.staff, id)]);
    assert.ok(concurrent.some(response => response.status === 200));
    const stored = await TestEmail.findById(id);
    assert.equal(stored.status, 'accepted');
    assert.equal((await (await post(superadmin, addresses.staff, id)).json()).providerId, stored.providerId);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].body.to, [addresses.staff]);
    assert.equal(requests[0].body.subject, 'Brit Institute | LMS Test Email');
  });

  const batch = await Batch.create({
    name: 'Email test batch', course: new mongoose.Types.ObjectId(), students: [learner.id],
    startDate: new Date(), createdBy: superadmin.id,
  });
  const createClass = (testMode, fields = {}) => LiveClass.create({
    batch: batch.id, classNumber: '5', topic: 'Feedback fixture', meetingLink: 'https://example.invalid/meeting',
    scheduledAt: new Date(Date.now() - 60_000), startedAt: new Date(Date.now() - 60_000), endedAt: new Date(),
    status: 'ended', createdBy: superadmin.id, testMode, ...fields,
  });

  const api = (account, path, options = {}) => fetch(
    `http://127.0.0.1:${server.address().port}/api${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${jwt.sign({ id: account.id }, config.jwtSecret)}`,
        'Content-Type': 'application/json',
      },
    },
  );

  await t.test('class completion and scheduled reruns create in-app feedback without sending or retrying email', async () => {
    const liveClass = await createClass(undefined, { status: 'live', endedAt: undefined, topic: 'Completed class fixture' });
    const oldPendingClass = await createClass(undefined, { topic: 'Queued email fixture' });
    const oldFailedClass = await createClass(undefined, { topic: 'Failed email fixture' });
    const oldSentClass = await createClass(undefined, { topic: 'Sent email fixture' });
    const testClass = await createClass(true, { status: 'live', endedAt: undefined });
    const [queued, failed, sent] = await ClassFeedback.create([
      {
        liveClass: oldPendingClass.id, student: learner.id, batch: batch.id, topic: oldPendingClass.topic,
        emailNextAttemptAt: new Date(0), emailAttempts: 1, emailFirstAttemptAt: new Date(),
        emailPayload: {
          from: 'fixture@example.invalid', to: [addresses.learner], reply_to: 'fixture@example.invalid',
          subject: 'Brit Institute | Class & Teacher Feedback', text: LMS_EMAIL_ORIGIN, html: LMS_EMAIL_ORIGIN,
        },
      },
      {
        liveClass: oldFailedClass.id, student: learner.id, batch: batch.id, topic: oldFailedClass.topic,
        emailFailedAt: new Date(), emailNextAttemptAt: new Date(0), emailLastError: 'fixture failure',
      },
      {
        liveClass: oldSentClass.id, student: learner.id, batch: batch.id, topic: oldSentClass.topic,
        emailSentAt: new Date(), emailProviderId: 'fixture-historical', submittedAt: new Date(), teacherRating: 5,
      },
    ]);
    const priorRows = () => ClassFeedback.find({ _id: { $in: [queued.id, failed.id, sent.id] } })
      .select('+emailPayload').sort('_id').lean();
    const originalRows = await priorRows();
    const before = requests.length;
    let tick;
    const clock = t.mock.method(cron, 'schedule', (_expression, callback) => { tick = callback; });
    try {
      const completed = await api(superadmin, `/live-classes/${liveClass.id}/end`, { method: 'PATCH' });
      assert.equal(completed.status, 200);
      assert.equal((await completed.json()).liveClass.status, 'ended');
      assert.equal((await api(superadmin, `/live-classes/${testClass.id}/end`, { method: 'PATCH' })).status, 200);
      for (let restart = 0; restart < 2; restart++) {
        startClassFeedbackJob();
        assert.equal(typeof tick, 'function');
        await tick();
        await tick();
      }
    } finally {
      clock.mock.restore();
    }
    const created = await ClassFeedback.find({ liveClass: liveClass.id, student: learner.id });
    assert.equal(created.length, 1);
    assert.equal(created[0].emailFirstAttemptAt, undefined);
    assert.equal(created[0].emailProviderId, undefined);
    assert.equal(await ClassFeedback.countDocuments({ liveClass: testClass.id }), 0);
    assert.equal(requests.length, before);
    // Scheduled upserts can update Mongoose's updatedAt timestamp.
    const withoutUpdatedAt = rows => rows.map(({ updatedAt, ...fields }) => fields);
    assert.deepEqual(withoutUpdatedAt(await priorRows()), withoutUpdatedAt(originalRows));

    const pending = await (await api(learner, '/class-feedback/me')).json();
    assert.ok(pending.feedback.some(item => item._id === created[0].id));
    assert.ok(pending.feedback.some(item => item._id === queued.id));
    const submitted = await api(learner, `/class-feedback/${created[0].id}`, {
      method: 'POST',
      body: JSON.stringify({ rating: 4, teacherRating: 5, practicalRating: 4, doubtsRating: 4, paceRating: 4 }),
    });
    assert.equal(submitted.status, 200);
    const afterSubmission = await (await api(learner, '/class-feedback/me')).json();
    assert.ok(!afterSubmission.feedback.some(item => item._id === created[0].id));
    for (const staff of [admin, superadmin]) {
      const report = await (await api(staff, '/class-feedback/admin/report')).json();
      assert.ok(report.feedback.some(item => item._id === created[0].id && item.teacherRating === 5));
      assert.ok(report.feedback.some(item => item._id === sent.id));
      const notifications = await (await api(staff, '/class-feedback/admin/notifications?since=2000-01-01')).json();
      assert.ok(notifications.notifications.some(item => item._id === created[0].id));
    }
    assert.equal(requests.length, before);
  });

  await t.test('the unmarked test1 / excel incident cannot create in-app feedback', async () => {
    const incident = await createClass(undefined, { classNumber: 'test1', topic: 'excel' });
    assert.equal(incident.testMode, undefined);
    assert.equal(await generateClassFeedback(incident.id), 0);
    assert.equal((await api(learner, '/class-feedback/me')).status, 200);
    assert.equal(await ClassFeedback.countDocuments({ liveClass: incident.id }), 0);
  });

  await t.test('renaming a reserved test class preserves its email suppression', async () => {
    const cls = await createClass(undefined, { status: 'scheduled', classNumber: 'test1', topic: 'excel' });
    const moved = await fetch(`http://127.0.0.1:${server.address().port}/api/live-classes/${cls.id}`, {
      method: 'PUT', headers: {
        Authorization: `Bearer ${jwt.sign({ id: superadmin.id }, config.jwtSecret)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ classNumber: 'Class 8', topic: 'Excel workshop' }),
    });
    assert.equal(moved.status, 200);
    assert.equal((await LiveClass.findById(cls.id)).testMode, true);
    await LiveClass.updateOne({ _id: cls.id }, { status: 'ended' });
    assert.equal(await generateClassFeedback(cls.id), 0);
  });

  await t.test('in-app feedback generation excludes post-start enrollees', async () => {
    const cls = await createClass(undefined, { topic: 'Hypothesis Testing' });
    const late = await User.create({
      role: 'student', email: 'late@example.invalid', name: 'Late learner', username: 'fixture-late',
      password: 'FixturePassword1', password2: 'fixture-only',
    });
    try {
      await Batch.updateOne({ _id: batch.id }, { $addToSet: { students: late.id } });
      await BatchEnrollment.create({ student: late.id, batch: batch.id, joinedAt: new Date(), isActive: true });
      const counts = await Promise.all(Array.from({ length: 5 }, () => generateClassFeedback(cls.id)));
      assert.equal(counts.reduce((total, count) => total + count, 0), 1);
      assert.equal((await api(late, '/class-feedback/me')).status, 200);
      assert.equal(await ClassFeedback.countDocuments({ liveClass: cls.id, student: late.id }), 0);
    } finally {
      await Batch.updateOne({ _id: batch.id }, { $pull: { students: late.id } });
    }
  });

  await t.test('ending a pre-activation class cannot backfill feedback', async () => {
    const cls = await createClass(false, {
      scheduledAt: new Date('1999-12-01T10:00:00Z'), startedAt: new Date('1999-12-01T10:00:00Z'),
    });
    assert.equal(await generateClassFeedback(cls.id), 0);
    assert.equal((await api(learner, '/class-feedback/me')).status, 200);
    assert.equal(await ClassFeedback.countDocuments({ liveClass: cls.id }), 0);
  });

  await t.test('test bookings are suppressed, genuine confirmations and reminders remain distinct', async () => {
    const before = requests.length;
    const dateTime = new Date(Date.now() + 60 * 60_000);
    const booking = (topic, testMode) => Booking.create({
      student: learner.id, mentor: admin.id, dateTime, topic, testMode, status: 'accepted',
      emailNotifications: createBookingEmails(dateTime),
    });
    await booking('Marked booking', true);
    await booking('test1');
    await booking('[AUTOMATED EMAIL TEST - NO REAL APPOINTMENT] Legacy');
    await booking('Genuine session');
    await Promise.all([processDueBookingEmails(), processDueBookingEmails()]);
    await processDueBookingEmails();
    const legitimate = requests.slice(before);
    assert.equal(legitimate.length, 2);
    assert.equal(new Set(legitimate.map(item => item.key)).size, 2);
    assert.ok(legitimate.every(item => !item.body.to.includes(addresses.learner)));
  });

  await t.test('booking retries are bounded and a recorded provider ID blocks resending', async () => {
    const dateTime = new Date(Date.now() + 60 * 60_000);
    const makeBooking = topic => Booking.create({
      student: learner.id, mentor: admin.id, dateTime, topic, status: 'pending',
      emailNotifications: createBookingEmails(dateTime),
    });
    const alreadyAccepted = await makeBooking('Previously recorded acceptance');
    await Booking.updateOne({ _id: alreadyAccepted.id }, { 'emailNotifications.0.providerId': 'known-provider-id' });
    const retrying = await makeBooking('Bounded booking retry');
    const before = requests.length;
    try {
      providerResponse = 'transient';
      for (let i = 0; i <= MAX_EMAIL_ATTEMPTS; i++) {
        await Booking.updateOne({ _id: retrying.id }, { 'emailNotifications.0.nextAttemptAt': new Date(0) });
        await processDueBookingEmails();
      }
      assert.equal(requests.length - before, MAX_EMAIL_ATTEMPTS);
      assert.ok(requests.slice(before).every(request => request.key.includes(retrying.id)));
      const stored = await Booking.findById(retrying.id).select('+emailNotifications');
      assert.equal(stored.emailNotifications[0].state, 'failed');
      assert.equal(stored.emailNotifications[0].attempts, MAX_EMAIL_ATTEMPTS);
    } finally {
      providerResponse = 'accepted';
    }
  });

});
