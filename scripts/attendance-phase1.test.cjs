const assert = require('node:assert/strict');
const { test } = require('node:test');

process.env.ZOOM_STUDENT_REGISTRATION = '';
process.env.ZOOM_ACCOUNT_ID = 'test-account';
process.env.ZOOM_CLIENT_ID = 'test-client';
process.env.ZOOM_CLIENT_SECRET = 'test-secret';

const zoom = require('../dist/services/zoom.service');
const { matchZoomParticipants, syncZoomAttendanceForLiveClass } = require('../dist/services/zoomAttendanceSync.service');
const { enrollmentCovers, getAttendanceRoster } = require('../dist/services/attendanceRoster.service');
const { matchZoomOccurrence, reconcileZoomOccurrence } = require('../dist/services/zoomOccurrence.service');
const { archiveLiveClass } = require('../dist/services/attendanceArchive.service');
const { getStudentZoomLink } = require('../dist/services/zoomRegistration.service');
const { markAttend, updateLiveClass } = require('../dist/controllers/liveClass.controller');
const { updateManualAttendance } = require('../dist/controllers/manualAttendance.controller');
const { getZoomAttendanceReview } = require('../dist/controllers/zoomAttendanceReview.controller');
const { Attendance } = require('../dist/models/Attendance.model');
const { Batch } = require('../dist/models/Batch.model');
const { BatchEnrollment } = require('../dist/models/BatchEnrollment.model');
const { LiveClass } = require('../dist/models/LiveClass.model');
const { RecordedLecture } = require('../dist/models/RecordedLecture.model');
const { User } = require('../dist/models/User.model');
const { ZoomIdentity } = require('../dist/models/ZoomIdentity.model');
const { ZoomRegistration } = require('../dist/models/ZoomRegistration.model');
const { collectAttendanceBaseline } = require('./attendance-baseline.cjs');

const select = value => ({ select: () => ({ lean: async () => value }) });
const lean = value => ({ lean: async () => value });
const date = value => new Date(value);
const studentId = '000000000000000000000001';
const classId = '000000000000000000000002';

const makeClass = overrides => ({
  _id: classId, batch: 'batch-a', status: 'ended', duration: 60,
  scheduledAt: date('2025-01-15T13:00:00Z'), startedAt: date('2025-01-15T13:01:00Z'),
  endedAt: date('2025-01-15T14:00:00Z'), updatedAt: date('2025-01-15T14:01:00Z'),
  zoomMeetingId: '123456789', zoomMeetingUuid: 'scheduled-uuid', ...overrides,
});

const response = () => ({
  statusCode: 200,
  status(code) { this.statusCode = code; return this; },
  set() { return this; },
  json(body) { this.body = body; return this; },
});

test('class-time roster includes transferred learners and excludes later entrants', async t => {
  const first = { student: 'moved', joinedAt: date('2024-12-01'), leftAt: date('2025-01-17') };
  assert.equal(enrollmentCovers(first, date('2025-01-15')), true);
  assert.equal(enrollmentCovers(first, first.leftAt), false);
  t.mock.method(Batch, 'findById', () => select({ students: ['late', 'legacy', 'returned'] }));
  t.mock.method(BatchEnrollment, 'find', () => select([
    first, { student: 'late', joinedAt: date('2025-02-01') },
    { student: 'returned', joinedAt: date('2024-12-01'), leftAt: date('2025-01-10') },
    { student: 'returned', joinedAt: date('2025-01-12'), leftAt: date('2025-01-20') },
    { student: 'returned', joinedAt: date('2025-02-01') },
  ]));
  t.mock.method(Attendance, 'find', () => select([{ student: 'historical-row' }]));
  t.mock.method(ZoomRegistration, 'find', filter => {
    assert.equal(filter.zoomMeetingId, '123456789');
    return select([{ student: 'registered' }]);
  });
  assert.deepEqual([...await getAttendanceRoster(makeClass())].sort(),
    ['historical-row', 'legacy', 'moved', 'registered', 'returned']);
});

test('verified registrants keep their identity through display name changes and rejoins', () => {
  const registrations = [{ zoomRegistrantId: 'reg-1', student: 'a' }];
  const verified = [
    { zoomName: 'Ada Example', normalizedEmail: 'ada@example.test', student: 'a' },
    { zoomName: 'Bea Example', normalizedEmail: 'bea@example.test', student: 'b' },
    { zoomName: 'Verified Guest', student: 'c' },
  ];
  const roster = new Set(['a', 'b', 'c']);
  const emails = new Set(['ada@example.test', 'bea@example.test']);
  const result = matchZoomParticipants([
    ...['Ada Example', 'Guest', 'iPhone', 'ABC', 'Bea Example'].map(name =>
      ({ registrant_id: 'reg-1', name, duration: 40 })),
  ], roster, registrations, verified, emails);
  assert.deepEqual([...result.present], ['a']);
  assert.deepEqual(result.review, []);

  const untrusted = matchZoomParticipants([
    { user_email: 'BEA@example.test', duration: 15 },
    { name: ' Verified  Guest ', duration: 90 },
    { registrant_id: 'reg-1', user_email: 'bea@example.test', duration: 55 },
    { name: 'Unverified guest', duration: 9 },
    { name: 'Ada Example', duration: 0 },
    { registrant_id: 'reg-1', name: 'Ada Example', duration: 40, status: 'in_waiting_room' },
  ], roster, registrations, verified, emails);
  assert.deepEqual([...untrusted.present], ['b']);
  assert.deepEqual(untrusted.review.map(entry => entry.reason), ['unmatched_identity', 'ambiguous_identity', 'unmatched_identity']);

  const duplicateRegistrant = matchZoomParticipants([{ registrant_id: 'reg-1', duration: 10 }],
    roster, [...registrations, { zoomRegistrantId: 'reg-1', student: 'b' }], verified, emails);
  assert.equal(duplicateRegistrant.present.size, 0);
  assert.equal(duplicateRegistrant.review[0].reason, 'ambiguous_identity');

  const ambiguous = matchZoomParticipants([
    { name: 'Verified Guest', duration: 9 },
    { name: 'Verified Guest', duration: 10 },
  ], roster, registrations, verified, emails);
  assert.equal(ambiguous.present.size, 0);
  assert.equal(ambiguous.review[0].reason, 'ambiguous_identity');
});

test('Zoom occurrence matching refuses two candidate UUIDs and accepts duplicated copies of one', () => {
  const cls = makeClass();
  const occurrence = { uuid: 'actual-uuid', start_time: '2025-01-15T13:01:00Z' };
  assert.equal(matchZoomOccurrence(cls, [occurrence, occurrence]), occurrence);
  assert.equal(matchZoomOccurrence(cls, [occurrence, { ...occurrence, uuid: 'second' }]), undefined);
  assert.equal(matchZoomOccurrence(cls, [{ ...occurrence, start_time: '2025-02-01T13:01:00Z' }]), undefined);
});

test('meeting-ended reconciliation works before and after manual ending, then becomes idempotent', async t => {
  let cls = makeClass({ status: 'live', endedAt: undefined });
  t.mock.method(LiveClass, 'find', async () => [cls]);
  let writes = 0;
  t.mock.method(LiveClass, 'findOneAndUpdate', async (filter, update) => {
    writes++;
    assert.equal(filter.zoomMeetingUuid, 'scheduled-uuid');
    assert.equal(filter.status, cls.status);
    cls = { ...cls, ...update.$set };
    return cls;
  });
  const occurrence = { uuid: 'actual-uuid', start_time: '2025-01-15T13:01:00Z' };
  const end = '2025-01-15T14:00:00Z';
  assert.equal((await reconcileZoomOccurrence('123456789', occurrence, end)).status, 'ended');
  assert.equal((await reconcileZoomOccurrence('123456789', occurrence, end)).zoomMeetingUuid, 'actual-uuid');
  assert.equal(await reconcileZoomOccurrence('123456789', { ...occurrence, uuid: 'other' }, end), null);
  assert.equal(writes, 1);
  cls = makeClass();
  assert.equal((await reconcileZoomOccurrence('123456789', occurrence, end)).zoomMeetingUuid, 'actual-uuid');
  assert.equal(writes, 2);
});

test('Zoom report follows every page, encodes occurrence UUIDs, and rejects a failed later page', async t => {
  let secondPageFails = false;
  const requested = [];
  t.mock.method(global, 'fetch', async url => {
    if (String(url).startsWith('https://zoom.us/oauth/token')) {
      return Response.json({ access_token: 'mock-only', expires_in: 3600 });
    }
    requested.push(String(url));
    assert.equal(new URL(url).searchParams.get('include_fields'), 'registrant_id');
    if (String(url).includes('next_page_token=')) {
      return secondPageFails ? Response.json({}, { status: 429 }) :
        Response.json({ participants: [{ name: 'second' }], next_page_token: '' });
    }
    return Response.json({ participants: [{ name: 'first' }], next_page_token: 'another-page' });
  });
  assert.deepEqual((await zoom.getZoomPastParticipants('/abc', true)).map(row => row.name), ['first', 'second']);
  assert.match(requested[0], /%252Fabc/);
  assert.match(requested[1], /next_page_token=another-page/);
  secondPageFails = true;
  await assert.rejects(zoom.getZoomPastParticipants('/abc', true), error => error.status === 429);
});

test('worker records failed reports, does not write an absence, and protects manual presence decisions', async t => {
  const cls = makeClass({ zoomOccurrenceVerifiedAt: new Date(), endedAt: new Date(Date.now() - 3_600_000), zoomAttendanceAttempts: 1 });
  t.mock.method(zoom, 'getZoomPastDetails', async () => ({ seconds: 3600,
    startTime: cls.startedAt.toISOString(), endTime: cls.endedAt.toISOString() }));
  let leaseClaimed = false;
  t.mock.method(LiveClass, 'findOneAndUpdate', async (filter, update) => {
    assert.equal(filter.zoomAttendanceSyncStatus.$ne, 'completed');
    assert.equal(update.$set.zoomAttendanceSyncStatus, 'syncing');
    if (leaseClaimed) return null;
    leaseClaimed = true;
    return cls;
  });
  t.mock.method(LiveClass, 'exists', async filter => Boolean(filter.zoomAttendanceLeaseToken));
  const states = [];
  const finish = t.mock.method(LiveClass, 'updateOne', async (filter, update) => {
    assert.ok(filter.zoomAttendanceLeaseToken);
    states.push(update.$set);
    return { modifiedCount: 1 };
  });
  const writes = [];
  t.mock.method(Attendance, 'updateOne', async (filter, update) => writes.push({ filter, update }));
  t.mock.method(zoom, 'getZoomPastParticipants', async () => { throw new zoom.ZoomApiError('fixtures', 429); });
  assert.deepEqual(await Promise.all([syncZoomAttendanceForLiveClass(classId), syncZoomAttendanceForLiveClass(classId)]), [false, false]);
  assert.equal(writes.length, 0);
  assert.equal(states[0].zoomAttendanceSyncStatus, 'failed');
  assert.equal(states[0].zoomAttendanceFailure, 'zoom_http_429');
  assert.ok(states[0].zoomAttendanceNextAttemptAt > new Date());

  leaseClaimed = false;
  zoom.getZoomPastParticipants.mock.mockImplementation(async uuid => {
    assert.equal(uuid, cls.zoomMeetingUuid);
    return ['Guest', 'iPhone'].map(name => ({ registrant_id: 'known', name, duration: 1080 }));
  });
  t.mock.method(Batch, 'findById', () => select({ students: ['a', 'missing'] }));
  t.mock.method(BatchEnrollment, 'find', () => select([]));
  t.mock.method(Attendance, 'find', filter => select(filter.$or ? [{ student: 'a' }] : []));
  t.mock.method(ZoomRegistration, 'find', filter => {
    assert.equal(filter.liveClass, cls._id);
    assert.equal(filter.zoomMeetingId, cls.zoomMeetingId);
    return { ...select([]), ...lean([{ student: 'a', zoomRegistrantId: 'known' }]) };
  });
  t.mock.method(ZoomIdentity, 'find', () => lean([]));
  t.mock.method(User, 'find', filter => select(filter._id ? [{ _id: 'a' }, { _id: 'missing' }] : []));
  assert.equal(await syncZoomAttendanceForLiveClass(classId), false);
  assert.equal(writes.length, 2);
  assert.equal(writes[0].update.$setOnInsert.status, 'present');
  assert.deepEqual(writes[1].filter.isManualOverride, { $ne: true });
  assert.deepEqual(writes[1].filter.attendanceSource, { $ne: 'manual' });
  assert.equal(writes[1].update[0].$set.status, 'present');
  assert.equal(states[1].zoomAttendanceSyncStatus, 'review');
  assert.equal(states[1].zoomAttendanceUnresolvedCount, 1);
  assert.deepEqual(states[1].zoomAttendanceLearnerReview, [{ student: 'missing', possibleSeconds: 0, reason: 'class_time_enrollment_unverified' }]);

  cls.zoomAttendanceReportAttempts = 8;
  leaseClaimed = false;
  zoom.getZoomPastParticipants.mock.mockImplementation(async () => { throw new zoom.ZoomApiError('fixtures', 429); });
  await syncZoomAttendanceForLiveClass(classId);
  assert.equal(states[2].zoomAttendanceNextAttemptAt, undefined);
  assert.equal(finish.mock.calls[2].arguments[1].$unset.zoomAttendanceNextAttemptAt, 1);
  assert.equal(writes.length, 2);
});

test('archives history and rejects attempts to reopen a completed class', async t => {
  const cls = makeClass();
  t.mock.method(LiveClass, 'findById', async () => cls);
  t.mock.method(LiveClass, 'findOneAndUpdate', async (filter, update) => {
    assert.deepEqual(filter.status, { $ne: 'live' });
    assert.ok(update.$set.archivedAt instanceof Date);
    return cls;
  });
  t.mock.method(RecordedLecture, 'updateOne', async () => assert.fail('Completed recording must be preserved'));
  assert.equal(await archiveLiveClass(classId), true);
  const res = response();
  await updateLiveClass({ params: { id: classId }, body: { duration: 90 } }, res);
  assert.equal(res.statusCode, 409);
});

test('Super Admin can confirm a transferred student absent and the manual decision is logged', async t => {
  const cls = makeClass();
  t.mock.method(LiveClass, 'findById', async () => cls);
  t.mock.method(User, 'findOne', () => ({ select: async () => ({ _id: studentId }) }));
  t.mock.method(Batch, 'findById', () => select({ students: [] }));
  t.mock.method(BatchEnrollment, 'find', () => select([
    { student: studentId, joinedAt: date('2025-01-01'), leftAt: date('2025-01-16') },
  ]));
  t.mock.method(Attendance, 'find', filter => select(filter.$or ? [{ student: studentId }] : []));
  t.mock.method(ZoomRegistration, 'find', () => select([]));
  t.mock.method(Attendance, 'findOne', () => lean(null));
  t.mock.method(Attendance, 'findOneAndUpdate', async (filter, update, options) => {
    assert.equal(filter.student, studentId);
    assert.equal(update.$set.isManualOverride, true);
    assert.equal(update.$set.status, 'absent');
    assert.equal(update.$push.manualCorrections.reason, 'Reviewed attendance evidence');
    assert.equal(options.upsert, true);
    return update.$set;
  });
  t.mock.method(LiveClass, 'updateOne', async (filter, update) => {
    assert.deepEqual(filter.zoomAttendanceSyncStatus, { $in: ['review', 'failed', 'pending'] });
    assert.equal(update.$set.zoomAttendanceUnresolvedCount, 0);
  });

  const request = {
    params: { studentId, liveClassId: classId }, user: { id: 'admin', role: 'superadmin' },
    body: { status: 'absent', reason: 'Reviewed attendance evidence' },
  };
  const res = response();
  await updateManualAttendance(request, res);
  assert.equal(res.statusCode, 200);
  const denied = response();
  await updateManualAttendance({ ...request, user: { role: 'admin' } }, denied);
  assert.equal(denied.statusCode, 403);
});

test('student-specific registration returns the stored personal link', async t => {
  const cls = makeClass({ status: 'scheduled', scheduledAt: new Date(Date.now() + 3600000),
    startedAt: undefined, endedAt: undefined, zoomRegistrationEnabled: false,
    zoomStartUrl: 'https://example.test/start', meetingLink: 'https://example.test/shared' });
  t.mock.method(LiveClass, 'exists', async () => null);
  t.mock.method(LiveClass, 'updateOne', async () => ({ matchedCount: 1 }));
  const prepare = t.mock.method(zoom, 'ensureScheduledZoomRegistration', async () => {});
  const student = { _id: studentId, name: 'Ada Example', email: 'ada@example.test' };
  let stored;
  t.mock.method(User, 'countDocuments', async () => 1);
  t.mock.method(ZoomRegistration, 'findOne', () => ({ select: async () => stored }));
  t.mock.method(ZoomRegistration, 'updateOne', async (filter, update) => {
    if (update.$setOnInsert) assert.ok(update.$set.registrationToken);
    else {
      assert.ok(filter.registrationToken);
      stored = update.$set;
    }
    return { modifiedCount: 1 };
  });
  const register = t.mock.method(zoom, 'registerZoomMeetingStudent', async () => ({
    registrant_id: 'personal-id', join_url: 'https://example.test/personal',
  }));
  assert.equal(await getStudentZoomLink(cls, student), 'https://example.test/personal');
  assert.equal(await getStudentZoomLink(cls, student), 'https://example.test/personal');
  assert.equal(prepare.mock.callCount(), 1);
  assert.equal(cls.zoomRegistrationEnabled, true);
  assert.equal(await getStudentZoomLink({ ...cls, zoomStartUrl: undefined, zoomRegistrationEnabled: false }, student), cls.meetingLink);
  await assert.rejects(getStudentZoomLink({ ...cls, zoomMeetingId: undefined }, student), error => error.status === 409);
  assert.equal(register.mock.callCount(), 1);
});

test('authenticated student join returns the personal Zoom URL without writing attendance', async t => {
  t.mock.method(require('../dist/services/learnerAccess').LearnerAccess, 'findById', () => ({lean: async () => null}));
  const cls = makeClass({ status: 'live', zoomRegistrationEnabled: true, meetingLink: 'https://example.test/shared' });
  const student = { _id: studentId, name: 'Ada Example' };
  const personalUrl = 'https://example.test/personal?tk=fixture';
  t.mock.method(LiveClass, 'findById', async () => cls);
  t.mock.method(Batch, 'exists', async filter => {
    assert.deepEqual(filter, { _id: cls.batch, students: studentId, isActive: true });
    return true;
  });
  t.mock.method(User, 'findOne', () => ({ select: async () => student }));
  t.mock.method(ZoomRegistration, 'findOne', filter => {
    assert.deepEqual(filter, { liveClass: classId, student: studentId, zoomMeetingId: cls.zoomMeetingId });
    return { select: async () => ({ joinUrl: personalUrl }) };
  });
  t.mock.method(Attendance, 'findOne', async () => null);
  const writeAttendance = t.mock.method(Attendance, 'updateOne', async () => assert.fail('Join wrote attendance'));
  const res = response();
  await markAttend({ user: { id: studentId }, params: { id: classId } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { success: true, meetingLink: personalUrl, attendance: null });
  assert.equal(writeAttendance.mock.callCount(), 0);
});

test('review display returns the authorized summary without attendance mutation', async t => {
  t.mock.method(LiveClass, 'findById', () => select({ zoomAttendanceSyncStatus: 'review' }));
  const res = response();
  await getZoomAttendanceReview({ params: { id: classId } }, res);
  assert.equal(res.body.review.zoomAttendanceSyncStatus, 'review');
});

test('baseline collects duplicate, orphan, and legacy counts using read-only operations', async () => {
  const mockDb = {
    collection: name => ({
      countDocuments: async () => 2,
      aggregate: pipeline => ({
        toArray: async () => pipeline[0].$group ?
          [{ groups: 1, extraRows: 2 }] : [{ total: name === 'attendances' ? 3 : 4 }],
      }),
    }),
  };
  const result = await collectAttendanceBaseline(mockDb);
  assert.deepEqual(result.duplicateAttendance, { groups: 1, extraRows: 2 });
  assert.equal(result.attendanceMissingClass, 3);
  assert.equal(result.progressMissingLecture, 4);
  assert.equal(result.legacyOrUnlabeledAttendance, 2);
});

test('runtime startup requires explicit database and strong JWT configuration', t => {
  const { config, validateRuntimeConfig } = require('../dist/config/env');
  const original = { ...config };
  t.after(() => Object.assign(config, original));
  config.nodeEnv = 'test';
  config.mongoUri = '';
  assert.throws(validateRuntimeConfig, /MONGO_URI/);
  config.mongoUri = 'mongodb://fixture.invalid/attendance';
  config.jwtSecret = 'short';
  assert.throws(validateRuntimeConfig, /JWT_SECRET/);
  config.jwtSecret = require('node:crypto').randomBytes(32).toString('hex');
  assert.doesNotThrow(validateRuntimeConfig);
});

test('attendance scheduler skips Zoom sync without API credentials and still expires classes', async t => {
  const cron = require('node-cron');
  const { config } = require('../dist/config/env');
  const { startAttendanceJob } = require('../dist/jobs/attendance.job');
  const liveClasses = require('../dist/controllers/liveClass.controller');
  const zoomAttendance = require('../dist/services/zoomAttendanceSync.service');
  const zoomRecordings = require('../dist/services/recordedLectureSync.service');
  const originalZoom = config.zoom;
  t.after(() => { config.zoom = originalZoom; });
  config.zoom = { ...originalZoom, clientSecret: '', webhookSecretToken: '' };

  const schedule = t.mock.method(cron, 'schedule', () => {});
  t.mock.method(LiveClass, 'find', () => ({ select: async () => [makeClass({})], sort: () => ({ limit: () => ({ exec: async () => [] }) }) }));
  const expire = t.mock.method(liveClasses, 'autoMarkAbsent', async () => {});
  const syncAttendance = t.mock.method(zoomAttendance, 'syncPendingZoomAttendance', async () => ({ checked: 0 }));
  const syncRecordings = t.mock.method(zoomRecordings, 'syncPendingZoomRecordings', async () => ({ checked: 0 }));

  startAttendanceJob();
  const run = schedule.mock.calls[0].arguments[1];
  await run();
  assert.equal(expire.mock.callCount(), 1);
  assert.equal(syncAttendance.mock.callCount(), 0);
  assert.equal(syncRecordings.mock.callCount(), 0);

  config.zoom.clientSecret = originalZoom.clientSecret;
  await run();
  assert.equal(syncAttendance.mock.callCount(), 1);
  assert.equal(syncRecordings.mock.callCount(), 1);
});

test('ordinary meetings keep registration off when class-only registration is enabled', async t => {
  assert.equal(require('../dist/config/env').config.zoom.registrationEnabled, true);
  const approvalTypes = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://zoom.us/oauth/token')) {
      return Response.json({ access_token: 'mock-only', expires_in: 3600 });
    }
    approvalTypes.push(JSON.parse(options.body).settings.approval_type);
    return Response.json({ id: 123, join_url: 'https://example.test/join', settings: { approval_type: approvalTypes.at(-1) } }, { status: 201 });
  });
  const details = { topic: 'Fixture', startTime: date('2025-01-15T13:00:00Z'), duration: 60 };
  await zoom.createZoomMeeting(details);
  await zoom.createZoomMeeting({ ...details, requireRegistration: true });
  assert.deepEqual(approvalTypes, [2, 0]);
});

test('stale live recovery uses the verified past instance, including when the UUID is missing', async t => {
  const { recoverZoomOccurrence } = require('../dist/services/zoomOccurrence.service');
  t.mock.method(zoom, 'getZoomPastDetails', async () => ({ seconds: 1200 }));
  const cls = makeClass({ status: 'live', zoomMeetingUuid: undefined, endedAt: undefined });
  t.mock.method(zoom, 'listZoomPastOccurrences', async meetingId => {
    assert.equal(meetingId, cls.zoomMeetingId);
    return [
      { uuid: 'occasion-uuid', start_time: '2025-01-15T13:01:02Z' },
      { uuid: 'later-class', start_time: '2025-02-15T13:01:00Z' },
    ];
  });
  t.mock.method(LiveClass, 'find', async () => [cls]);
  t.mock.method(LiveClass, 'exists', async () => null);
  t.mock.method(LiveClass, 'findOneAndUpdate', async (filter, update) => {
    assert.equal(filter.zoomMeetingUuid, null);
    assert.equal(filter.zoomAttendanceLeaseToken, 'fixture-lease');
    assert.ok(update.$set.zoomOccurrenceVerifiedAt instanceof Date);
    return { ...cls, ...update.$set };
  });
  const verified = await recoverZoomOccurrence(cls, 'fixture-lease');
  assert.equal(verified.status, 'ended');
  assert.equal(verified.zoomMeetingUuid, 'occasion-uuid');
});

test('Zoom registration contender uses the winning personal link without a second external registration', async t => {
  const cls = makeClass({ zoomRegistrationEnabled: true });
  let lookups = 0;
  t.mock.method(ZoomRegistration, 'findOne', () => ({
    select: async () => (++lookups === 1 ? null : { joinUrl: 'https://example.test/winner' }),
  }));
  t.mock.method(User, 'countDocuments', async () => 1);
  t.mock.method(ZoomRegistration, 'updateOne', async () => {
    throw Object.assign(new Error('Duplicate key fixture'), { code: 11000 });
  });
  t.mock.method(zoom, 'registerZoomMeetingStudent', async () => assert.fail('Only the lease owner may register'));
  assert.equal(await getStudentZoomLink(cls, {
    _id: studentId, name: 'Ada Example', email: 'ada@example.test',
  }), 'https://example.test/winner');
});

test('production starts without Zoom settings and still requires an HTTPS browser origin', t => {
  const { config, validateRuntimeConfig } = require('../dist/config/env');
  const previous = { ...config };
  const previousOrigin = process.env.FRONTEND_URL;
  t.after(() => {
    Object.assign(config, previous);
    if (previousOrigin === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = previousOrigin;
  });
  Object.assign(config, {
    nodeEnv: 'production', mongoUri: 'mongodb://127.0.0.1:1/fixture',
    jwtSecret: 'local-test-secret-length-requirement-only',
    zoom: { accountId: '', clientId: '', clientSecret: '', webhookSecretToken: '' },
  });
  for (const origin of ['http://localhost:5173', 'https://127.0.0.1', 'https://lms.example.test/path']) {
    config.frontendUrl = process.env.FRONTEND_URL = origin;
    assert.throws(validateRuntimeConfig, /FRONTEND_URL/);
  }
  config.frontendUrl = process.env.FRONTEND_URL = 'https://lms.example.test';
  assert.doesNotThrow(validateRuntimeConfig);
});

test('Zoom meeting duration requires a matching ended occurrence and uses elapsed seconds', async t => {
  const details = { id: 123, uuid: 'instance', start_time: '2026-01-01T00:00:00Z', end_time: '2026-01-01T01:44:15Z' };
  t.mock.method(global, 'fetch', async url => String(url).startsWith('https://zoom.us/oauth/token')
    ? Response.json({ access_token: 'mock-only', expires_in: 3600 })
    : Response.json(details));
  assert.equal((await zoom.getZoomPastDetails('123', 'instance')).seconds, 6255);
  await assert.rejects(zoom.getZoomPastDetails('123', 'another'));
  await assert.rejects(zoom.getZoomPastDetails('456', 'instance'));
  details.end_time = '';
  await assert.rejects(zoom.getZoomPastDetails('123', 'instance'));
});

test('host and authenticated non-roster trainer do not count as learner time, guests still do', () => {
  const policy = { durationSeconds: 600, percent: 30, hostId: 'host',
    signedInEmailOwners: new Map([['trainer@example.test', 'staff']]) };
  const host = { id: 'host', duration: 600 };
  const trainer = { id: 'signed-in', user_email: 'trainer@example.test', duration: 600 };
  const run = rows => matchZoomParticipants(rows, new Set(['a']), [], [], new Set(), policy);
  const staffOnly = run([host, trainer]);
  assert.equal(staffOnly.unmatchedSeconds, 0);
  assert.equal(staffOnly.incompleteDurations, true);
  const anonymous = run([host, trainer, { user_id: 'host', name: 'Trainer', duration: 180 }]);
  assert.equal(anonymous.unmatchedSeconds, 180);
  assert.equal(anonymous.present.size, 0);
});

test('recovery ignores host-only starts but rejects two attended occurrences and contradictory links', async t => {
  const { recoverZoomOccurrence } = require('../dist/services/zoomOccurrence.service');
  const cls = makeClass();
  const start_time = cls.startedAt.toISOString();
  const list = t.mock.method(zoom, 'listZoomPastOccurrences', async () =>
    [{ uuid: cls.zoomMeetingUuid, start_time }, { uuid: 'actual', start_time }]);
  t.mock.method(zoom, 'getZoomPastDetails', async () => ({ seconds: 600, hostId: 'host' }));
  const guest = { duration: 300, user_id: 'session' };
  const report = t.mock.method(zoom, 'getZoomPastParticipants', async uuid =>
    uuid === 'actual' ? [guest] : [{ id: 'host', duration: 60 }]);
  t.mock.method(LiveClass, 'find', async () => [cls]);
  t.mock.method(LiveClass, 'exists', async () => null);
  t.mock.method(LiveClass, 'findOneAndUpdate', async (_, update) => ({ ...cls, ...update.$set }));
  assert.equal(await recoverZoomOccurrence({ ...cls, meetingLink: 'https://zoom.us/j/999' }, 'lease'), null);
  assert.equal(list.mock.callCount(), 0);
  assert.equal((await recoverZoomOccurrence(cls, 'lease')).zoomMeetingUuid, 'actual');
  report.mock.mockImplementation(async () => [guest]);
  assert.equal(await recoverZoomOccurrence(cls, 'lease'), null);
});

test('existing meeting registration is enabled only after checking the waiting meeting and confirming approval', async t => {
  const scheduled = new Date(Date.now() + 3600000);
  const meeting = { id: 123, uuid: 'uuid', type: 2, status: 'waiting', start_time: scheduled.toISOString(),
    settings: { approval_type: 2 } };
  let patches = 0;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://zoom.us/oauth/token')) return Response.json({ access_token: 'mock', expires_in: 3600 });
    if (options.method === 'PATCH') {
      patches++;
      meeting.settings = JSON.parse(options.body).settings;
      return new Response(null, { status: 204 });
    }
    return Response.json(meeting);
  });
  await assert.rejects(zoom.ensureScheduledZoomRegistration('123', 'other', scheduled));
  meeting.status = 'started';
  await assert.rejects(zoom.ensureScheduledZoomRegistration('123', 'uuid', scheduled));
  assert.equal(patches, 0);
  meeting.status = 'waiting';
  await zoom.ensureScheduledZoomRegistration('123', 'uuid', scheduled);
  await zoom.ensureScheduledZoomRegistration('123', 'uuid', scheduled);
  assert.equal(patches, 1);
  assert.equal(meeting.settings.approval_type, 0);
});
