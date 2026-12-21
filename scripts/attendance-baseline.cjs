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

// Compare raw documents, including audit entries excluded by the Mongoose model.
const compareAttendanceBackup = async (db, backup) => {
  const { isDeepStrictEqual } = require('node:util');
  const current = new Map((await db.collection('attendances').find({}).toArray()).map(row => [String(row._id), row]));
  // Legacy statuses include trailing whitespace. Keep raw values for the exact change check.
  const present = row => row?.status?.trim() === 'present';
  const result = { compared: 0, manual: 0, changedManual: 0, missing: 0, changed: 0, present: 0, lostPresent: 0, added: 0 };
  const seen = new Set();
  for (const row of backup) {
    const id = String(row._id);
    if (!row._id || !row.liveClass || !row.student || seen.has(id)) throw new Error('Invalid attendance backup');
    seen.add(id);
    const manual = row.isManualOverride || row.attendanceSource === 'manual' || row.manuallyMarkedBy || row.manualCorrections?.length;
    const stored = current.get(id);
    result.compared++;
    if (manual) result.manual++;
    if (!stored) result.missing++;
    // Plain JSON exports serialize ObjectIds and dates to strings. Extended JSON preserves BSON types.
    const comparable = stored && typeof row._id === 'string' ? JSON.parse(JSON.stringify(stored)) : stored;
    if (!isDeepStrictEqual(row, comparable)) {
      result.changed++;
      if (manual) result.changedManual++;
    }
    if (present(row)) result.present++;
    if (present(row) && (!present(stored) ||
        String(row.liveClass) !== String(stored.liveClass) || String(row.student) !== String(stored.student))) result.lostPresent++;
  }
  if (!seen.size) throw new Error('Empty attendance backup');
  result.added = current.size - seen.size + result.missing;
  return result;
};

module.exports = { collectAttendanceBaseline, compareAttendanceBackup };

if (require.main === module) {
  (async () => {
    const uri = process.env.ATTENDANCE_AUDIT_MONGO_URI;
    if (!uri) {
      throw new Error('Set ATTENDANCE_AUDIT_MONGO_URI to an explicitly authorized read-only database connection.');
    }
    try {
      await mongoose.connect(uri, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 10_000 });
      const db = mongoose.connection.db;
      console.log(JSON.stringify(await collectAttendanceBaseline(db), null, 2));
      if (process.env.ATTENDANCE_BACKUP_JSON) {
        const data = require('node:fs').readFileSync(process.env.ATTENDANCE_BACKUP_JSON, 'utf8').trim();
        const { EJSON } = mongoose.mongo.BSON;
        const backup = data.startsWith('[') ? EJSON.parse(data) : data.split(/\r?\n/).map(line => EJSON.parse(line));
        const comparison = await compareAttendanceBackup(db, backup);
        console.log(JSON.stringify(comparison));
        if (comparison.changed || comparison.added) process.exitCode = 1;
      }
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
