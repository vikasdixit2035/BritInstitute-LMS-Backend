import { Router, Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../middleware/auth.middleware';
import { User } from '../models/User.model';
import { Batch } from '../models/Batch.model';
import { LiveClass } from '../models/LiveClass.model';
import { Attendance } from '../models/Attendance.model';
import { LectureProgress } from '../models/LectureProgress.model';
import { RecordedLecture } from '../models/RecordedLecture.model';
import { loadStudentBatches } from '../services/studentBatches.service';
import { AccessChange, features, LearnerAccess, loadAccess } from '../services/learnerAccess';
import { buildStudentAttendanceReport } from '../services/studentAttendanceReport.service';
import { calculateAttendance, publicAttendanceRow } from '../services/attendanceCalculation.service';
import { earnedRecordingClasses } from '../services/recordedAttendance.service';
import { loadAttendanceRoster } from '../services/attendanceRoster.service';
import { finishedForAttendance } from '../services/attendanceScope.service';
import { refreshAttendanceReview, saveManualAttendance } from '../controllers/manualAttendance.controller';

const router = Router();
const valid = (id: unknown) => typeof id === 'string' && /^[0-9a-f]{24}$/.test(id);
class Conflict extends Error {}

// Mounted after protect and superAdminOnly.
function handle(fn: (req: AuthRequest, res: Response) => Promise<unknown>) {
  return async (req: AuthRequest, res: Response) => {
    res.set('Cache-Control', 'private, no-store');
    if (!Object.values(req.params).every(valid)) {
      res.status(400).json({ message: 'Invalid identifier' });
      return;
    }
    try {
      await fn(req, res);
    } catch (err) {
      const conflict = err instanceof Conflict || (err as { code?: number }).code === 11000;
      res
        .status(conflict ? 409 : 500)
        .json({
          message: conflict ? 'Data changed. Reload before saving.' : 'Unable to complete learner request.',
        });
    }
  };
}

router.get(
  '/batches',
  handle(async (_, res) => {
    const batches = await Batch.find().select('name isActive archivedAt').sort({ startDate: -1 }).lean();
    res.json({ batches });
  }),
);

router.get(
  '/batches/:batch/classes',
  handle(async (req, res) => {
    const classes = await LiveClass.find({ batch: req.params.batch })
      .select('topic scheduledAt status classNumber')
      .sort({ scheduledAt: -1 })
      .lean();
    res.json({ classes });
  }),
);

router.get(
  '/students/:student',
  handle(async (req, res) => {
    const { student } = req.params;
    if (!(await User.exists({ _id: student, role: 'student' }))) return res.sendStatus(404);
    const [membership, access, batches, report, history, changes] = await Promise.all([
      loadStudentBatches([student]),
      loadAccess(student),
      Batch.find().select('_id').lean(),
      buildStudentAttendanceReport(student),
      Attendance.find({ student, isManualOverride: true })
        .select('+manualCorrections')
        .populate('manualCorrections.markedBy', 'name username')
        .lean(),
      AccessChange.find({ student })
        .sort({ revision: -1 })
        .limit(50)
        .populate('actor', 'name username')
        .lean(),
    ]);
    res.json({
      membership: membership.get(student),
      report,
      history,
      changes,
      revision: access.revision,
      needsMigration: access.needsMigration,
      rules: Object.fromEntries(batches.map((b) => [String(b._id), access.get(b._id)])),
    });
  }),
);

router.put(
  '/students/:student/access/:batch',
  handle(async (req, res) => {
    const { student, batch } = req.params;
    const { rights, revision } = req.body ?? {};
    if (
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      !rights ||
      Object.keys(rights).length !== features.length ||
      !features.every((key) => typeof rights[key] === 'boolean')
    )
      return res.status(400).json({ message: 'Invalid permission settings' });
    if (
      !(await User.exists({ _id: student, role: 'student' })) ||
      !(await Batch.exists({ _id: batch, isActive: true, archivedAt: null }))
    )
      return res.status(404).json({ message: 'Learner or active batch unavailable' });
    const access = await loadAccess(student);
    if (access.needsMigration)
      return res.status(409).json({ message: 'Verify the legacy recording migration first.' });
    if (access.revision !== revision) throw new Conflict();
    await mongoose.connection.transaction(async (session) => {
      const result = await LearnerAccess.updateOne(
        { _id: student, revision },
        { $set: { ['rules.' + batch]: rights }, $inc: { revision: 1 } },
        { session, upsert: revision === 0, runValidators: true },
      );
      if (!result.modifiedCount && !result.upsertedCount) throw new Conflict();
      await AccessChange.create(
        [
          {
            student,
            batch,
            actor: req.user!.id,
            before: access.get(batch),
            after: rights,
            revision: revision + 1,
          },
        ],
        { session },
      );
    });
    res.json({ revision: revision + 1 });
  }),
);

router.get(
  '/classes/:id',
  handle(async (req, res) => {
    const cls = await LiveClass.findById(req.params.id);
    if (!cls) return res.sendStatus(404);
    const roster = await loadAttendanceRoster(cls);
    const [students, attendance, recordings] = await Promise.all([
      User.find({ _id: { $in: [...roster.eligible] }, role: 'student' })
        .select('name username')
        .sort({ name: 1 })
        .lean(),
      Attendance.find({ liveClass: cls._id }).lean(),
      RecordedLecture.find({ liveClass: cls._id }).select('liveClass fullVideoCreditRequired').lean(),
    ]);
    const progress = await LectureProgress.find({
      $or: [{ lecture: { $in: recordings.map((r) => r._id) } }, { attendanceClass: cls._id }],
    })
      .select(
        'student lecture isCompleted attendanceClass recordingAttendanceEarnedAt verifiedPlaybackProtocol verifiedWatchSeconds',
      )
      .lean();
    const records = new Map(attendance.map((r) => [String(r.student), r]));
    const views = new Map<string, typeof progress>();
    for (const row of progress) {
      const key = String(row.student);
      if (!views.has(key)) views.set(key, []);
      views.get(key)!.push(row);
    }
    res.json({
      editable: finishedForAttendance(cls),
      students: students.map((user) => {
        const key = String(user._id);
        const record = records.get(key);
        const rows = record ? [record] : [];
        const watched = views.get(key) ?? [];
        const result = calculateAttendance(
          [cls],
          rows,
          earnedRecordingClasses(watched, recordings, rows),
          new Set(roster.dated.has(key) ? [req.params.id] : []),
        );
        return {
          ...user,
          ...publicAttendanceRow(result.rows[0]),
          version: record?.updatedAt ?? null,
          verifiedSeconds: watched.reduce((n, r) => n + (r.verifiedWatchSeconds || 0), 0),
        };
      }),
    });
  }),
);

router.post(
  '/classes/:id/corrections',
  handle(async (req, res) => {
    const { students, status, reason } = req.body ?? {};
    if (
      !Array.isArray(students) ||
      !students.length ||
      students.length > 100 ||
      !students.every((s) => valid(s?.id) && (s.version === null || typeof s.version === 'string')) ||
      new Set(students.map((s) => s.id)).size !== students.length ||
      !['present', 'absent'].includes(status) ||
      typeof reason !== 'string' ||
      !reason.trim() ||
      reason.length > 500
    )
      return res.status(400).json({ message: 'Select 1–100 distinct learners, status and a reason.' });
    const cls = await LiveClass.findById(req.params.id);
    if (!cls || !finishedForAttendance(cls))
      return res.status(400).json({ message: 'Select a finished class.' });
    const roster = await loadAttendanceRoster(cls);
    if (
      students.some((s) => !roster.eligible.has(s.id)) ||
      (await User.countDocuments({ _id: { $in: students.map((s) => s.id) }, role: 'student' })) !==
        students.length
    )
      return res.status(403).json({ message: 'Invalid class roster.' });
    await mongoose.connection.transaction(async (session) => {
      for (const s of students) {
        const saved = await saveManualAttendance(
          cls,
          s.id,
          status,
          reason.trim(),
          req.user!.id,
          undefined,
          false,
          roster.dated.has(s.id),
          session,
          s.version,
        );
        if (!saved) throw new Conflict();
      }
    });
    const reviewPending = await refreshAttendanceReview(
      req.params.id,
      roster.eligible,
      cls.zoomAttendancePreviouslyCompleted ? roster.dated : undefined,
    ).then(
      () => false,
      () => true,
    );
    res.json({ updated: students.length, reviewPending });
  }),
);

export default router;
