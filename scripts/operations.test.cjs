const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
process.env.JWT_SECRET = randomUUID();
process.env.NODE_ENV = 'test';
const { app } = require('../dist/app');
const model = (name) => require('../dist/models/' + name + '.model')[name];
const { Knowledge } = require('../dist/models/AITutor.model');
const { retrieve } = require('../dist/services/aiKnowledge');
const { loadStudentAttendance } = require('../dist/services/attendanceCalculation.service');

test('read-only operations and approved knowledge with temporary records', async (t) => {
  const database = await MongoMemoryServer.create();
  t.after(async () => {
    await mongoose.disconnect();
    await database.stop();
  });
  await mongoose.connect(database.getUri('operations_test'));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const id = () => new mongoose.Types.ObjectId();
  const people = ['superadmin', 'admin', 'student', 'teacher'].map((role) => ({
    _id: id(),
    name: 'Fixture ' + role,
    username: randomUUID(),
    role,
    isActive: true,
  }));
  await model('User').collection.insertMany(people);
  const student = people[2]._id,
    course = id(),
    batch = id(),
    other = id();
  const now = Date.now(),
    past = new Date(now - 7200000),
    future = new Date(now + 86400000);
  await model('Course').collection.insertOne({ _id: course, title: 'Analytics' });
  await model('Batch').collection.insertMany([
    { _id: batch, course, name: 'Blue', students: [student], isActive: true },
    { _id: other, course, name: 'Green', students: [], isActive: true },
  ]);
  const live = id();
  await model('LiveClass').collection.insertMany([
    {
      _id: live,
      topic: 'SQL',
      status: 'ended',
      scheduledAt: past,
      endedAt: past,
      batch,
      zoomAttendanceSyncStatus: 'failed',
      zoomAttendanceFailure: 'private@example.invalid',
    },
    { topic: 'Python', batch, status: 'scheduled', scheduledAt: future, instructor: people[3]._id },
  ]);
  await model('Attendance').collection.insertOne({
    liveClass: live,
    student,
    batch,
    status: 'present',
    attendanceSource: 'live',
  });
  const email = {
    sessionAt: future,
    audience: 'learner',
    kind: 'approval',
    state: 'sent',
    payload: { token: 'do-not-return' },
  };
  await model('Booking').collection.insertOne({
    student,
    mentor: people[3]._id,
    status: 'pending',
    topic: 'Mentoring',
    dateTime: future,
    emailNotifications: [
      { ...email, _id: id() },
      { ...email, _id: id() },
      { ...email, _id: id(), state: 'failed', lastError: 'private@example.invalid' },
    ],
  });
  await model('LearnerEngagement').collection.insertOne({
    _id: student,
    status: 'inactive',
    inactiveReason: 'no_activity',
    evaluatedAt: past,
    name: 'Synthetic',
  });
  const api = async (role, path, status = 200, body) => {
    const headers = { 'Content-Type': 'application/json' };
    const who = people.find((v) => v.role === role);
    if (who)
      headers.Authorization = 'Bearer ' + jwt.sign({ id: String(who._id) }, process.env.JWT_SECRET);
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      headers,
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
    });
    assert.equal(res.status, status, path);
    const data = await res.json();
    assert.doesNotMatch(JSON.stringify(data), /private@example|do-not-return/);
    return data;
  };
  await t.test('role restrictions and no automation writes', async () => {
    for (const role of ['student', 'teacher', ''])
      await api(role, 'operations/overview', role ? 403 : 401);
    await api('admin', 'operations/automation', 403);
    await api('superadmin', 'operations/automation', 404, {});
    await api('admin', 'ai-assistant/admin/sources/' + batch, 403);
  });
  await t.test('schedules, notification uniqueness and masked automation records', async () => {
    const before = await model('Booking').collection.findOne({});
    const overview = await api('admin', 'operations/overview');
    assert.equal(overview.classes[0].title, 'Python');
    assert.match(overview.appointments[0].detail, /Fixture student/);
    const monitor = await api('superadmin', 'operations/automation');
    assert.equal(monitor.duplicates, 1);
    assert.equal(monitor.emails.length, 3);
    assert.equal(monitor.problems.length, 1);
    const alerts = await api('superadmin', 'operations/notifications');
    assert.equal(new Set(alerts.map((v) => v.id)).size, alerts.length);
    assert.ok(alerts.some((a) => a.category === 'engagement'));
    assert.ok(
      !(await api('admin', 'operations/notifications')).some(
        (a) => a.category === 'automation' || a.category === 'engagement',
      ),
    );
    assert.deepEqual(await model('Booking').collection.findOne({}), before);
  });
  await t.test('batch, date, learner and role constraints use canonical coverage', async () => {
    const url = 'operations/analytics?batch=' + batch;
    const canonical = (await loadStudentAttendance(String(student))).summary;
    const row = (await api('admin', url)).rows[0];
    assert.equal(row.overall, canonical.overallCoveragePercentage);
    assert.equal(row.covered, 1);
    assert.ok(!('ai' in row));
    assert.equal((await api('superadmin', url)).rows[0].status, 'inactive');
    assert.equal((await api('admin', url + '&to=2000-01-01')).rows[0].overall, null);
    assert.equal((await api('admin', url + '&learner=' + id())).rows.length, 0);
    await api('admin', url + '&from=bad', 400);
    await api('admin', 'operations/analytics?batch=bad', 400);
  });
  await t.test(
    'approved imports retain batch scope and exclude meeting links and private speakers',
    async () => {
      const transcript = id(),
        material = id(),
        plan = id();
      await model('FoundationResource').collection.insertOne({
        _id: transcript,
        title: 'Lecture',
        zoomTranscript: [{ start: 42, speaker: 'not exported', text: 'LimeProject lab' }],
      });
      await model('StudyMaterial').collection.insertOne({
        _id: material,
        batch,
        title: 'Study',
        description: 'LimeProject notes',
        materialUrl: 'https://example.invalid',
      });
      await model('Curriculum').collection.insertOne({
        _id: plan,
        batch,
        course,
        title: 'Course',
        modules: [{ title: 'Module', topics: [{ title: 'LimeProject', meetingLink: 'private link' }] }],
      });
      const url = 'ai-assistant/admin/sources/' + batch;
      const list = await api('superadmin', url);
      assert.equal(list.length, 3);
      for (const v of list) {
        await api('superadmin', url, 400, { source: v._id, kind: v.kind, approved: false });
        await api('superadmin', url, 200, { source: v._id, kind: v.kind, approved: true });
      }
      await api('superadmin', 'ai-assistant/admin/sources/' + other, 404, {
        kind: 'Material',
        source: material,
        approved: true,
      });
      assert.equal((await retrieve(String(batch), String(course), 'LimeProject')).length, 0);
      await Knowledge.updateMany({ batch: String(batch) }, { $set: { enabled: true } });
      const results = await retrieve(String(batch), String(course), 'LimeProject');
      assert.equal(results.length, 3);
      assert.ok(results.some((r) => r.text.includes('[42s]')));
      assert.doesNotMatch(JSON.stringify(results), /private link|not exported|example.invalid/);
      assert.equal((await retrieve(String(other), String(course), 'LimeProject')).length, 0);
    },
  );
  await t.test('searchable PDF extraction is local, verified and scoped', async () => {
    // Minimal one-page synthetic PDF, no external files.
    const stream = 'BT /F1 12 Tf 30 160 Td (CobaltLab has nine samples) Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 350 250] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    ];
    let pdf = '%PDF-1.4\n',
      xref = 'xref\n0 6\n0000000000 65535 f \n';
    objects.forEach((obj, i) => {
      xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
      pdf += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
    });
    pdf += xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF';
    await api('superadmin', 'ai-assistant/admin/docs', 200, {
      batch,
      title: 'PDF exercise',
      kind: 'PDF',
      data: Buffer.from(pdf).toString('base64'),
    });
    const doc = await Knowledge.findOne({ kind: 'PDF' });
    assert.equal(doc.status, 'Indexed');
    assert.equal(doc.enabled, false);
    await Knowledge.updateOne({ _id: doc._id }, { $set: { enabled: true } });
    const result = await retrieve(String(batch), String(course), 'CobaltLab');
    assert.equal(result.length, 1);
    assert.match(result[0].text, /nine samples/);
    assert.ok(!result[0].share);
    assert.equal((await retrieve(String(other), String(course), 'CobaltLab')).length, 0);
  });
});
