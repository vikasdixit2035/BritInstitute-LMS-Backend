import { Batch } from '../models/Batch.model';
import { BatchEnrollment } from '../models/BatchEnrollment.model';
import { Attendance } from '../models/Attendance.model';
import { LectureProgress } from '../models/LectureProgress.model';
import { RecordedLecture } from '../models/RecordedLecture.model';
import { LiveClass } from '../models/LiveClass.model';

export const attendanceScope = async (student: string) => {
  const [current, enrollments, attendance, progress] = await Promise.all([
    Batch.find({ students: student, isActive: true }).select('_id').lean(),
    BatchEnrollment.find({ student }).lean(),
    Attendance.find({ student }).lean(),
    LectureProgress.find({ student }).lean(),
  ]);
  const recordings = await RecordedLecture.find({ _id: { $in: progress.map(p => p.lecture) } }).lean();
  const evidence = new Set([...attendance.filter(a => a.isManualOverride || (a.status === 'present' && a.attendanceSource === 'live')).map(a => String(a.liveClass)), ...recordings.filter(r => r.liveClass && progress.some(p => String(p.lecture) === String(r._id) && p.isCompleted)).map(r => String(r.liveClass))]);
  const currentIds = new Set(current.map(b => String(b._id)));
  const batchIds = [...new Set([...currentIds, ...enrollments.map(e => String(e.batch)), ...attendance.map(a => String(a.batch)), ...recordings.map(r => String(r.batch))])];
  const candidates = await LiveClass.find({ $or: [{ batch: { $in: batchIds } }, { _id: { $in: [...evidence] } }] }).sort({ scheduledAt: -1 });
  const dated = (c: typeof candidates[number]) => enrollments.some(e => String(e.batch) === String(c.batch) && e.joinedAt && +new Date(e.joinedAt) <= +new Date(c.scheduledAt) && (!e.leftAt || +new Date(e.leftAt) > +new Date(c.scheduledAt)));
  const classes = candidates.filter(c => evidence.has(String(c._id)) || dated(c) || (currentIds.has(String(c.batch)) && !enrollments.some(e => String(e.batch) === String(c.batch) && e.isActive && e.joinedAt)));
  return { classes, batchIds, historicalLectureIds: progress.map(p => p.lecture), currentIds, datedClassIds: new Set(classes.filter(dated).map(c => String(c._id))) };
};

export const finishedForAttendance = (c: {status?: string; scheduledAt: Date; endedAt?: Date}) => c.status === 'ended' && +new Date(c.scheduledAt) <= Date.now() && (!c.endedAt || +new Date(c.endedAt) <= Date.now());