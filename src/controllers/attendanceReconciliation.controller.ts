import { Response } from 'express';
import { isValidObjectId } from 'mongoose';
import { AuthRequest } from '../middleware/auth.middleware';
import { Attendance } from '../models/Attendance.model';
import { Batch } from '../models/Batch.model';
import { ILiveClass, LiveClass } from '../models/LiveClass.model';
import { User } from '../models/User.model';
import { loadAttendanceRoster } from '../services/attendanceRoster.service';
import { attendanceReconciliationWindowMs, finishedForAttendance } from '../services/attendanceScope.service';
import { confirmedLiveAttendance } from '../services/zoomAttendanceSync.service';
import { refreshAttendanceReview, saveManualAttendance } from './manualAttendance.controller';

const reviewFields = 'batch classNumber topic scheduledAt endedAt duration status startedAt zoomMeetingId ' +
  'zoomAttendanceFailure zoomAttendanceFinalizedAt zoomAttendancePreviouslyCompleted zoomAttendanceSyncStatus zoomAttendanceUnresolvedCount ' +
  'zoomAttendanceNextAttemptAt +zoomAttendanceLearnerReview +zoomAttendanceReview';

const reconciliationDue = (now = Date.now()) => ({
  status: 'ended',
  zoomAttendanceSyncStatus: { $ne: 'completed' },
  $or: [
    { zoomAttendanceFinalizedAt: { $type: 'date' } },
    { $expr: { $lte: [
      { $ifNull: ['$endedAt', { $add: [{ $ifNull: ['$startedAt', '$scheduledAt'] }, { $multiply: ['$duration', 60_000] }] }] },
      new Date(now - attendanceReconciliationWindowMs),
    ] } },
  ],
});

const reasonForClass = (cls: ILiveClass) => cls.zoomAttendanceFailure ??
  (!cls.zoomMeetingId ? 'missing_meeting_id' : 'historical_report_not_reconciled');

export const getAttendanceReconciliationQueue = async (req: AuthRequest, res: Response) => {
  try {
    const { batch } = req.query;
    if (batch && (!isValidObjectId(batch) || typeof batch !== 'string')) {
      res.status(400).json({ success: false, message: 'Invalid batch ID' });
      return;
    }
    const page = Math.max(1, Math.min(10_000, Math.floor(Number(req.query.page) || 1)));
    const filter = { ...reconciliationDue(), ...(batch ? { batch } : {}) };
    const [classes, total, batches] = await Promise.all([
      LiveClass.find(filter).sort({ scheduledAt: -1, _id: 1 }).skip((page - 1) * 25).limit(25).select(reviewFields),
      LiveClass.countDocuments(filter),
      Batch.find().sort({ name: 1 }).select('name').lean(),
    ]);
    res.set('Cache-Control', 'private, no-store').json({ total, batches, classes: classes.map(cls => ({
      id: String(cls._id), batch: String(cls.batch), classNumber: cls.classNumber, topic: cls.topic,
      scheduledAt: cls.scheduledAt, reason: reasonForClass(cls), finalizedAt: cls.zoomAttendanceFinalizedAt,
    })) });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to load attendance reconciliation queue' });
  }
};

export const getAttendanceReconciliationCases = async (req: AuthRequest, res: Response) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      res.status(400).json({ success: false, message: 'Invalid class ID' });
      return;
    }
    const cls = await LiveClass.findOne({ _id: req.params.id, $or: [
      reconciliationDue(), { status: 'ended', zoomAttendanceFinalizedAt: { $type: 'date' } },
    ] }).select(reviewFields);
    if (!cls || !finishedForAttendance(cls)) {
      res.status(404).json({ success: false, message: 'This class is no longer in the reconciliation queue' });
      return;
    }
    const roster = await loadAttendanceRoster(cls);
    const [students, attendance] = await Promise.all([
      User.find({ _id: { $in: [...roster.eligible] }, role: 'student' }).select('name email').sort({ name: 1, _id: 1 }).lean(),
      Attendance.find({ liveClass: cls._id }).select('+manualCorrections').lean(),
    ]);
    const byStudent = new Map(attendance.map(row => [String(row.student), row]));
    const reasons = new Map(cls.zoomAttendanceLearnerReview?.map(row => [String(row.student), row]));
    const names = new Map(students.map(row => [String(row._id), row.name]));
    const auditTrail = attendance.flatMap(row => (row.manualCorrections ?? []).map(decision => ({
      learner: names.get(String(row.student)) ?? String(row.student), studentId: String(row.student),
      status: decision.status, markedAt: decision.markedAt, markedBy: String(decision.markedBy),
      reason: decision.reason, evidence: decision.evidence,
    }))).sort((a, b) => +b.markedAt - +a.markedAt);
    res.set('Cache-Control', 'private, no-store').json({
      auditTrail,
      cases: cls.zoomAttendanceSyncStatus === 'completed' ? [] : students.filter(student => {
        const row = byStudent.get(String(student._id));
        return !row || !confirmedLiveAttendance(row, Boolean(cls.zoomAttendancePreviouslyCompleted) && roster.dated.has(String(student._id)));
      }).map(student => {
        const id = String(student._id);
        const stored = byStudent.get(id);
        return { id, name: student.name, email: student.email, reason: reasons.get(id)?.reason ?? reasonForClass(cls),
          possibleSeconds: reasons.get(id)?.possibleSeconds,
          storedStatus: stored?.status, storedSource: stored?.attendanceSource };
      }),
      participants: cls.zoomAttendanceReview ?? [],
      scheduledAt: cls.scheduledAt,
    });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to load attendance cases' });
  }
};

type Decision = { studentId: string; status: 'present' | 'absent'; reason: string; evidence: string };
const validDecision = (value: unknown): value is Decision => {
  if (typeof value !== 'object' || !value) return false;
  const row = value as Partial<Decision>;
  return typeof row.studentId === 'string' && isValidObjectId(row.studentId) &&
    (row.status === 'present' || row.status === 'absent') &&
    typeof row.reason === 'string' && row.reason.trim().length > 0 && row.reason.length <= 500 &&
    typeof row.evidence === 'string' && row.evidence.trim().length > 0 && row.evidence.length <= 500;
};

export const reconcileAttendanceCases = async (req: AuthRequest, res: Response) => {
  try {
    const { decisions } = req.body ?? {};
    if (!isValidObjectId(req.params.id) || !Array.isArray(decisions) || decisions.length < 1 ||
        decisions.length > 100 || !decisions.every(validDecision) ||
        new Set(decisions.map(row => row.studentId)).size !== decisions.length) {
      res.status(400).json({ success: false, message: 'Provide up to 100 unique learner decisions with a reason and evidence reference for each.' });
      return;
    }
    const cls = await LiveClass.findOne({ _id: req.params.id, ...reconciliationDue() });
    if (!cls || !finishedForAttendance(cls)) {
      res.status(409).json({ success: false, message: 'This class is no longer in the reconciliation queue.' });
      return;
    }
    const roster = await loadAttendanceRoster(cls);
    const students = await User.find({ _id: { $in: [...roster.eligible] }, role: 'student' }).select('_id').lean();
    const eligible = new Set(students.map(student => String(student._id)));
    if (decisions.some(row => !eligible.has(row.studentId))) {
      res.status(400).json({ success: false, message: 'Every decision must be for an eligible student in this class.' });
      return;
    }
    const outcomes = [];
    for (const row of decisions) {
      try {
        const saved = await saveManualAttendance(cls, row.studentId, row.status, row.reason.trim(),
          req.user!.id, row.evidence.trim(), true, Boolean(cls.zoomAttendancePreviouslyCompleted) && roster.dated.has(row.studentId));
        outcomes.push({ studentId: row.studentId, saved: Boolean(saved), reason: saved ? undefined : 'attendance_already_resolved' });
      } catch (error) {
        outcomes.push({ studentId: row.studentId, saved: false,
          reason: (error as { code?: number }).code === 11000 ? 'attendance_changed' : 'write_failed' });
      }
    }
    await refreshAttendanceReview(String(cls._id), eligible, cls.zoomAttendancePreviouslyCompleted ? roster.dated : undefined);
    res.json({ outcomes });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to reconcile attendance cases' });
  }
};
