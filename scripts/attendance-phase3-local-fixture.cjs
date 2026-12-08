// Disposable QA database only. The fixed URI deliberately ignores MONGO_URI and .env.
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const fixtureUri = 'mongodb://127.0.0.1:27027/brit_attendance_full_video?replicaSet=brit-phase3&directConnection=true';

async function seed() {
  const password = process.env.PHASE3_FIXTURE_PASSWORD;
  if (!process.argv.includes('--local-only') || !password || password.length < 10) {
    throw new Error('Use --local-only and set PHASE3_FIXTURE_PASSWORD to a private local password of at least 10 characters.');
  }
  const { recordingMediaVersion } = require('../dist/services/recordingProgress.service');
  const model = name => require(`../dist/models/${name}.model`)[name];
  const User = model('User');
  const Course = model('Course');
  const Batch = model('Batch');
  const BatchEnrollment = model('BatchEnrollment');
  const LiveClass = model('LiveClass');
  const Attendance = model('Attendance');
  const RecordedLecture = model('RecordedLecture');
  const LectureProgress = model('LectureProgress');

  await mongoose.connect(fixtureUri, { serverSelectionTimeoutMS: 5000 });
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  if (hello.setName !== 'brit-phase3' || mongoose.connection.name !== 'brit_attendance_full_video') {
    throw new Error('This script requires the disposable Phase 3 replica set.');
  }

  const password2 = await bcrypt.hash(password, 10);
  const user = async (username, name, role, enrolledCourse) =>
    await User.findOne({ username }) || User.create({
      username, name, role, password, password2, enrolledCourse, email: `${username}@example.invalid`,
    });
  const superadmin = await user('phase3-superadmin', 'Phase 3 Super Admin', 'superadmin');
  await user('phase3-admin', 'Phase 3 Admin', 'admin');

  const insertIfMissing = (Model, key, data) => Model.findOneAndUpdate(key, {
    $setOnInsert: { ...key, ...data, createdAt: new Date(), updatedAt: new Date() },
  }, { new: true, upsert: true, runValidators: true, timestamps: false });
  const course = await insertIfMissing(Course, { title: 'Phase 3 Attendance Lab' }, {
    description: 'Disposable fixtures for local attendance verification', createdBy: superadmin._id,
  });
  const student = await user('phase3-student', 'Phase 3 Learner', 'student', course._id);
  const zero = await user('phase3-zero', 'Phase 3 Zero Classes', 'student', course._id);
  const day = 86_400_000;
  const date = days => new Date(Date.now() + days * day);
  const batch = (name, isActive, students, startDate) => insertIfMissing(Batch, { name }, {
    course: course._id, startDate, isActive, students, createdBy: superadmin._id,
  });
  const older = await batch('Phase 3 Previous A', false, [], date(-90));
  const prior = await batch('Phase 3 Previous B', false, [], date(-60));
  const current = await batch('Phase 3 Current', true, [student._id], date(-30));
  const empty = await batch('Phase 3 Empty', true, [zero._id], date(-2));
  for (const [b, learner, joinedAt, leftAt] of [
    [older, student, date(-90), date(-61)],
    [prior, student, date(-60), date(-31)],
    [current, student, date(-30), null],
    [empty, zero, date(-2), null],
  ]) {
    await insertIfMissing(BatchEnrollment, { batch: b._id, student: learner._id, isActive: !leftAt }, {
      joinedAt, ...(leftAt ? { leftAt } : {}), source: 'manual', addedBy: superadmin._id,
    });
  }
  const mediaUrl = 'http://127.0.0.1:4174/attendance-full.mp4';
  const ids = {};
  const lesson = async (label, b, when, status = 'ended', sync = 'completed') => {
    const scheduledAt = date(when);
    const cls = await insertIfMissing(LiveClass, { batch: b._id, classNumber: label }, {
      status, scheduledAt, topic: label, duration: 60, meetingLink: 'https://example.invalid/phase3',
      createdBy: superadmin._id, zoomAttendanceSyncStatus: sync,
      ...(status === 'ended' ? { startedAt: scheduledAt, endedAt: new Date(+scheduledAt + 3_600_000) } : {}),
      ...(status === 'cancelled' ? { archivedAt: date(-1) } : {}),
      ...(sync === 'pending' ? { zoomAttendanceNextAttemptAt: date(7) } : {}),
    });
    ids[label] = String(cls._id);
    return cls;
  };

  const mark = (cls, status, source) => insertIfMissing(Attendance, { liveClass: cls._id, student: student._id }, {
    batch: cls.batch, status, attendanceSource: source,
    ...(source === 'manual' ? {
      isManualOverride: true, manuallyMarkedBy: superadmin._id, manualMarkedAt: new Date(),
      manualReason: 'Disposable manual attendance fixture',
    } : {}),
  });
  const video = async (cls, seconds, archived = false) => {
    const recording = await insertIfMissing(RecordedLecture, { liveClass: cls._id }, {
      batch: cls.batch, title: cls.topic, videoType: 'other', videoUrl: mediaUrl, recordingSource: 'manual',
      recordingStatus: archived ? 'pending' : 'available', uploadedBy: superadmin._id,
      ...(archived ? { archivedAt: date(-1) } : {}),
    });
    const isCompleted = seconds === 20;
    const coveredContentUs = Math.round(seconds * 1_000_000);
    await insertIfMissing(LectureProgress, { lecture: recording._id, student: student._id }, {
      batch: cls.batch, isCompleted, watchDuration: seconds, verifiedWatchSeconds: seconds,
      lastPosition: isCompleted ? 0 : seconds, verifiedPlaybackProtocol: true,
      coverageMediaVersion: recordingMediaVersion(recording), coverageDurationUs: 20_000_000,
      watchedRanges: [[0, coveredContentUs]], coveredContentUs,
      ...(isCompleted ? { attendanceClass: cls._id, recordingAttendanceEarnedAt: date(-1) } : {}),
    });
    ids[`${cls.topic} recording`] = String(recording._id);
  };
  const live = await lesson('Prior A live present', older, -75);
  const recorded = await lesson('Prior B archived recorded credit', prior, -45);
  const both = await lesson('Current live and recorded', current, -20);
  const absent = await lesson('Current confirmed absent', current, -18);
  const threshold = await lesson('Current 99% recording', current, -16);
  await lesson('Current Zoom pending', current, -14, 'ended', 'pending');
  await lesson('Current Zoom unresolved', current, -12, 'ended', 'review');
  await lesson('Current upcoming', current, 2, 'scheduled');
  await lesson('Current cancelled', current, -9, 'cancelled');

  await mark(live, 'present', 'live');
  await mark(recorded, 'absent', 'manual');
  await mark(both, 'present', 'live');
  await mark(absent, 'absent', 'manual');
  await mark(threshold, 'absent', 'manual');
  await video(recorded, 20, true);
  await video(both, 20);
  await video(threshold, 19.8);
  console.log(JSON.stringify({ studentId: String(student._id), batchId: String(current._id),
    previousBatches: [String(older._id), String(prior._id)], ids }, null, 2));
}

seed().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
