const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const jwt = require('jsonwebtoken');
const express = require('express');
const path = require('node:path');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'disposable-reconciliation-test-secret';
const { app } = require('../dist/app');
const { LiveClass } = require('../dist/models/LiveClass.model');
const { Attendance } = require('../dist/models/Attendance.model');
const { Batch } = require('../dist/models/Batch.model');
const { BatchEnrollment } = require('../dist/models/BatchEnrollment.model');
const { User } = require('../dist/models/User.model');
const { Course } = require('../dist/models/Course.model');
const { LectureProgress } = require('../dist/models/LectureProgress.model');
const { ZoomRegistration } = require('../dist/models/ZoomRegistration.model');
const { auditAttendance } = require('./attendance-reconciliation-audit.cjs');
const { verifiedLiveSeconds, syncPendingZoomAttendance } = require('../dist/services/zoomAttendanceSync.service');
const { loadStudentAttendance } = require('../dist/services/attendanceCalculation.service');
const zoom = require('../dist/services/zoom.service');

test('overlapping reconnects and devices count only unique meeting seconds', () => {
  const session = (start, end) => ({
    join_time: new Date(start * 1000).toISOString(), leave_time: new Date(end * 1000).toISOString(), duration: end - start,
  });
  assert.equal(verifiedLiveSeconds([session(0, 80), session(60, 120), session(120, 180)]), 180);
});

test('persisted historical recovery, deadline, report repair, unique credit and audited admin reconciliation', async t => {
  const mongo = await MongoMemoryReplSet.create({ binary: { version: '7.0.24' }, replSet: { count: 1 } });
  const qa = express();
  qa.use('/api', (req, res) => { req.url = '/api' + req.url; app(req, res); });
  if (process.env.ATTENDANCE_BROWSER_QA === '1') {
    const dist = path.resolve(__dirname, '../../BritInstitute-LMS-Front/dist');
    qa.use(express.static(dist));
    qa.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  const server = await new Promise((resolve, reject) => {
    const listener = qa.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
  });
  await mongoose.connect(mongo.getUri());
  await Promise.all([User.init(), BatchEnrollment.init(), Attendance.init(), ZoomRegistration.init()]);
  const ages = minutes => new Date(Date.now() - minutes * 60_000);
  const make = (name, role = 'student') => User.create({
    name, username: name, email: name.toLowerCase() + '@example.test', role, password: 'fixture-pass', password2: 'fixture-pass',
  });
  const [staff, admin, exact, above, below, none, manual, recorded] = await Promise.all([
    make('ReconciliationQA', 'superadmin'), make('AttendanceAdmin', 'admin'), make('ExactLearner'),
    make('AboveLearner'), make('BelowLearner'), make('NoMatchLearner'), make('ManualLearner'), make('RecordedLearner'),
  ]);
  const course = await Course.create({ title: 'Attendance Reconciliation QA', description: 'Disposable local fixture', createdBy: staff._id });
  await User.updateMany({ role: 'student' }, { $set: { enrolledCourse: course._id } });
  const first = await Batch.create({ name: 'History QA', course: course._id, createdBy: staff._id, startDate: ages(20_000),
    students: [above, below, none, manual, recorded].map(u => u._id) });
  const second = await Batch.create({ name: 'Current QA', course: course._id, createdBy: staff._id, startDate: ages(10_000),
    students: [exact, above].map(u => u._id) });
  await BatchEnrollment.create([
    ...[exact, above, below, none, manual, recorded].map(u => ({
      student: u._id, batch: first._id, joinedAt: ages(20_000),
      ...(u === exact ? { leftAt: ages(3000), isActive: false } : {}),
    })),
    ...[exact, above].map(u => ({ student: u._id, batch: second._id, joinedAt: ages(3000) })),
  ]);
  const makeClass = (label, topic, batch, end, zoomMeetingId, uuid, status = 'failed') => LiveClass.create({
    batch: batch._id, classNumber: label, topic, duration: 10, status: 'ended',
    scheduledAt: ages(end + 10), startedAt: ages(end + 10), endedAt: ages(end),
    zoomMeetingId, zoomMeetingUuid: uuid, ...(uuid ? { zoomOccurrenceVerifiedAt: ages(end) } : {}),
    zoomAttendanceSyncStatus: status,
    meetingLink: 'https://example.invalid/course', createdBy: staff._id,
  });
  const historical = await makeClass('Class 32', 'Historical repaired instance', first, 6000, '900001', 'stale-uuid');
  const unavailable = await makeClass('Class 33', 'Missing evidence', first, 5600, '900002', 'missing-uuid', 'completed');
  const recent = await makeClass('Class 34', 'Delayed report', second, 55, '900003', 'recent-uuid', 'pending');
  const expired = await makeClass('Class 35', 'Previous retry expired', second, 1800, '900004', 'expired-uuid');
  await LiveClass.updateOne({ _id: expired._id }, { $set: {
    zoomAttendanceReconciliationAttempts: 2, zoomAttendanceFailure: 'zoom_http_429',
  } });
  await Attendance.create([
    { liveClass: historical._id, student: manual._id, batch: first._id, status: 'absent', attendanceSource: 'manual' },
    { liveClass: unavailable._id, student: exact._id, batch: first._id, status: 'present', attendanceSource: 'live' },
    { liveClass: unavailable._id, student: above._id, batch: first._id, status: 'absent', attendanceSource: 'legacy' },
  ]);
  await LectureProgress.create({ lecture: new mongoose.Types.ObjectId(), batch: first._id, student: recorded._id,
    verifiedPlaybackProtocol: true, attendanceClass: unavailable._id, recordingAttendanceEarnedAt: new Date() });
  await LectureProgress.create({ lecture: new mongoose.Types.ObjectId(), batch: first._id, student: exact._id,
    verifiedPlaybackProtocol: true, attendanceClass: historical._id, recordingAttendanceEarnedAt: new Date() });
  await ZoomRegistration.create({ student: exact._id, liveClass: historical._id, zoomMeetingId: '900001',
    zoomRegistrantId: 'verified-registrant', joinUrl: 'https://example.invalid/registered' });
  const reportRow = (cls, start, end, identity) => ({
    ...identity, join_time: new Date(+cls.startedAt + start * 1000).toISOString(),
    leave_time: new Date(+cls.startedAt + end * 1000).toISOString(), duration: end - start,
  });
  const emailIdentity = u => ({ name: 'Renamed device', id: String(u._id), user_email: u.email });
  t.mock.method(zoom, 'listZoomPastOccurrences', async id => id === '900001' ?
    [{ uuid: 'correct-history', start_time: historical.startedAt.toISOString() }] : []);
  let recentReady = false;
  const attempts = [];
  t.mock.method(zoom, 'getZoomPastParticipants', async uuid => {
    attempts.push(uuid);
    if (uuid === 'stale-uuid') throw new zoom.ZoomApiError('Fixture unavailable UUID', 404);
    if (uuid === 'missing-uuid') return [];
    if (uuid === 'recent-uuid') {
      if (!recentReady) throw new zoom.ZoomApiError('Fixture delayed report', 429, 60_000);
      return [reportRow(recent, 0, 200, emailIdentity(exact)), reportRow(recent, 0, 600, emailIdentity(staff))];
    }
    assert.equal(uuid, 'correct-history');
    return [
      reportRow(historical, 0, 120, { registrant_id: 'verified-registrant', name: 'Dummy name' }),
      reportRow(historical, 60, 180, { registrant_id: 'verified-registrant', name: 'Mobile guest' }),
      reportRow(historical, 0, 181, emailIdentity(above)),
      reportRow(historical, 0, 179, emailIdentity(below)),
      reportRow(historical, 0, 600, emailIdentity(manual)),
      reportRow(historical, 0, 600, emailIdentity(staff)),
    ];
  });
  const baseline = await auditAttendance(mongoose.connection.db);
  assert.equal(baseline.learners, 6);
  assert.equal(baseline.batches, 2);
  assert.equal(baseline.classes, 4);
  assert.equal(baseline.baseline.attendanceRows, 3);
  await syncPendingZoomAttendance();
  assert.equal((await LiveClass.findById(historical._id)).zoomMeetingUuid, 'correct-history');
  const inspected = await LiveClass.findById(unavailable._id);
  assert.ok(inspected.zoomAttendanceFinalizedAt);
  assert.equal(inspected.zoomAttendancePreviouslyCompleted, true);
  assert.ok((await LiveClass.findById(expired._id)).zoomAttendanceFinalizedAt);
  assert.equal(attempts.includes('expired-uuid'), false);
  const exactRows = (await loadStudentAttendance(String(exact._id))).rows;
  const verified = exactRows.find(row => row.classId === String(historical._id));
  assert.equal(verified.liveStatus, 'present');
  assert.equal(verified.recorded, true);
  assert.equal(verified.creditSource, 'live');
  const rows = await Attendance.find({ liveClass: historical._id }).lean();
  const status = student => rows.find(row => String(row.student) === String(student._id))?.status;
  assert.equal(status(above), 'present');
  assert.equal(status(below), 'absent');
  assert.equal(status(none), 'absent');
  assert.equal(status(manual), 'absent');
  assert.equal(rows.length, 6);
  const stillVerified = (await loadStudentAttendance(String(above._id))).rows.find(row => row.classId === String(unavailable._id));
  assert.equal(stillVerified.liveStatus, 'absent');
  assert.equal(stillVerified.record.attendanceSource, 'legacy');
  const recordingOnly = (await loadStudentAttendance(String(recorded._id))).rows.find(row => row.classId === String(unavailable._id));
  assert.equal(recordingOnly.creditSource, 'recorded');
  assert.equal(recordingOnly.liveStatus, 'unresolved');
  assert.equal((await LiveClass.findById(recent._id)).zoomAttendanceFailure, 'zoom_http_429');
  assert.ok((await LiveClass.findById(recent._id)).zoomAttendanceNextAttemptAt > new Date());
  recentReady = true;
  await LiveClass.updateOne({ _id: recent._id }, { $set: { zoomAttendanceNextAttemptAt: ages(1) } });
  await syncPendingZoomAttendance();
  await syncPendingZoomAttendance();
  assert.equal(await Attendance.countDocuments({ liveClass: recent._id }), 2);
  assert.equal(attempts.filter(uuid => uuid === 'missing-uuid').length, 1);
  assert.equal(attempts.filter(uuid => uuid === 'recent-uuid').length, 2);

  const token = user => jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET);
  const base = 'http://127.0.0.1:' + server.address().port;
  const api = (user, pathname, decisions) => fetch(base + '/api/' + pathname, {
    method: decisions ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token(user), 'Content-Type': 'application/json' },
    ...(decisions ? { body: JSON.stringify({ decisions }) } : {}),
  });
  const prefix = 'superadmin/attendance-reconciliation';
  const endpoint = prefix + '/' + unavailable._id;
  assert.equal((await api(admin, endpoint)).status, 403);
  const cases = await (await api(staff, endpoint)).json();
  assert.equal(cases.cases.length, 4);
  assert.ok(cases.cases.every(row => row.reason === 'empty_participant_report'));
  assert.deepEqual((await (await api(staff, prefix)).json()).classes.map(row => row.id),
    [String(expired._id), String(unavailable._id)]);
  const decisions = [manual, none].map(user => ({
    studentId: String(user._id), status: 'present', reason: 'Checked class evidence', evidence: 'fixture report row ' + user.name,
  }));
  assert.equal((await api(staff, endpoint, [{ ...decisions[0], evidence: '' }])).status, 400);
  assert.ok((await (await api(staff, endpoint, decisions)).json()).outcomes.every(result => result.saved));
  assert.equal((await (await api(staff, endpoint, decisions)).json()).outcomes.filter(result => result.saved).length, 0);
  const auditTrail = await Attendance.findOne({ liveClass: unavailable._id, student: manual._id }).select('+manualCorrections').lean();
  assert.equal(auditTrail.manualCorrections.length, 1);
  assert.equal(auditTrail.manualCorrections[0].evidence, decisions[0].evidence);
  const after = await auditAttendance(mongoose.connection.db);
  assert.ok(after.results.pending + after.results.unresolved < baseline.results.pending + baseline.results.unresolved);
  const automatedResolutions = after.results.present + after.results.absent - baseline.results.present - baseline.results.absent - decisions.length;
  console.log('Fixture audit', JSON.stringify({
    learners: after.learners, batches: after.batches, classes: after.classes,
    storedAttendanceBefore: baseline.baseline.attendanceRows, storedAttendanceAfter: after.baseline.attendanceRows,
    before: baseline.results, after: after.results, automatedResolutions, manualResolutions: decisions.length,
    remainingReasons: after.remainingReasons,
  }));
  if (process.env.ATTENDANCE_BROWSER_QA === '1') {
    await require('./attendance-reconciliation-browser.cjs')({ base, token, exact, admin, staff });
  }
});
