import { earnedRecordingClasses } from './recordedAttendance.service';
import { Batch } from '../models/Batch.model';
import { BatchEnrollment } from '../models/BatchEnrollment.model';
import { Attendance } from '../models/Attendance.model';
import { LectureProgress } from '../models/LectureProgress.model';
import { RecordedLecture } from '../models/RecordedLecture.model';
import { LiveClass } from '../models/LiveClass.model';
import { enrollmentCovers } from './attendanceRoster.service';

export const attendanceScope = async (student: string) => {
  const [current, enrollments, attendance, progress] = await Promise.all([
    Batch.find({ students: student, isActive: true }).select('_id').lean(),
    BatchEnrollment.find({ student }).lean(),
    Attendance.find({ student }).lean(),
    LectureProgress.find({ student }).lean(),
  ]);
  const historicalLectureIds = progress.map(row => row.lecture);
  const recordings = await RecordedLecture.find({ _id: { $in: historicalLectureIds } }).lean();
  const evidence = new Set([
    ...attendance.map(row => String(row.liveClass)),
    ...earnedRecordingClasses(progress, recordings),
  ]);
  const currentIds = new Set(current.map(batch => String(batch._id)));
  const activeDatedBatchIds = new Set(enrollments
    .filter(row => row.isActive && row.joinedAt)
    .map(row => String(row.batch)));
  const batchIds = [...new Set([
    ...currentIds,
    ...enrollments.map(row => String(row.batch)),
    ...attendance.map(row => String(row.batch)),
    ...recordings.map(row => String(row.batch)),
  ])];
  const [archivedBatches, candidates] = await Promise.all([
    Batch.find({ _id: { $in: batchIds }, archivedAt: { $exists: true } }).select('archivedAt').lean(),
    LiveClass.find({ $or: [{ batch: { $in: batchIds } }, { _id: { $in: [...evidence] } }] }).sort({ scheduledAt: -1 }),
  ]);
  const archivedAtByBatch = new Map(archivedBatches.map(batch => [String(batch._id), batch.archivedAt]));
  const datedClassIds = new Set<string>();
  const classes = candidates.filter(cls => {
    const id = String(cls._id);
    const batchId = String(cls.batch);
    const occurrence = cls.startedAt ?? cls.scheduledAt;
    const archivedAt = archivedAtByBatch.get(batchId);
    const hasDatedEnrollment = (!archivedAt || +occurrence < +archivedAt) && enrollments.some(row =>
      String(row.batch) === batchId && enrollmentCovers(row, occurrence));
    if (hasDatedEnrollment) datedClassIds.add(id);
    if (evidence.has(id)) return true;
    if (cls.archivedAt && !isCancelledClass(cls) && cls.status !== 'ended') return false;
    // Current batch students must see active and upcoming classes.
    if (
      currentIds.has(batchId) &&
      !archivedAt &&
      !cls.archivedAt &&
      (cls.status === 'live' || cls.status === 'scheduled')
    ) {
      return true;
    }

    // Preserve historical enrollment boundaries.
    return hasDatedEnrollment || (currentIds.has(batchId) && !activeDatedBatchIds.has(batchId));
  });
  return {
    classes, batchIds, historicalLectureIds, currentIds, datedClassIds,
    attendanceRecords: attendance, progressRecords: progress, historicalRecordings: recordings,
  };
};

export const isCancelledClass = (cls: { status?: string; archivedAt?: Date }) =>
  cls.status === 'cancelled' || (cls.status === 'scheduled' && Boolean(cls.archivedAt));

export const finishedForAttendance = (cls: { status?: string; scheduledAt: Date; endedAt?: Date }, now = Date.now()) =>
  cls.status === 'ended' && +cls.scheduledAt <= now && (!cls.endedAt || +cls.endedAt <= now);


export const attendanceReconciliationWindowMs = 24 * 60 * 60_000;

export const attendanceCompletionTime = (cls: { endedAt?: Date; startedAt?: Date; scheduledAt: Date; duration?: number }) =>
  cls.endedAt ? +cls.endedAt : +(cls.startedAt ?? cls.scheduledAt) + (cls.duration ?? 0) * 60_000;
