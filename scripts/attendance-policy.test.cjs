const assert = require('node:assert/strict');
const { test } = require('node:test');
const { calculateAttendance } = require('../dist/services/attendanceCalculation.service');
const { matchZoomParticipants } = require('../dist/services/zoomAttendanceSync.service');
const { recordingCoverage } = require('../dist/services/recordingCoverage.service');

test('documents current live and recorded behavior at the 30 percent boundary without changing credit policy', () => {
  // 1799 and 1800 seconds are just below and exactly 30% of a 100-minute class.
  for (const duration of [1799, 1800]) {
    assert.equal(matchZoomParticipants([{ registrant_id: 'registered', duration }], new Set(['learner']),
      [{ student: 'learner', zoomRegistrantId: 'registered' }], [], new Set()).present.size, 1);
  }
  for (const seconds of [1799, 1800]) {
    const watched = seconds * 1_000_000;
    const result = recordingCoverage({ coverageMediaVersion: 'video', coverageDurationUs: 6e9,
      watchedRanges: [[0, watched]], coveredContentUs: watched, isCompleted: false }, 'video');
    assert.equal(result.fullVideoCompleted, false);
    assert.equal(result.completionPercentage, seconds === 1800 ? 30 : 29.98);
  }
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
