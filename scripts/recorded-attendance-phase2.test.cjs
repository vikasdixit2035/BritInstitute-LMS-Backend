const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');

const { LectureProgress } = require('../dist/models/LectureProgress.model');
const { RecordedLecture } = require('../dist/models/RecordedLecture.model');
const { RecordingPlaybackSession } = require('../dist/models/RecordingPlaybackSession.model');
const { Batch } = require('../dist/models/Batch.model');
const { LiveClass } = require('../dist/models/LiveClass.model');
const { Attendance } = require('../dist/models/Attendance.model');
const { getAllLectures, updateProgress, updateLecture } = require('../dist/controllers/recorded.controller');
const { applyPlaybackEvents, parsePlaybackEvents, recordingTotals, recordingMediaVersion,
  startRecordingPlayback, saveRecordingPlayback } = require('../dist/services/recordingProgress.service');
const { earnedRecordingClasses, attendanceCreditSource } = require('../dist/services/recordedAttendance.service');

const event = (sequence, sampledAtMs, position, type = 'tick', rate = 1) => ({
  sequence, sampledAtMs, position, type, rate,
});
const initial = { sequence: 0, sampledAtMs: 0, position: 0, rate: 1, playing: false };
const studentId = '000000000000000000000011';
const lectureId = '000000000000000000000012';
const classId = '000000000000000000000013';
const batchId = '000000000000000000000014';
const recording = overrides => ({
  _id: lectureId, batch: batchId, liveClass: classId, videoUrl: 'https://training.example.test/lesson.mp4',
  videoType: 'other', recordingSource: 'manual', recordingStatus: 'available', ...overrides,
});
const response = () => ({
  statusCode: 200,
  status(code) { this.statusCode = code; return this; },
  set() { return this; },
  json(value) { this.body = value; return this; },
});

const durationService = require('../dist/services/recordingDuration.service');
const { recordingCoverage } = require('../dist/services/recordingCoverage.service');
const seconds = value => Math.round(value * 1_000_000);
const range = (start, end) => [seconds(start), seconds(end)];
const coverageSeed = (end, duration = 100) => ({
  coverageMediaVersion: recordingMediaVersion(recording()), coverageDurationUs: seconds(duration),
  watchedRanges: [range(0, end)], coveredContentUs: seconds(end),
  verifiedWatchSeconds: end, watchDuration: end, isCompleted: false,
});

test('99% and gaps stay incomplete, then the last missing content earns full completion', () => {
  const duration = seconds(100);
  const first = recordingTotals(null, [range(0, 99)], 'clip', duration);
  assert.equal(first.isCompleted, false);
  assert.equal(recordingCoverage(first, 'clip').completionPercentage, 99);
  assert.equal(recordingCoverage(first, 'clip').nextUnwatchedSeconds, 99);
  const repeated = recordingTotals(first, [range(4, 8), range(95, 99)], 'clip', duration);
  assert.equal(repeated.coveredContentUs, seconds(99));
  assert.equal(repeated.isCompleted, false);
  const full = recordingTotals(repeated, [range(99, 100)], 'clip', duration);
  assert.equal(full.fullVideoCompleted, true);
  assert.equal(recordingCoverage(full, 'clip').completionPercentage, 100);

  const middleGap = recordingTotals(null, [range(0, 49), range(50, 100)], 'clip', duration);
  assert.equal(middleGap.coveredContentUs, seconds(99));
  assert.equal(middleGap.isCompleted, false);
  assert.equal(recordingCoverage(middleGap, 'clip').nextUnwatchedSeconds, 49);
});

test('seeks, duplicate requests, pauses and resumes distinguish movement from genuine time', () => {
  const events = [
    event(1, 0, 12, 'play'),
    event(2, 3000, 15),
    event(3, 3500, 515, 'seek'),
    event(4, 4000, 515, 'play'),
    event(5, 5000, 516, 'pause'),
    event(6, 18000, 516, 'play'),
    event(7, 18500, 516.5, 'end'),
  ];
  const first = applyPlaybackEvents(initial, parsePlaybackEvents(events), 18500);
  assert.deepEqual(first.ranges, [range(12, 15), range(515, 516), range(516, 516.5)]);
  assert.equal(first.cursor.playing, false);
  assert.deepEqual(applyPlaybackEvents(first.cursor, events, 20_000).ranges, []);
});

test('clock jumps, forward seeks disguised as progress, rate jumps, and skipped events cannot claim time', () => {
  const { cursor } = applyPlaybackEvents(initial, [event(1, 0, 0, 'play')], 0);
  assert.deepEqual(applyPlaybackEvents(cursor, [event(2, 2000, 300)], 2000).ranges, []);
  assert.deepEqual(applyPlaybackEvents(cursor, [event(2, 2000, 4, 'tick', 2)], 2000).ranges, []);
  assert.deepEqual(applyPlaybackEvents(cursor, [event(2, 25000, 25)], 25000).ranges, []);
  assert.throws(() => applyPlaybackEvents(cursor, [event(2, 5000, 5)], 500), { code: 'EVENT_CLOCK' });
  assert.throws(() => applyPlaybackEvents(cursor, [event(3, 5000, 5)], 5000), { code: 'EVENT_GAP' });
  assert.throws(() => parsePlaybackEvents([event(1, 0, 0), event(1, 1, 1)]), { code: 'INVALID_EVENTS' });
});

test('buffered events from a recoverable network outage are credited in order exactly once', () => {
  const pending = [
    event(1, 0, 42, 'play'), event(2, 4000, 46),
    event(3, 8000, 50), event(4, 9500, 51.5, 'pause'),
  ];
  const lostReply = applyPlaybackEvents(initial, pending, 15000);
  assert.deepEqual(lostReply.ranges, [range(42, 46), range(46, 50), range(50, 51.5)]);
  assert.deepEqual(applyPlaybackEvents(lostReply.cursor, pending, 18000).ranges, []);
  const droppedRequest = applyPlaybackEvents(initial, pending, 18000);
  assert.deepEqual(droppedRequest.ranges, lostReply.ranges);
});

test('supported playback rates credit content once and legacy completion is retained', () => {
  const result = applyPlaybackEvents(initial, [event(1, 0, 0, 'play', 2), event(2, 4000, 8, 'end', 2)], 4000);
  assert.deepEqual(result.ranges, [range(0, 8)]);
  const prior = recordingTotals({ isCompleted: true, watchDuration: 900, verifiedWatchSeconds: 650 },
    result.ranges, 'current-media', seconds(20));
  assert.equal(prior.isCompleted, true);
  assert.equal(prior.fullVideoCompleted, false);
  assert.equal(prior.verifiedWatchSeconds, 650);
  assert.equal(prior.coveredContentUs, seconds(8));
});

const databaseFixture = (t, previous = null, durationUs = seconds(100)) => {
  t.mock.method(durationService, 'getTrustedRecordingDurationUs', async () => durationUs);
  let lease;
  let progress = previous;
  let lecture = recording();
  let progressWrites = 0;
  const query = fn => ({ lean: async () => fn(), session: () => ({ lean: async () => fn() }) });
  t.mock.method(mongoose, 'startSession', async () => ({ withTransaction: async callback => callback(), endSession: async () => {} }));
  t.mock.method(RecordedLecture, 'findById', () => ({
    then(resolve) { resolve(lecture); },
    session: async () => lecture,
  }));
  t.mock.method(RecordingPlaybackSession, 'findOne', filter => query(() =>
    lease?.tokenHash === filter.tokenHash && lease?.lecture === filter.lecture ? lease : null));
  t.mock.method(RecordingPlaybackSession, 'updateOne', async (filter, update) => {
    if (filter.$or && lease && +lease.expiresAt > Date.now() &&
        (lease.playing || (lease.sequence === 0 && +lease.issuedAt > Date.now() - 10_000))) {
      throw Object.assign(new Error('Duplicate student session fixture'), { code: 11000 });
    }
    if (filter.tokenHash && (lease?.tokenHash !== filter.tokenHash || lease.sequence !== filter.sequence)) {
      return { matchedCount: 0 };
    }
    lease = { ...lease, ...update.$set };
    for (const key of Object.keys(update.$unset ?? {})) delete lease[key];
    return { matchedCount: 1 };
  });
  t.mock.method(LectureProgress, 'findOne', () => query(() => progress));
  t.mock.method(LectureProgress, 'findOneAndUpdate', (_filter, update) => ({
    lean: async () => {
      progressWrites++;
      progress = { ...progress, ...update.$set };
      return progress;
    },
  }));
  t.mock.method(Attendance, 'updateOne', async () => assert.fail('Recording must not write live attendance'));
  return {
    lecture: () => lecture, lease: () => lease, writes: () => progressWrites,
    replace: overrides => { lecture = recording(overrides); },
    advance: ms => { lease.issuedAt = new Date(Date.now() - ms); },
  };
};

test('lease prevents simultaneous tracked tabs, and a takeover invalidates the old token', async t => {
  const fixture = databaseFixture(t);
  const first = await startRecordingPlayback(studentId, fixture.lecture(), classId);
  await saveRecordingPlayback(studentId, lectureId, first.playbackToken, [event(1, 0, 0, 'play')]);
  await assert.rejects(startRecordingPlayback(studentId, recording({ _id: 'another' }), classId), { code: 'SESSION_ACTIVE' });
  const next = await startRecordingPlayback(studentId, fixture.lecture(), classId, true);
  await assert.rejects(saveRecordingPlayback(studentId, lectureId, first.playbackToken, [event(2, 1000, 1)]),
    { code: 'SESSION_EXPIRED' });
  assert.equal((await saveRecordingPlayback(studentId, lectureId, next.playbackToken, [event(1, 0, 0, 'play')])).acknowledgedSequence, 1);
});

test('server persists original-class credit at 100% and retries do not duplicate the write', async t => {
  const fixture = databaseFixture(t, coverageSeed(99));
  const session = await startRecordingPlayback(studentId, fixture.lecture(), classId);
  fixture.advance(1200);
  const events = [event(1, 0, 99, 'play'), event(2, 1000, 100, 'end')];
  const first = await saveRecordingPlayback(studentId, lectureId, session.playbackToken, events);
  assert.equal(first.coverage.completionPercentage, 100);
  assert.equal(first.progress.attendanceClass, classId);
  assert.ok(first.progress.recordingAttendanceEarnedAt instanceof Date);
  const replay = await saveRecordingPlayback(studentId, lectureId, session.playbackToken, events);
  assert.equal(replay.progress.recordingAttendanceEarnedAt, first.progress.recordingAttendanceEarnedAt);
  assert.equal(fixture.writes(), 1);
});

test('a new recording earns one attendance credit at 30% without marking the full video complete', async t => {
  const fixture = databaseFixture(t, coverageSeed(29));
  fixture.replace({ attendanceThresholdPercent: 30 });
  const { playbackToken } = await startRecordingPlayback(studentId, fixture.lecture(), classId);
  fixture.advance(1200);
  const before = [event(1, 0, 29, 'play'), event(2, 900, 29.9)];
  const partial = await saveRecordingPlayback(studentId, lectureId, playbackToken, before);
  assert.equal(partial.progress.recordingAttendanceEarnedAt, undefined);
  const boundary = [event(3, 1000, 30)];
  const earned = await saveRecordingPlayback(studentId, lectureId, playbackToken, boundary);
  assert.equal(earned.coverage.completionPercentage, 30);
  assert.equal(earned.progress.isCompleted, false);
  assert.ok(earned.progress.recordingAttendanceEarnedAt);
  assert.deepEqual([...earnedRecordingClasses([earned.progress], [])], [classId]);
  const retry = await saveRecordingPlayback(studentId, lectureId, playbackToken, boundary);
  assert.equal(+retry.progress.recordingAttendanceEarnedAt, +earned.progress.recordingAttendanceEarnedAt);
  assert.equal(fixture.writes(), 2);
});

test('replaced media rejects a stale session and keeps previously earned class credit', async t => {
  const earlierCredit = { lecture: lectureId, isCompleted: true, verifiedWatchSeconds: 600, attendanceClass: classId,
    recordingAttendanceEarnedAt: new Date('2025-01-15'), verifiedPlaybackProtocol: true };
  const fixture = databaseFixture(t, earlierCredit);
  const session = await startRecordingPlayback(studentId, fixture.lecture(), classId);
  fixture.replace({ mediaRevision: 'new-asset' });
  await assert.rejects(saveRecordingPlayback(studentId, lectureId, session.playbackToken, [event(1, 0, 0, 'play')]),
    { code: 'RECORDING_CHANGED' });
  assert.deepEqual([...earnedRecordingClasses([earlierCredit], [fixture.lecture()])], [classId]);
  assert.equal(fixture.writes(), 0);
  assert.equal(recordingMediaVersion(recording({ recordingSource: 'zoom', zoomRecordingFileId: 'file-1' })),
    recordingMediaVersion(recording({ recordingSource: 'zoom', zoomRecordingFileId: 'file-1', videoUrl: 'https://example.test/refreshed.mp4' })));
});

test('historical classes survive archive, temporary unavailability and duplicate recording evidence', () => {
  const earned = { lecture: lectureId, isCompleted: true, verifiedPlaybackProtocol: true,
    attendanceClass: classId, recordingAttendanceEarnedAt: new Date() };
  const old = { lecture: 'legacy-recording', isCompleted: true };
  const standalone = { lecture: 'standalone', isCompleted: true, verifiedPlaybackProtocol: true };
  const records = [recording({ archivedAt: new Date(), recordingStatus: 'pending' }),
    recording({ _id: 'legacy-recording', recordingStatus: 'pending' }), recording({ _id: 'standalone' })];
  assert.deepEqual([...earnedRecordingClasses([earned, old, standalone], records)], [classId]);
  assert.deepEqual([...earnedRecordingClasses([earned], [])], [classId]);
  assert.deepEqual([...earnedRecordingClasses([], [], [
    { liveClass: classId, status: 'present', attendanceSource: 'recorded' },
    { liveClass: 'not-recording-credit', status: 'present', attendanceSource: 'live' },
  ])], [classId]);
  assert.equal(attendanceCreditSource(true, true), 'live');
  assert.equal(attendanceCreditSource(false, true), 'recorded');
  assert.equal(attendanceCreditSource(false, false), null);
});

test('unsupported and transferred-out players receive explicit errors without changing progress', async t => {
  let lecture = recording({ videoUrl: 'https://youtube.com/watch?v=example' });
  let activeMembership = true;
  t.mock.method(RecordedLecture, 'findById', async () => lecture);
  t.mock.method(require('../dist/services/learnerAccess').LearnerAccess, 'findById', () => ({lean: async () => null}));
  t.mock.method(Batch, 'exists', async () => activeMembership);
  t.mock.method(LectureProgress, 'updateOne', async () => assert.fail('Progress write refused'));
  const req = { params: { id: lectureId }, user: { id: studentId, role: 'student' }, body: { playbackPosition: 30 } };
  const unsupported = response();
  await updateProgress(req, unsupported);
  assert.equal(unsupported.body.code, 'UNSUPPORTED_PLAYER');
  lecture = recording();
  activeMembership = false;
  const transferred = response();
  await updateProgress(req, transferred);
  assert.equal(transferred.statusCode, 403);
  assert.equal(transferred.body.code, 'ACCESS_DENIED');
});

test('a linked recording cannot be reassigned to another class or batch', async t => {
  t.mock.method(RecordedLecture, 'findById', async () => recording({ save: async () => assert.fail('Original link is immutable') }));
  const res = response();
  await updateLecture({ params: { id: lectureId }, body: { liveClassId: 'other-class' } }, res);
  assert.equal(res.body.code, 'CLASS_LOCKED');
  const moved = response();
  await updateLecture({ params: { id: lectureId }, body: { batch: 'other-batch' } }, moved);
  assert.equal(moved.body.code, 'BATCH_LOCKED');
});

test('two simultaneous initial session requests leave one valid token', async t => {
  const fixture = databaseFixture(t);
  const results = await Promise.allSettled([
    startRecordingPlayback(studentId, fixture.lecture(), classId),
    startRecordingPlayback(studentId, fixture.lecture(), classId),
  ]);
  const winner = results.find(result => result.status === 'fulfilled');
  const loser = results.find(result => result.status === 'rejected');
  assert.equal(loser.reason.code, 'SESSION_ACTIVE');
  await saveRecordingPlayback(studentId, lectureId, winner.value.playbackToken, [event(1, 0, 0, 'play')]);
  assert.equal(fixture.writes(), 1);
});

test('an older progress request can save a bookmark but cannot manufacture verified time or completion', async t => {
  t.mock.method(RecordedLecture, 'findById', async () => recording());
  t.mock.method(require('../dist/services/learnerAccess').LearnerAccess, 'findById', () => ({lean: async () => null}));
  t.mock.method(Batch, 'exists', async () => true);
  const updates = [];
  t.mock.method(LectureProgress, 'updateOne', async (filter, update) => updates.push({ filter, update }));
  t.mock.method(LectureProgress, 'findOne', () => ({ lean: async () => ({
    verifiedWatchSeconds: 19, watchDuration: 19, lastPosition: 60, isCompleted: false,
  }) }));
  const res = response();
  await updateProgress({
    params: { id: lectureId }, user: { id: studentId, role: 'student' },
    body: { playbackPosition: 60, watchDuration: 9000, isCompleted: true, playbackSessionId: 'client-input', playing: true },
  }, res);
  assert.equal(res.body.tracking, 'session_required');
  assert.equal(res.body.progress.verifiedWatchSeconds, 19);
  assert.equal(res.body.progress.isCompleted, false);
  assert.deepEqual(updates[1].update.$set, { lastPosition: 60 });
  assert.deepEqual(updates[1].filter.verifiedPlaybackProtocol, { $ne: true });
});

test('manual linking requires an ended class in the same batch', async t => {
  const item = recording({ liveClass: undefined, save: async () => {} });
  t.mock.method(RecordedLecture, 'findById', async () => item);
  t.mock.method(LiveClass, 'exists', async filter => {
    assert.deepEqual(filter, { _id: classId, batch: batchId, status: 'ended' });
    return null;
  });
  const res = response();
  await updateLecture({ params: { id: lectureId }, body: { liveClassId: classId } }, res);
  assert.equal(res.body.code, 'INVALID_CLASS_LINK');
  assert.equal(item.liveClass, undefined);
});

test('a new recording session resumes accumulated time after a reload', async t => {
  const fixture = databaseFixture(t, { ...coverageSeed(98), lastPosition: 98 });
  const first = await startRecordingPlayback(studentId, fixture.lecture(), classId);
  fixture.advance(1200);
  const before = await saveRecordingPlayback(studentId, lectureId, first.playbackToken, [
    event(1, 0, 98, 'play'), event(2, 1000, 99, 'pause'),
  ]);
  assert.equal(before.coverage.completionPercentage, 99);
  assert.equal(before.progress.isCompleted, false);
  const afterRefresh = await startRecordingPlayback(studentId, fixture.lecture(), classId);
  assert.equal(afterRefresh.progress.lastPosition, 99);
  fixture.advance(1200);
  const after = await saveRecordingPlayback(studentId, lectureId, afterRefresh.playbackToken, [
    event(1, 0, 99, 'play'), event(2, 1000, 100, 'end'),
  ]);
  assert.equal(after.coverage.completionPercentage, 100);
  assert.equal(after.progress.isCompleted, true);
});

test('Zoom import refuses a report for a different original occurrence', async t => {
  const { syncZoomRecordingForLiveClass } = require('../dist/services/recordedLectureSync.service');
  t.mock.method(RecordedLecture, 'findOne', async () => null);
  t.mock.method(LiveClass, 'exists', async () => null);
  t.mock.method(RecordedLecture, 'findOneAndUpdate', async () => assert.fail('Wrong meeting would overwrite a recording'));
  const cls = { _id: classId, batch: batchId, zoomMeetingUuid: 'original-instance', zoomMeetingId: '123456' };
  assert.equal(await syncZoomRecordingForLiveClass(cls, { uuid: 'other-instance', id: '123456' }), false);
});

test('catalog publishes full-video policy regardless of recording length and identifies unsupported providers', async t => {
  const start = new Date('2025-01-15T13:00:00Z');
  const short = recording({ recordingSource: 'zoom', zoomDownloadUrl: 'https://training.example.test/short.mp4',
    recordingStartedAt: start, recordingCompletedAt: new Date(+start + 599_000) });
  const unsupported = recording({ videoUrl: 'https://youtube.com/watch?v=example' });
  t.mock.method(RecordedLecture, 'find', () => ({
    populate: () => ({ sort: async () => [short, unsupported].map(row => ({ toObject: () => row })) }),
  }));
  const res = response();
  await getAllLectures({}, res);
  assert.equal(res.body.lectures[0].coveragePolicy, 'full_video');
  assert.equal(res.body.lectures[0].attendanceTargetSeconds, undefined);
  assert.equal(res.body.lectures[1].attendanceTrackingSupported, false);
});

test('a fabricated early end and repeated plays of an already-watched section never grant credit', async t => {
  const fixture = databaseFixture(t, coverageSeed(99));
  const session = await startRecordingPlayback(studentId, fixture.lecture(), classId);
  fixture.advance(5000);
  const first = await saveRecordingPlayback(studentId, lectureId, session.playbackToken, [
    event(1, 0, 95, 'play'), event(2, 1000, 96, 'end'),
    event(3, 1000, 99, 'seek'), event(4, 1000, 100, 'end'),
  ]);
  assert.equal(first.coverage.completionPercentage, 99);
  assert.equal(first.progress.isCompleted, false);
  assert.equal(first.progress.recordingAttendanceEarnedAt, undefined);
});

test('unknown duration and preexisting accumulated time cannot create new credit', async t => {
  const fixture = databaseFixture(t, { verifiedWatchSeconds: 900, watchDuration: 900, isCompleted: false }, null);
  const session = await startRecordingPlayback(studentId, fixture.lecture(), classId);
  fixture.advance(2000);
  const result = await saveRecordingPlayback(studentId, lectureId, session.playbackToken, [
    event(1, 0, 0, 'play'), event(2, 1000, 1, 'end'),
  ]);
  assert.equal(result.coverage.durationSeconds, null);
  assert.equal(result.progress.isCompleted, false);
  assert.equal(result.progress.verifiedWatchSeconds, 900);
  assert.equal(result.progress.attendanceClass, undefined);
});

test('a video replacement does not inherit unwatched completion or erase historical credit', () => {
  const older = recordingTotals(null, [range(0, 99)], 'asset-a', seconds(100));
  const replacement = recordingTotals(older, [range(99, 100)], 'asset-b', seconds(100));
  assert.equal(replacement.coveredContentUs, seconds(1));
  assert.equal(replacement.isCompleted, false);
  const historicallyEarned = recordingTotals({ ...older, isCompleted: true }, [], 'asset-b', seconds(100));
  assert.equal(historicallyEarned.isCompleted, true);
  assert.equal(recordingCoverage(historicallyEarned, 'asset-b').historicalCompletion, true);
});

test('linking an old standalone completion cannot silently create new recorded credit', () => {
  const old = { lecture: lectureId, isCompleted: true };
  const linkedAfterPolicy = recording({ fullVideoCreditRequired: true });
  assert.equal(earnedRecordingClasses([old], [linkedAfterPolicy]).size, 0);
  assert.deepEqual([...earnedRecordingClasses([old], [recording()])], [classId]);
});
