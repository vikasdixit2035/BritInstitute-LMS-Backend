'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const jwt = require('jsonwebtoken');
const express = require('express');
const path = require('node:path');
const { once } = require('node:events');
process.env.NODE_ENV = 'test';
process.env.MONGO_URI = 'mongodb://127.0.0.1:1/unused';
process.env.JWT_SECRET = require('node:crypto').randomUUID();
const { app } = require('../dist/app');
const migrate = require('./migrate-learner-access.cjs');
const { LearnerAccess, AccessChange } = require('../dist/services/learnerAccess');
const {
  User,
  Batch,
  Attendance,
  RecordedLecture,
  LiveClass,
  Assignment,
  StudyMaterial,
  Project,
  LectureProgress,
} = mongoose.models;
const oid = (id) => new mongoose.Types.ObjectId(id);

test('learner management on a disposable replica set', async (t) => {
  const db = await MongoMemoryReplSet.create({ binary: { version: '7.0.24' }, replSet: { count: 1 } });
  t.after(async () => {
    await mongoose.disconnect();
    await db.stop();
  });
  await mongoose.connect(db.getUri('brit_learner_dev'));
  await Promise.all([
    Attendance.init(),
    LearnerAccess.init(),
    AccessChange.init(),
    mongoose.models.BatchEnrollment.init(),
  ]);
  const james = oid('6afdaeddaf46f0abc9563a7a'),
    sep = oid('6a97f4d7bd2e6590ca0997ea'),
    nov = oid('6afdb06baf46f0abc9564b24'),
    dec = oid('6b004d85d10e8efb07733b6b');
  const other = oid(),
    fresh = oid(),
    superadmin = oid(),
    admin = oid(),
    course = oid();
  for (const [_id, name, username, role = 'student'] of [
    [james, 'James Example', 'james11'],
    [other, 'Maya Patel', 'maya'],
    [fresh, 'Alex Morgan', 'alex'],
    [superadmin, 'Test Director', 'director', 'superadmin'],
    [admin, 'Test Admin', 'admin', 'admin'],
  ])
    await User.collection.insertOne({
      _id,
      name,
      username,
      email: username + '@example.test',
      role,
      isActive: true,
      createdAt: new Date(),
    });
  const ids = [sep, nov, dec];
  for (const [i, batch] of ids.entries()) {
    await Batch.create({
      _id: batch,
      name: ['September', 'November', 'December'][i] + ' · Data Analytics',
      course,
      createdBy: superadmin,
      startDate: new Date(2026, i + 8, 1),
      students: [james, other],
    });
    await RecordedLecture.collection.insertOne({
      _id: batch,
      batch,
      title: 'Analysis ' + i,
      recordingSource: 'manual',
      videoUrl: 'https://example.test/class.mp4',
      recordingStatus: 'available',
    });
  }
  const past = new Date(Date.now() - 86400000 * 3);
  const cls = oid(),
    live = oid();
  await LiveClass.collection.insertMany([
    { _id: cls, batch: dec, topic: 'Data visualisation', status: 'ended', scheduledAt: past, duration: 60 },
    {
      _id: live,
      batch: dec,
      topic: 'Dashboards',
      status: 'live',
      scheduledAt: new Date(),
      duration: 60,
      meetingLink: 'https://example.test/live',
    },
  ]);
  const progress = {
    student: james,
    batch: dec,
    lecture: dec,
    attendanceClass: cls,
    recordingAttendanceEarnedAt: past,
    verifiedWatchSeconds: 600,
  };
  await LectureProgress.create(progress);
  await RecordedLecture.updateOne({ _id: dec }, { $set: { liveClass: cls } });
  for (const m of [Assignment, StudyMaterial, Project])
    await m.collection.insertOne({
      _id: dec,
      batch: dec,
      title: 'Example',
      resourceUrl: 'https://example.test',
      materialUrl: 'https://example.test',
    });
  const web = express();
  web.use('/api', (req, res, next) => {
    req.url = '/api' + req.url;
    app(req, res, next);
  });
  if (process.env.LEARNER_UI_BUILD) {
    web.use(express.static(process.env.LEARNER_UI_BUILD));
    web.use((_, res) => res.sendFile(path.resolve(process.env.LEARNER_UI_BUILD, 'index.html')));
  }
  const server = web.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const host = 'http://127.0.0.1:' + server.address().port;
  const session = await mongoose.models.UserSession.create({ user: superadmin, role: 'superadmin' });
  const token = (id) =>
    jwt.sign(
      { id: String(id), sessionId: id === superadmin ? String(session._id) : undefined },
      process.env.JWT_SECRET,
      { expiresIn: '5m' },
    );
  async function request(id, url, body, expected = 200, method = body ? 'POST' : 'GET') {
    const response = await fetch(host + '/api' + url, {
      method,
      headers: { authorization: 'Bearer ' + token(id), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.text();
    assert.equal(response.status, expected, url + ' ' + data.slice(0, 160));
    return JSON.parse(data);
  }
  const root = '/superadmin/learners',
    detail = root + '/students/' + james,
    access = detail + '/access/' + dec;
  const list = async (id) => (await request(id, '/recorded/me')).lectures.map((l) => l.batch);
  const all = {
    full: true,
    live: true,
    resources: true,
    materials: true,
    recordings: true,
    assignments: true,
  };
  await t.test('legacy fallback, verified idempotent migration and scoped access', async () => {
    assert.deepEqual(await list(james), [String(dec)]);
    await migrate();
    await migrate();
    assert.equal(await AccessChange.countDocuments(), 1);
    assert.deepEqual(await list(james), [String(dec)]);
    assert.equal((await list(other)).length, 3);
    assert.equal((await request(superadmin, detail)).rules[sep].recordings, false);
    await request(james, '/recorded/' + nov + '/stream-token', {}, 403);
    await request(admin, access, { revision: 1, rights: all }, 403, 'PUT');
    await request(other, detail, undefined, 403);
  });
  await t.test('concurrent writes, direct requests, old stream tokens and restoration', async () => {
    const { streamToken } = await request(james, '/recorded/' + dec + '/stream-token', {});
    const baseline = (await request(james, '/student-portal/summary')).summary;
    const write = () =>
      fetch(host + '/api' + access, {
        method: 'PUT',
        headers: { authorization: 'Bearer ' + token(superadmin), 'content-type': 'application/json' },
        body: JSON.stringify({ revision: 1, rights: { ...all, full: false } }),
      });
    assert.deepEqual((await Promise.all([write(), write()])).map((r) => r.status).sort(), [200, 409]);
    assert.deepEqual(await list(james), []);
    const restricted = (await request(james, '/student-portal/summary')).summary;
    assert.equal(restricted.metrics.totalAssignments, 0);
    assert.equal(restricted.metrics.totalRecordedLectures, 0);
    assert.deepEqual(restricted.certificate, baseline.certificate);
    await request(james, '/recorded/' + dec + '/stream?streamToken=' + streamToken, undefined, 403);
    await request(james, '/assignments/' + dec + '/submit', { notes: 'test' }, 403);
    await request(james, '/live-classes/' + live + '/attend', {}, 403);
    await request(james, '/study-materials/' + dec + '/access', {}, 403);
    await request(james, '/projects/' + dec + '/access', {}, 403);
    await request(james, '/curriculums/batch/' + dec, undefined, 403);
    for (const [url, key] of [
      ['/assignments/me', 'assignments'],
      ['/projects', 'projects'],
      ['/study-materials', 'materials'],
      ['/live-classes/ongoing', 'liveClasses'],
    ])
      assert.equal((await request(james, url))[key].length, 0);
    await request(superadmin, access, { revision: 2, rights: { ...all, recordings: false } }, 200, 'PUT');
    assert.equal((await request(james, '/assignments/me')).assignments.length, 1);
    assert.deepEqual(await list(james), []);
    await request(superadmin, access, { revision: 3, rights: all }, 200, 'PUT');
    assert.deepEqual(await list(james), [String(dec)]);
    assert.equal((await list(other)).length, 3);
    assert.equal(await LectureProgress.countDocuments(progress), 1);
    const otherAccess = root + '/students/' + other + '/access/' + dec;
    await request(superadmin, otherAccess, { revision: 0, rights: { ...all, materials: false } }, 200, 'PUT');
    assert.equal((await request(other, '/study-materials')).materials.length, 0);
    assert.equal((await request(james, '/study-materials')).materials.length, 1);
    await request(superadmin, otherAccess, { revision: 1, rights: all }, 200, 'PUT');
    assert.equal((await request(other, '/study-materials')).materials.length, 1);
  });
  await t.test(
    'single and bulk corrections preserve recorded credit and reject invalid or stale marks',
    async () => {
      const url = root + '/classes/' + cls,
        post = url + '/corrections';
      const students = [james, other].map((id) => ({ id, version: null }));
      const data = { students, status: 'present', reason: 'Signed register verified' };
      await request(admin, post, data, 403);
      await request(superadmin, post, { ...data, reason: ' ' }, 400);
      await request(superadmin, post, { ...data, students: [students[0], students[0]] }, 400);
      await request(superadmin, post, data);
      const roster = (await request(superadmin, url)).students;
      assert.equal(roster.find((r) => r._id === String(james)).creditSource, 'live');
      await request(superadmin, post, data, 409);
      await request(superadmin, post, {
        students: [{ id: james, version: roster.find((r) => r._id === String(james)).version }],
        status: 'absent',
        reason: 'Corrected register',
      });
      const info = await request(superadmin, detail);
      assert.equal(info.history[0].manualCorrections.length, 2);
      assert.equal(info.history[0].manualCorrections[0].previousLiveStatus, 'unresolved');
      assert.equal(info.history[0].manualCorrections[1].previous.status, 'present');
      assert.equal(info.history[0].manualCorrections[1].markedBy.name, 'Test Director');
      assert.equal(info.report.classes.find((c) => c.classId === String(cls)).creditSource, 'recorded');
      assert.equal(await Attendance.countDocuments({ liveClass: cls }), 2);
    },
  );
  await t.test('enroll, retain multiple batches, transfer and preserve prior attendance', async () => {
    const add = (b) => '/admin/batches/' + b + '/students';
    await request(superadmin, add(sep), { studentId: fresh });
    await request(superadmin, add(sep), { studentId: fresh }, 409);
    await request(superadmin, add(nov), { studentId: fresh });
    await request(superadmin, add(sep) + '/transfer', { studentId: fresh, targetBatchId: dec });
    const info = await request(superadmin, root + '/students/' + fresh);
    assert.equal(info.membership.currentBatches.length, 2);
    assert.equal(info.membership.transfers[0].actorName, 'Test Director');
    assert.equal(info.membership.previousBatches[0].id, String(sep));
    assert.equal(await User.countDocuments({ _id: fresh }), 1);
    await Batch.updateOne({ _id: nov }, { $pull: { students: other } });
    await request(superadmin, add(dec) + '/transfer', { studentId: other, targetBatchId: nov });
    assert(
      (await request(superadmin, root + '/students/' + other)).report.classes.some(
        (c) => c.classId === String(cls) && c.liveStatus === 'present',
      ),
    );
  });
  if (process.env.LEARNER_UI_BUILD)
    await t.test('Super Admin switches, class roster and mobile layout', () =>
      require('./learner-browser.cjs')(host, token(superadmin)),
    );
});
