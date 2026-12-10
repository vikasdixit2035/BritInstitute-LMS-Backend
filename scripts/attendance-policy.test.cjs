const assert = require('node:assert/strict');
const { test } = require('node:test');
const { calculateAttendance } = require('../dist/services/attendanceCalculation.service');
const { matchZoomParticipants } = require('../dist/services/zoomAttendanceSync.service');
const { recordingCoverage } = require('../dist/services/recordingCoverage.service');

test('new live classes require 30 percent and historical live credit retains its original rule', () => {
  // 1799 and 1800 seconds are just below and exactly 30% of a 100-minute class.
  for (const duration of [1799, 1800]) {
    assert.equal(matchZoomParticipants([{ registrant_id: 'registered', duration }], new Set(['learner']),
      [{ student: 'learner', zoomRegistrantId: 'registered' }], [], new Set()).present.size, 1);
    const result = matchZoomParticipants([{ registrant_id: 'registered', duration }], new Set(['learner']),
      [{ student: 'learner', zoomRegistrantId: 'registered' }], [], new Set(), { durationSeconds: 6000, percent: 30 });
    assert.equal(result.present.size, duration === 1800 ? 1 : 0);
    if (duration === 1799) assert.equal(result.learnerReasons.get('learner'), 'verified_duration_below_threshold');
  }
  for (const seconds of [1799, 1800]) {
    const watched = seconds * 1_000_000;
    const result = recordingCoverage({ coverageMediaVersion: 'video', coverageDurationUs: 6e9,
      watchedRanges: [[0, watched]], coveredContentUs: watched, isCompleted: false }, 'video');
    assert.equal(result.fullVideoCompleted, false);
    assert.equal(result.completionPercentage, seconds === 1800 ? 30 : 29.98);
  }
});

test('signed-in LMS email recovers live credit and overlapping Zoom devices count once', () => {
  const makeRow = (start, end, id = 'zoom-user') => ({
    id, user_email: 'student@example.invalid', name: 'Changed display name', duration: end - start,
    join_time: new Date(start * 1000).toISOString(), leave_time: new Date(end * 1000).toISOString(),
  });
  const policy = { durationSeconds: 6000, percent: 30, signedInEmailOwners: new Map([['student@example.invalid', 'learner']]) };
  const check = rows => matchZoomParticipants(rows, new Set(['learner']), [], [], new Set(), policy).present.size;
  assert.equal(check([makeRow(10, 1010), makeRow(10, 1010), makeRow(1010, 1809)]), 0);
  assert.equal(check([makeRow(10, 1010), makeRow(10, 1010), makeRow(1010, 1810)]), 1);
  assert.equal(check([makeRow(10, 1810, '')]), 0);
});

test('recorded-only credit raises recorded and combined metrics without increasing live attendance', () => {
  const now = Date.now();
  const classes = ['live', 'recorded', 'both'].map(_id => ({
    _id, batch: 'batch', status: 'ended', scheduledAt: new Date(now - 6000), endedAt: new Date(now - 1000),
  }));
  const { rows, summary } = calculateAttendance(classes, [
    { liveClass: 'live', attendanceSource: 'live', status: 'present' },
    { liveClass: 'recorded', attendanceSource: 'manual', status: 'absent' },
    { liveClass: 'both', attendanceSource: 'live', status: 'present' },
  ], new Set(['recorded', 'both']), new Set(), now);
  assert.deepEqual(rows.map(row => row.creditSource), ['live', 'recorded', 'live']);
  assert.equal(summary.liveAttendancePercentage, 67);
  assert.equal(summary.recordedAttendancePercentage, 67);
  assert.equal(summary.overallCoveragePercentage, 100);
});

test('duplicate and cross-source evidence grants one combined class credit', () => {
  const now = Date.now();
  const cls = { _id: 'class', batch: 'batch', status: 'ended', scheduledAt: new Date(now - 6000), endedAt: new Date(now - 1000) };
  const live = { liveClass: 'class', attendanceSource: 'live', status: 'present' };
  const { summary } = calculateAttendance([cls, cls], [live, live, { ...live, attendanceSource: 'recorded' }],
    new Set(['class']), new Set(['class']), now);
  assert.equal(summary.liveAttended, 1);
  assert.equal(summary.recordedAttended, 1);
  assert.equal(summary.recordedOnlyClasses, 0);
  assert.equal(summary.coveredClasses, 1);
  assert.equal(summary.overallCoveragePercentage, 100);
});
