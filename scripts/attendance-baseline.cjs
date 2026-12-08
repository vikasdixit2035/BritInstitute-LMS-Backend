const mongoose = require('mongoose');

const duplicateKeys = async (db, source, fields) => {
  const groups = await db.collection(source).aggregate([
    { $group: { _id: Object.fromEntries(fields.map(field => [field, '$' + field])), count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $group: { _id: null, groups: { $sum: 1 }, extraRows: { $sum: { $subtract: ['$count', 1] } } } },
  ]).toArray();
  return { groups: groups[0]?.groups ?? 0, extraRows: groups[0]?.extraRows ?? 0 };
};

const orphaned = async (db, source, field, target, onlyLinked = false) => {
  const rows = await db.collection(source).aggregate([
    ...(onlyLinked ? [{ $match: { [field]: { $exists: true, $ne: null } } }] : []),
    { $lookup: { from: target, localField: field, foreignField: '_id', as: 'reference' } },
    { $match: { reference: { $size: 0 } } },
    { $count: 'total' },
  ]).toArray();
  return rows[0]?.total ?? 0;
};

const collectAttendanceBaseline = async db => {
  const attendance = db.collection('attendances');
  const lectures = db.collection('recordedlectures');
  const progress = db.collection('lectureprogresses');
  const results = await Promise.all([
    attendance.countDocuments(),
    progress.countDocuments(),
    duplicateKeys(db, 'attendances', ['liveClass', 'student']),
    duplicateKeys(db, 'lectureprogresses', ['lecture', 'student']),
    duplicateKeys(db, 'zoomregistrations', ['liveClass', 'student']),
    orphaned(db, 'attendances', 'liveClass', 'liveclasses'),
    orphaned(db, 'attendances', 'student', 'users'),
    orphaned(db, 'attendances', 'batch', 'batches'),
    orphaned(db, 'lectureprogresses', 'lecture', 'recordedlectures'),
    orphaned(db, 'lectureprogresses', 'student', 'users'),
    orphaned(db, 'lectureprogresses', 'batch', 'batches'),
    orphaned(db, 'recordedlectures', 'liveClass', 'liveclasses', true),
    orphaned(db, 'liveclasses', 'batch', 'batches'),
    lectures.countDocuments({ liveClass: null }),
    attendance.countDocuments({ $or: [{ attendanceSource: null }, { attendanceSource: 'legacy' }] }),
    attendance.countDocuments({ attendanceSource: 'recorded' }),
    db.collection('liveclasses').countDocuments({ status: 'ended', zoomMeetingUuid: { $in: [null, ''] } }),
  ]);
  const labels = [
    'attendanceRows', 'progressRows', 'duplicateAttendance', 'duplicateProgress', 'duplicateZoomRegistration', 'attendanceMissingClass',
    'attendanceMissingStudent', 'attendanceMissingBatch', 'progressMissingLecture', 'progressMissingStudent',
    'progressMissingBatch', 'recordingBrokenClassLink', 'classMissingBatch', 'recordingWithoutClassLink',
    'legacyOrUnlabeledAttendance', 'oldRecordedAttendanceRows', 'endedClassesWithoutZoomUuid',
  ];
  return Object.fromEntries(labels.map((label, index) => [label, results[index]]));
};

module.exports = { collectAttendanceBaseline };

if (require.main === module) {
  (async () => {
    const uri = process.env.ATTENDANCE_AUDIT_MONGO_URI;
    if (!uri) {
      throw new Error('Set ATTENDANCE_AUDIT_MONGO_URI to an explicitly authorized read-only database connection.');
    }
    try {
      await mongoose.connect(uri, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 10_000 });
      console.log(JSON.stringify(await collectAttendanceBaseline(mongoose.connection.db), null, 2));
    } catch {
      throw new Error('Attendance baseline failed. Verify the connection and read-only database permissions.');
    } finally {
      await mongoose.disconnect();
    }
  })().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
