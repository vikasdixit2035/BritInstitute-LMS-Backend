const assert = require('node:assert/strict');
const { test } = require('node:test');
const calculation = require('../dist/services/attendanceCalculation.service');
const scopeService = require('../dist/services/attendanceScope.service');
const revisionService = require('../dist/services/attendanceRevision.service');
const { earnedRecordingClasses } = require('../dist/services/recordedAttendance.service');
const { getStudentPortalSummary } = require('../dist/controllers/studentPortal.controller');
const { getStudentLiveClasses } = require('../dist/controllers/liveClass.controller');
const { getStudentClassReport } = require('../dist/controllers/studentClassReport.controller');
const { getStudentBatchReport } = require('../dist/controllers/batch.controller');
const { readAttendanceRevision } = require('../dist/controllers/attendanceRevision.controller');
const { adminOnly } = require('../dist/middleware/admin.middleware');

const now = Date.now();
const past = new Date(now - 86_400_000);
const future = new Date(now + 86_400_000);
const studentId = '000000000000000000000001';
const batchId = '000000000000000000000011';
const oldBatch = '000000000000000000000012';

const makeClass = (_id, overrides = {}) => ({
  _id, batch: batchId, status: 'ended', scheduledAt: past, endedAt: past,
  classNumber: _id, topic: _id, duration: 60, zoomAttendanceSyncStatus: 'completed',
  ...overrides,
  toObject() { return { ...this }; },
});
const record = (liveClass, status, attendanceSource, details = {}) => ({
  liveClass, status, attendanceSource, ...details,
});
const query = value => ({
  select() { return this; },
  sort() { return this; },
  populate() { return this; },
  lean: async () => value,
  then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
});
const res = () => ({
  statusCode: 200, status(code) { this.statusCode = code; return this; },
  set(header, value) { this.headers ??= {}; this.headers[header] = value; return this; },
  json(data) { this.body = data; return this; },
});

test('live, recorded, and combined percentages use distinct documented denominators', () => {
  const classes = ['live', 'missed', 'recorded', 'both', 'short', 'pending', 'unresolved'].map(id =>
    makeClass(id, id === 'pending' ? { zoomAttendanceSyncStatus: 'syncing', endedAt: new Date(now - 60_000) } : {}));
  const rows = [
    record('live', 'present', 'live'), record('missed', 'absent', 'manual'),
    record('recorded', 'absent', 'manual'), record('both', 'present', 'live'),
    record('short', 'absent', 'manual'),
  ];
  const progress = [
    { lecture: 'rec-1', verifiedPlaybackProtocol: true, verifiedWatchSeconds: 20, isCompleted: true,
      attendanceClass: 'recorded', recordingAttendanceEarnedAt: past },
    { lecture: 'rec-2', verifiedPlaybackProtocol: true, verifiedWatchSeconds: 20, isCompleted: true,
      attendanceClass: 'both', recordingAttendanceEarnedAt: past },
    { lecture: 'rec-3', verifiedPlaybackProtocol: true, verifiedWatchSeconds: 19.8, isCompleted: false },
  ];
  const earned = earnedRecordingClasses(progress, []);
  const { rows: results, summary } = calculation.calculateAttendance(classes, rows, earned, new Set(), now);
  assert.equal(summary.liveAttendancePercentage, 40);
  assert.equal(summary.recordedAttendancePercentage, 29);
  assert.equal(summary.overallCoveragePercentage, 43);
  assert.equal(summary.certificateAttendancePercentage, 60);
  assert.equal(summary.pendingVerificationClasses, 2);
  assert.equal(summary.pendingClasses, 1);
  assert.equal(summary.unresolvedClasses, 1);
  assert.equal(summary.recordedOnlyClasses, 1);
  assert.equal(results.find(row => row.classId === 'both').creditSource, 'live');
  assert.equal(results.find(row => row.classId === 'recorded').liveStatus, 'absent');
  assert.equal(results.find(row => row.classId === 'short').recorded, false);
});

test('manual corrections win over Zoom and historical duplicate evidence stays a single class credit', () => {
  const cls = makeClass('one', { batch: oldBatch });
  const data = calculation.calculateAttendance([cls, cls], [
    record('one', 'present', 'live', { markedAt: future }),
    record('one', 'present', 'manual', { manualMarkedAt: new Date(+past - 1000) }),
    record('one', 'absent', 'legacy', { isManualOverride: true, manualMarkedAt: past }),
  ], new Set(['one']), new Set(['one']), now);
  assert.equal(data.summary.finishedClasses, 1);
  assert.equal(data.summary.liveAbsent, 1);
  assert.equal(data.summary.recordedOnlyClasses, 1);
  assert.equal(data.summary.coveredClasses, 1);
  assert.equal(data.rows[0].manual, true);
});

test('cancelled, legacy archived schedules, and upcoming classes never inflate completed credit', () => {
  const classes = [
    makeClass('cancelled', { status: 'cancelled' }),
    makeClass('archived-scheduled', { status: 'scheduled', archivedAt: past }),
    makeClass('upcoming', { scheduledAt: future, status: 'scheduled' }),
  ];
  const { rows, summary } = calculation.calculateAttendance(classes,
    classes.map(cls => record(cls._id, 'present', 'live')),
    new Set(classes.map(cls => cls._id)), new Set(), now);
  assert.deepEqual(rows.map(row => row.liveStatus), ['cancelled', 'cancelled', 'pending']);
  assert.equal(summary.finishedClasses, 0);
  assert.equal(summary.cancelledClasses, 2);
  assert.equal(summary.upcomingClasses, 1);
  assert.equal(summary.coveredClasses, 0);
  assert.equal(summary.liveAttendancePercentage, 0);
  assert.equal(summary.overallCoveragePercentage, 0);
  assert.equal(calculation.attendanceMeetsCertificateRequirement(summary), false);
});

test('unknown presence stays unresolved and only a dated verified absence or manual decision counts absent', () => {
  const data = calculation.calculateAttendance(
    ['unknown', 'dated', 'recorded-legacy', 'waiting', 'legacy-present'].map(id =>
      makeClass(id, id === 'waiting' ? { zoomAttendanceSyncStatus: 'failed', endedAt: new Date(now - 60_000) } : {})),
    [
      record('unknown', 'absent', 'legacy'), record('dated', 'absent', 'legacy'),
      record('recorded-legacy', 'absent', 'recorded'), record('legacy-present', 'present', 'legacy'),
    ],
    new Set(), new Set(['dated', 'recorded-legacy']), now
  );
  assert.deepEqual(data.rows.map(row => row.liveStatus), ['unresolved', 'absent', 'unresolved', 'pending', 'unresolved']);
  assert.equal(data.summary.coveredClasses, 1);
  assert.equal(data.summary.legacyAttended, 1);
  assert.equal(data.rows.find(row => row.classId === 'legacy-present').creditSource, 'legacy');
  assert.equal(data.summary.liveAttended, 0);
  assert.equal(data.summary.verifiedLiveClasses, 1);
  assert.equal(data.summary.recordedAttendancePercentage, 0);
  assert.equal(data.summary.eligibleOverallClasses, 2);
  assert.equal(data.summary.overallCoveragePercentage, 20);
  assert.equal(data.summary.certificateAttendancePercentage, 50);
  assert.equal(data.summary.unverifiedUncoveredClasses, 3);
});

test('overdue verification is routed to review while verified absence survives a failed class sync', () => {
  const cls = makeClass('overdue', { zoomAttendanceSyncStatus: 'failed', endedAt: new Date(now - 24 * 60 * 60_000) });
  assert.equal(calculation.calculateAttendance([cls], [], new Set(), new Set(), now).rows[0].liveStatus, 'unresolved');
  assert.equal(calculation.calculateAttendance([cls], [record('overdue', 'absent', 'live')], new Set(), new Set(), now)
    .rows[0].liveStatus, 'absent');
});

test('certificate uses combined attendance and blocks only unresolved classes without a credit', () => {
  const classes = ['first', 'second', 'third'].map(id => makeClass(id, { zoomAttendanceSyncStatus: 'review' }));
  const records = [record('first', 'present', 'live'), record('second', 'absent', 'manual')];
  const covered = calculation.calculateAttendance(classes, records, new Set(['second', 'third']), new Set(), now);
  assert.equal(covered.summary.overallCoveragePercentage, 100);
  assert.equal(covered.summary.liveAttendancePercentage, 50);
  assert.equal(calculation.attendanceMeetsCertificateRequirement(covered.summary), true);
  const unresolved = calculation.calculateAttendance(classes, records, new Set(['second']), new Set(), now);
  assert.equal(unresolved.summary.unverifiedUncoveredClasses, 1);
  assert.equal(calculation.attendanceMeetsCertificateRequirement(unresolved.summary, 60), false);
});

test('historical cutoff excludes only pre-cutoff unverified coverage and preserves certificate rules', () => {
  const cutoff = +past + 500;
  const classes = [
    ...['legacy', 'recorded', 'live', 'manual', 'unknown'].map(id => makeClass(id)),
    makeClass('boundary', { startedAt: new Date(cutoff) }),
  ];
  const stored = [
    record('legacy', 'present', 'legacy'),
    record('live', 'present', 'live'),
    record('manual', 'absent', 'manual'),
  ];
  const { rows, summary } = calculation.calculateAttendance(classes, stored, new Set(['recorded']), new Set(), now, cutoff);
  assert.equal(summary.finishedClasses, 6);
  assert.equal(summary.overallCoverageClasses, 5);
  assert.equal(summary.overallCoveragePercentage, 60);
  assert.equal(summary.historicalUnverifiedClasses, 1);
  assert.equal(summary.pendingVerificationClasses, 1);
  assert.equal(summary.unverifiedUncoveredClasses, 2);
  assert.equal(summary.certificateAttendancePercentage, 75);
  assert.equal(calculation.attendanceMeetsCertificateRequirement(summary), false);
  assert.deepEqual(rows.map(row => row.creditSource), ['legacy', 'recorded', 'live', null, null, null]);
  assert.deepEqual(rows.filter(row => row.historicalUnverified).map(row => row.classId), ['unknown']);
  assert.deepEqual(calculation.summarizeAttendance(rows), summary);
});

test('scope retains multiple prior batches and excludes an earlier class outside the enrollment interval', async t => {
  const { Batch } = require('../dist/models/Batch.model');
  const { BatchEnrollment } = require('../dist/models/BatchEnrollment.model');
  const { Attendance } = require('../dist/models/Attendance.model');
  const { LectureProgress } = require('../dist/models/LectureProgress.model');
  const { RecordedLecture } = require('../dist/models/RecordedLecture.model');
  const { LiveClass } = require('../dist/models/LiveClass.model');
  const older = '000000000000000000000013';
  const archiveDate = new Date(+past + 500);
  const join = new Date(+past - 500);
  t.mock.method(Batch, 'find', filter => query(filter.students ? [{ _id: batchId }] : [{ _id: older, archivedAt: archiveDate }]));
  t.mock.method(BatchEnrollment, 'find', () => query([
    { batch: older, joinedAt: join, leftAt: archiveDate },
    { batch: oldBatch, joinedAt: join, leftAt: archiveDate },
    { batch: batchId, joinedAt: join, isActive: true },
  ]));
  t.mock.method(Attendance, 'find', () => query([{ ...record('prior', 'present', 'live'), batch: older }]));
  t.mock.method(LectureProgress, 'find', () => query([{
    lecture: 'prior-lecture', isCompleted: true, attendanceClass: 'prior-recorded',
    verifiedPlaybackProtocol: true, recordingAttendanceEarnedAt: past,
  }]));
  t.mock.method(RecordedLecture, 'find', () => query([]));
  t.mock.method(LiveClass, 'find', () => query([
    makeClass('prior', { batch: older }),
    makeClass('prior-recorded', { batch: oldBatch }),
    makeClass('before-enrollment', { batch: oldBatch, scheduledAt: new Date(+join - 1) }),
    makeClass('current'),
  ]));
  const scope = await calculation.loadStudentAttendance(studentId);
  assert.deepEqual(scope.rows.map(row => row.classId), ['prior', 'prior-recorded', 'current']);
  assert.equal(scope.summary.coveredClasses, 2);
  assert.equal(scope.summary.overallCoveragePercentage, 67);
});

test('student schedule includes running classes across current batches and preserves transfer history', async t => {
  t.mock.method(require('../dist/services/learnerAccess').LearnerAccess, 'findById', () => ({lean: async () => null}));
  const model = name => require(`../dist/models/${name}.model`)[name];
  const secondBatch = '000000000000000000000014';
  const current = [{ _id: batchId }, { _id: secondBatch }];
  const joinedAfterStart = new Date(+past + 1000);
  const meeting = { status: 'live', startedAt: past, zoomRegistrationEnabled: true, meetingLink: 'https://example.zoom.us/j/123' };
  t.mock.method(model('Batch'), 'find', filter => {
    if (filter.students) {
      assert.deepEqual(filter, { students: studentId, isActive: true });
      return query(current);
    }
    return query(filter.archivedAt ? [] : [...current, { _id: oldBatch }]);
  });
  t.mock.method(model('BatchEnrollment'), 'find', () => query([
    { batch: batchId, joinedAt: joinedAfterStart, isActive: true },
    { batch: secondBatch, joinedAt: joinedAfterStart, isActive: true },
    { batch: oldBatch, joinedAt: new Date(+past - 1000), leftAt: joinedAfterStart },
  ]));
  t.mock.method(model('Attendance'), 'find', () => query([record('archived-live', 'present', 'live', { batch: batchId })]));
  for (const name of ['LectureProgress', 'RecordedLecture']) {
    t.mock.method(model(name), 'find', () => query([]));
  }
  t.mock.method(model('LiveClass'), 'find', () => query([
    makeClass('live-first', meeting),
    makeClass('live-second', { ...meeting, batch: secondBatch }),
    makeClass('upcoming', { batch: secondBatch, status: 'scheduled', scheduledAt: future }),
    makeClass('previous-live', { ...meeting, batch: oldBatch }),
    makeClass('archived-live', { ...meeting, archivedAt: joinedAfterStart }),
    makeClass('before-joining'),
    makeClass('previous-history', { batch: oldBatch }),
  ]));

  const response = res();
  await getStudentLiveClasses({ user: { id: studentId } }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.liveClasses[0].meetingLink, "");
  assert.deepEqual(response.body.liveClasses.map(cls => [cls._id, cls.status, cls.canJoin]), [
    ['live-first', 'live', true],
    ['live-second', 'live', true],
    ['upcoming', 'scheduled', true],
    ['archived-live', 'live', false],
    ['previous-history', 'ended', false],
  ]);
  assert.equal(response.body.summary.finishedClasses, 1);
});

test('student summary, schedule, administrator, super administrator and batch share one snapshot contract', async t => {
  t.mock.method(require('../dist/services/learnerAccess').LearnerAccess, 'findById', () => ({lean: async () => null}));
  const models = name => require(`../dist/models/${name}.model`)[name];
  const batch = { _id: batchId, name: 'Current batch', course: { _id: 'course', title: 'Attendance lab' } };
  const student = { _id: studentId, name: 'Fixture learner', username: 'learner' };
  const classes = [makeClass('live'), makeClass('recorded'), makeClass('waiting', { zoomAttendanceSyncStatus: 'pending' })];
  const lecture = { _id: 'recording', title: 'Recording', batch: batchId, liveClass: 'recorded', recordingStatus: 'available' };
  const stored = [record('live', 'present', 'live'), record('recorded', 'absent', 'manual')];
  const progress = [{ lecture: 'recording', isCompleted: true, watchDuration: 20, verifiedWatchSeconds: 20,
    attendanceClass: 'recorded', recordingAttendanceEarnedAt: past, verifiedPlaybackProtocol: true }];
  t.mock.method(scopeService, 'attendanceScope', async () => ({
    classes, batchIds: [batchId], currentIds: new Set([batchId]), datedClassIds: new Set(),
    historicalLectureIds: ['recording'], attendanceRecords: stored, progressRecords: progress,
    historicalRecordings: [lecture],
  }));
  t.mock.method(revisionService, 'getAttendanceRevision', async id => {
    assert.equal(id, studentId);
    return 'fixture-revision';
  });
  t.mock.method(models('Batch'), 'find', () => query([batch]));
  t.mock.method(models('Batch'), 'findById', () => query(batch));
  t.mock.method(models('User'), 'findOne', () => query(student));
  t.mock.method(models('User'), 'findById', async () => student);
  t.mock.method(models('RecordedLecture'), 'find', () => query([lecture]));
  t.mock.method(models('Attendance'), 'find', () => query(stored));
  t.mock.method(models('CertificateRequest'), 'findOne', () => query(null));
  for (const name of ['Assignment', 'AssignmentSubmission', 'Booking', 'Curriculum']) {
    t.mock.method(models(name), 'find', () => query([]));
  }

  const own = { user: { id: studentId, role: 'student' }, params: {} };
  const studentSummary = res();
  await getStudentPortalSummary(own, studentSummary);
  assert.equal(studentSummary.statusCode, 200);
  const schedule = res();
  await getStudentLiveClasses(own, schedule);
  assert.equal(schedule.statusCode, 200);
  assert.equal(schedule.body.liveClasses.find(row => row._id === 'recorded').classAttendance.recorded, true);
  const staffReports = [];
  for (const role of ['admin', 'superadmin']) {
    const staff = { user: { role }, params: { studentId } };
    const reply = res();
    let accepted = false;
    adminOnly(staff, reply, () => { accepted = true; });
    assert.equal(accepted, true);
    await getStudentClassReport(staff, reply);
    assert.equal(reply.statusCode, 200);
    staffReports.push(reply.body.report);
  }
  const batchReport = res();
  await getStudentBatchReport({ params: { id: batchId, studentId } }, batchReport);
  assert.equal(batchReport.statusCode, 200);
  const summary = studentSummary.body.summary;
  for (const report of [schedule.body, ...staffReports, batchReport.body.report]) {
    for (const key of ['liveAttendancePercentage', 'recordedAttendancePercentage', 'overallCoveragePercentage', 'finishedClasses', 'pendingVerificationClasses', 'historicalUnverifiedClasses']) {
      assert.equal(report.summary[key], summary.metrics[key]);
    }
  }
  assert.equal(summary.metrics.overallCoveragePercentage, 67);
  assert.equal(summary.metrics.certificateAttendancePercentage, 100);
  assert.equal(summary.attendanceRevision, 'fixture-revision');
  assert.equal(batchReport.body.report.attendanceRevision, summary.attendanceRevision);
  assert.deepEqual(staffReports[0].classes, staffReports[1].classes);

  const revision = res();
  await readAttendanceRevision(own, revision);
  assert.equal(revision.body.attendanceRevision, summary.attendanceRevision);
  assert.equal(revision.headers['Cache-Control'], 'private, no-store');
});

test('the lightweight revision changes for Zoom, a manual correction, and a recording completion', async t => {
  t.mock.method(require('../dist/services/learnerAccess').LearnerAccess, 'findById', () => ({lean: async () => null}));
  const model = name => require(`../dist/models/${name}.model`)[name];
  let clock = now;
  let zoomAt = past;
  let attendanceAt = past;
  let recordingAt;
  let globalQueries = 0;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(model('LiveClass'), 'findOne', () => { globalQueries++; return query({ _id: 'class', updatedAt: zoomAt }); });
  t.mock.method(model('Batch'), 'findOne', () => query(null));
  t.mock.method(model('RecordedLecture'), 'findOne', () => query(null));
  t.mock.method(model('Attendance'), 'findOne', filter => {
    assert.equal(filter.student, studentId);
    return query({ _id: 'attendance', updatedAt: attendanceAt });
  });
  t.mock.method(model('LectureProgress'), 'findOne', filter => {
    assert.equal(filter.student, studentId);
    return query(recordingAt ? { _id: 'recording', attendanceRevisionAt: recordingAt } : null);
  });
  const initial = await revisionService.getAttendanceRevision(studentId);
  assert.equal(await revisionService.getAttendanceRevision(studentId), initial);
  assert.equal(globalQueries, 1);
  attendanceAt = new Date(now + 1);
  const corrected = await revisionService.getAttendanceRevision(studentId);
  assert.notEqual(corrected, initial);
  recordingAt = new Date(now + 2);
  const completed = await revisionService.getAttendanceRevision(studentId);
  assert.notEqual(completed, corrected);
  clock += 6000;
  zoomAt = new Date(clock);
  const synced = await revisionService.getAttendanceRevision(studentId);
  assert.notEqual(synced, completed);
  const { config } = require('../dist/config/env');
  const previousCutoff = config.attendanceHistoryCutoff;
  t.after(() => { config.attendanceHistoryCutoff = previousCutoff; });
  config.attendanceHistoryCutoff = +past;
  assert.notEqual(await revisionService.getAttendanceRevision(studentId), synced);
});
