const mongoose = require('mongoose');
const { collectAttendanceBaseline } = require('./attendance-baseline.cjs');
const { loadStudentAttendance } = require('../dist/services/attendanceCalculation.service');

async function auditAttendance(db) {
  const [baseline, learners, batches, classes, classStates] = await Promise.all([
    collectAttendanceBaseline(db),
    db.collection('users').countDocuments({ role: 'student' }),
    db.collection('batches').countDocuments(),
    db.collection('liveclasses').countDocuments(),
    db.collection('liveclasses').aggregate([
      { $match: { status: 'ended' } },
      { $group: { _id: {
        month: { $dateToString: { format: '%Y-%m', date: '$scheduledAt', timezone: 'Europe/London', onNull: 'unknown' } },
        status: '$zoomAttendanceSyncStatus', reason: '$zoomAttendanceFailure',
      }, classes: { $sum: 1 } } },
      { $sort: { '_id.month': 1, '_id.status': 1, '_id.reason': 1 } },
    ]).toArray(),
  ]);
  const results = { present: 0, absent: 0, pending: 0, unresolved: 0 };
  const reasonCounts = {};
  let recordedCoverageWithUnverifiedLive = 0;
  const cursor = db.collection('users').find({ role: 'student' }, { projection: { _id: 1 } });
  for await (const learner of cursor) {
    const { rows } = await loadStudentAttendance(String(learner._id));
    for (const row of rows) {
      if (!row.completed) continue;
      results[row.liveStatus]++;
      if (row.liveStatus === 'pending' || row.liveStatus === 'unresolved') {
        if (row.recorded) recordedCoverageWithUnverifiedLive++;
        const reason = row.cls.zoomAttendanceFailure ?? (!row.cls.zoomMeetingId ?
          'missing_meeting_id' : row.historicalUnverified ? 'historical_evidence_unavailable' : 'learner_evidence_unverified');
        reasonCounts[reason] = (reasonCounts[reason] ?? 0) + 1;
      }
    }
  }
  return { learners, batches, classes, baseline, results, recordedCoverageWithUnverifiedLive,
    remainingReasons: reasonCounts, historicalClassStates: classStates };
}

module.exports = { auditAttendance };

if (require.main === module) {
  (async () => {
    const uri = process.env.ATTENDANCE_AUDIT_MONGO_URI;
    if (!uri) throw new Error('Set ATTENDANCE_AUDIT_MONGO_URI to an authorized read-only database connection.');
    try {
      await mongoose.connect(uri, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 10_000 });
      console.log(JSON.stringify(await auditAttendance(mongoose.connection.db), null, 2));
    } catch {
      throw new Error('Read-only attendance audit failed. Verify the connection and read permissions.');
    } finally {
      await mongoose.disconnect();
    }
  })().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
