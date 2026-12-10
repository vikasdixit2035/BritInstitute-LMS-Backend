const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const jwt = require('jsonwebtoken');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'disposable-engagement-fixture-secret';
const { app } = require('../dist/app');
const { User } = require('../dist/models/User.model');
const { Batch } = require('../dist/models/Batch.model');
const { BatchEnrollment } = require('../dist/models/BatchEnrollment.model');
const { LiveClass } = require('../dist/models/LiveClass.model');
const { Attendance } = require('../dist/models/Attendance.model');
const { Booking } = require('../dist/models/Booking.model');
const { LectureProgress } = require('../dist/models/LectureProgress.model');
const { LearnerEngagement, MentoringAttendanceEvidence } = require('../dist/models/LearnerEngagement.model');
const { classifyEngagement, evaluateLearnerEngagement } = require('../dist/services/learnerEngagement.service');
const { syncZoomAttendanceForLiveClass } = require('../dist/services/zoomAttendanceSync.service');
const { loadStudentAttendance } = require('../dist/services/attendanceCalculation.service');
const { reconcileMentoringAttendance, verifiedMentoringJoin } = require('../dist/services/mentoringAttendance.service');
const { config } = require('../dist/config/env');
const zoom = require('../dist/services/zoom.service');

test('Zoom mentoring requires a single signed-in account and an actual in-meeting join', () => {
  const start = new Date('2026-07-20T12:00:00Z');
  const end = new Date('2026-07-20T12:30:00Z');
  const row = { id: 'account', name: 'Renamed guest', user_email: 'Learner@example.test',
    join_time: '2026-07-20T12:01:00Z', duration: 60 };
  const email = 'learner@example.test';
  assert.equal(verifiedMentoringJoin([row, { ...row, name: 'Phone', join_time: '2026-07-20T12:15:00Z' }], email, start, end).toISOString(),
    '2026-07-20T12:01:00.000Z');
  for (const rows of [[{ ...row, id: '' }], [{ ...row, status: 'in_waiting_room' }],
    [{ ...row, duration: 0 }], [row, { ...row, id: 'different-account' }],
    [row, { ...row, user_email: 'different@example.test' }]]) {
    assert.equal(verifiedMentoringJoin(rows, email, start, end), undefined);
  }
});

test('London day boundaries, eligibility, and unresolved evidence', () => {
  const now = new Date('2026-07-20T23:10:00Z');
  const ago = days => new Date(+now - days * 86_400_000);
  for (const [days, status] of [[13, 'active'], [14, 'inactive'], [20, 'inactive'],
    [21, 'highly_inactive'], [29, 'highly_inactive'], [30, 'critical']]) {
    assert.equal(classifyEngagement(now, ago(40), ago(days), true, false).status, status);
  }
  assert.equal(classifyEngagement(now, ago(13), undefined, true, false), null);
  assert.equal(classifyEngagement(now, ago(40), ago(14), false, false), null);
  assert.equal(classifyEngagement(now, ago(40), ago(14), true, true).status, 'pending_verification');
  assert.equal(classifyEngagement(now, ago(40), ago(14), true, false).inactiveSince.toISOString(), '2026-07-20T23:00:00.000Z');
});

test('bulk learner report, verified activity, notices, permissions and two transfers', async t => {
  const mongo = await MongoMemoryReplSet.create({ binary: { version: '7.0.24' }, replSet: { count: 1 } });
  t.after(async () => { await mongoose.disconnect(); await mongo.stop(); });
  await mongoose.connect(mongo.getUri());
  await Promise.all([User.init(), Batch.init(), BatchEnrollment.init(), LearnerEngagement.init()]);
  const server = await new Promise((resolve, reject) => {
    const running = app.listen(0, '127.0.0.1', () => resolve(running));
    running.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const now = new Date();
  const ago = days => new Date(+now - days * 86_400_000);
  const makeUser = (username, role = 'student') => User.create({
    name: username, username, role, password: 'Disposable1234', password2: 'fixture',
  });
  const [staff, admin, teacher, live, recorded, mentoring, inactive, pending, recent] = await Promise.all([
    makeUser('superstaff', 'superadmin'), makeUser('adminstaff', 'admin'), makeUser('teacherstaff', 'teacher'),
    ...['live', 'recorded', 'mentoring', 'inactive', 'pending', 'recent'].map(name => makeUser(name)),
  ]);
  const course = new mongoose.Types.ObjectId();
  const cohort = [live, recorded, mentoring, inactive, pending, recent];
  const june = await Batch.create({ name: 'June', course, createdBy: staff._id, startDate: ago(50),
    students: cohort.map(user => user._id) });
  const [august, october] = await Batch.create(['August', 'October'].map(name => ({
    name, course, createdBy: staff._id, startDate: ago(2),
  })));
  await BatchEnrollment.create(cohort.map(user => ({
    student: user._id, batch: june._id, joinedAt: ago(user === recent ? 2 : 15),
  })));
  const ended = await LiveClass.create({ batch: june._id, classNumber: '1', topic: 'Engagement fixture',
    duration: 60, scheduledAt: ago(4), startedAt: ago(4), endedAt: ago(4), status: 'ended',
    meetingLink: 'https://example.invalid/test', createdBy: staff._id, zoomAttendanceSyncStatus: 'review' });
  await Attendance.create([live, recorded, mentoring, inactive].map(user => ({
    student: user._id, liveClass: ended._id, batch: june._id, status: user === live ? 'present' : 'absent',
    attendanceSource: 'manual', isManualOverride: true, markedAt: ago(3),
  })));
  await LectureProgress.create({ student: recorded._id, batch: june._id, lecture: new mongoose.Types.ObjectId(),
    isCompleted: true, verifiedPlaybackProtocol: true, attendanceClass: ended._id, recordingAttendanceEarnedAt: ago(3) });
  const booking = await Booking.create({ student: mentoring._id, mentor: teacher._id, topic: 'Mentoring',
    dateTime: ago(3), duration: 30, status: 'completed' });
  await Booking.create({ student: inactive._id, mentor: teacher._id, topic: 'Booking only',
    dateTime: ago(2), duration: 30, status: 'accepted' });
  await evaluateLearnerEngagement(now);

  const api = (user, path, method = 'GET', body) => fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
    method, headers: { 'Content-Type': 'application/json',
      ...(user ? { Authorization: 'Bearer ' + jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const status = async user => (await LearnerEngagement.findById(user._id).lean())?.status;
  assert.equal(await status(live), 'active');
  assert.equal(await status(recorded), 'active');
  assert.equal(await status(mentoring), 'pending_verification');
  assert.equal(await status(inactive), 'inactive');
  assert.equal(await status(pending), 'pending_verification');
  assert.equal(await status(recent), undefined);
  assert.equal((await api(null, 'superadmin/engagement')).status, 401);
  for (const user of [admin, teacher, inactive]) {
    assert.equal((await api(user, 'superadmin/engagement')).status, 403);
    assert.equal((await api(user, 'superadmin/engagement/export')).status, 403);
  }
  assert.equal((await api(staff, 'superadmin/engagement/mentoring/' + booking._id, 'PUT',
    { attendedAt: ago(3).toISOString() })).status, 200);
  assert.equal(await status(mentoring), 'active');
  assert.equal(await MentoringAttendanceEvidence.countDocuments({ _id: booking._id }), 1);
  await User.updateOne({ _id: mentoring._id }, { $set: { email: 'verified@example.test' } });
  const automatic = await Booking.create({ student: mentoring._id, mentor: teacher._id, topic: 'Automatic QA mentoring',
    dateTime: ago(2), duration: 30, status: 'completed', zoomMeetingId: '100000001' });
  const previousZoom = config.zoom;
  const previousFrom = config.zoomMentoringAttendanceFrom;
  t.after(() => { config.zoom = previousZoom; config.zoomMentoringAttendanceFrom = previousFrom; });
  config.zoom = { ...previousZoom, accountId: 'mock', clientId: 'mock', clientSecret: 'mock' };
  config.zoomMentoringAttendanceFrom = ago(7).toISOString();
  const occurrences = t.mock.method(zoom, 'listZoomPastOccurrences', async () =>
    [{ uuid: 'verified-occurrence', start_time: ago(2).toISOString() }]);
  t.mock.method(zoom, 'getZoomPastParticipants', async uuid => {
    assert.equal(uuid, 'verified-occurrence');
    return [{ id: 'zoom-account', name: 'Different Display Name', user_email: 'verified@example.test',
      join_time: ago(2).toISOString(), duration: 600 }];
  });
  await reconcileMentoringAttendance(now);
  await reconcileMentoringAttendance(now);
  assert.equal(occurrences.mock.callCount(), 1);
  const automaticRows = await MentoringAttendanceEvidence.find({ _id: automatic._id }).lean();
  assert.equal(automaticRows.length, 1);
  assert.equal(automaticRows[0].source, 'zoom');
  assert.equal((await MentoringAttendanceEvidence.findById(booking._id)).source, 'manual');
  await evaluateLearnerEngagement();
  assert.equal((await LearnerEngagement.findById(inactive._id)).notifications.length, 1);
  assert.equal((await (await api(staff, 'superadmin/engagement?days=14&search=inactive')).json()).total, 1);
  const exported = await api(staff, 'superadmin/engagement/export?days=14');
  assert.match(exported.headers.get('content-type'), /csv/);
  assert.match(await exported.text(), /"inactive"/);
  assert.equal((await api(teacher, 'admin/batches/' + june._id + '/students/transfer', 'POST',
    { studentId: String(live._id), targetBatchId: String(august._id) })).status, 403);

  for (const [from, to] of [[june, august], [august, october]]) {
    assert.equal((await api(admin, 'admin/batches/' + from._id + '/students/transfer', 'POST',
      { studentId: String(live._id), targetBatchId: String(to._id) })).status, 200);
  }
  const { users } = await (await api(staff, 'admin/users?search=live')).json();
  assert.deepEqual(users[0].currentBatches.map(batch => batch.name), ['October']);
  assert.deepEqual(new Set(users[0].previousBatches.map(batch => batch.name)), new Set(['June', 'August']));
  assert.deepEqual(users[0].transfers.map(row => [row.from.name, row.to.name, row.actorId]),
    [['August', 'October', String(admin._id)], ['June', 'August', String(admin._id)]]);
  assert.equal(await Attendance.countDocuments({ student: live._id, liveClass: ended._id }), 1);
  assert.equal(await LearnerEngagement.countDocuments({ _id: live._id }), 1);
  assert.equal((await LearnerEngagement.findById(live._id)).currentBatches[0].name, 'October');

  const escalatedAt = new Date(+now + 7 * 86_400_000);
  await evaluateLearnerEngagement(escalatedAt);
  await evaluateLearnerEngagement(new Date(+escalatedAt + 1000));
  const escalated = await LearnerEngagement.findById(inactive._id);
  assert.equal(escalated.status, 'highly_inactive');
  assert.deepEqual(escalated.notifications.map(row => row.status), ['inactive', 'highly_inactive']);
  await Attendance.updateOne({ student: inactive._id, liveClass: ended._id }, { $set: { status: 'present' } });
  await evaluateLearnerEngagement(new Date(+escalatedAt + 2000));
  assert.equal(await status(inactive), 'active');
  assert.equal((await User.findById(inactive._id)).isActive, true);

  await User.updateOne({ _id: recorded._id }, { $set: { email: 'zoom-learner@example.test' } });
  const backfill = await LiveClass.create({ batch: june._id, classNumber: '2', topic: 'Zoom backfill fixture',
    duration: 10, scheduledAt: ago(1), startedAt: ago(1), endedAt: new Date(+ago(1) + 600_000),
    status: 'ended', meetingLink: 'https://example.invalid/test', createdBy: staff._id,
    zoomMeetingId: '200000001', zoomMeetingUuid: 'backfill-occurrence', zoomOccurrenceVerifiedAt: now,
    zoomAttendanceSyncStatus: 'review', attendanceThresholdPercent: 30 });
  await Attendance.create({ student: recorded._id, liveClass: backfill._id, batch: june._id,
    status: 'present', attendanceSource: 'recorded' });
  zoom.getZoomPastParticipants.mock.mockImplementation(async uuid => {
    assert.equal(uuid, 'backfill-occurrence');
    return [{ id: 'signed-in-zoom', name: 'Guest', user_email: 'zoom-learner@example.test',
      join_time: ago(1).toISOString(), leave_time: new Date(+ago(1) + 180_000).toISOString(), duration: 180 }];
  });
  await syncZoomAttendanceForLiveClass(String(backfill._id));
  const recovered = await Attendance.find({ liveClass: backfill._id, student: recorded._id }).lean();
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].attendanceSource, 'live');
  assert.equal(recovered[0].historicalRecordedCredit, true);
  const studentAttendance = await loadStudentAttendance(String(recorded._id));
  const recoveredClass = studentAttendance.rows.find(row => row.classId === String(backfill._id));
  assert.equal(recoveredClass.liveStatus, 'present');
  assert.equal(recoveredClass.recorded, true);
  assert.equal(recoveredClass.creditSource, 'live');
});
