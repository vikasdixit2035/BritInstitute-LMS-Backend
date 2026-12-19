import { LearnerAccess } from './learnerAccess';
import { Attendance } from '../models/Attendance.model';
import { config } from '../config/env';
import { Batch } from '../models/Batch.model';
import { LectureProgress } from '../models/LectureProgress.model';
import { LiveClass } from '../models/LiveClass.model';
import { RecordedLecture } from '../models/RecordedLecture.model';

let globalCache: { expires: number; value: Promise<string> } | undefined;

const stamp = (row: { _id: unknown } | null, date?: Date) =>
  row && date ? `${+date}:${row._id}` : '0';

const globalRevision = () => {
  if (globalCache && globalCache.expires > Date.now()) return globalCache.value;
  const value = Promise.all([
    LiveClass.findOne().sort({ updatedAt: -1 }).select('updatedAt').lean(),
    Batch.findOne().sort({ updatedAt: -1 }).select('updatedAt').lean(),
    RecordedLecture.findOne().sort({ updatedAt: -1 }).select('updatedAt').lean(),
  ]).then(rows => rows.map(row => stamp(row, row?.updatedAt)).join('|')).catch(error => {
    globalCache = undefined;
    throw error;
  });
  globalCache = { expires: Date.now() + 5_000, value };
  return value;
};

export const getAttendanceRevision = async (student: string) => {
  const [global, attendance, recording, access] = await Promise.all([
    globalRevision(),
    Attendance.findOne({ student }).sort({ updatedAt: -1 }).select('updatedAt').lean(),
    LectureProgress.findOne({ student, attendanceRevisionAt: { $exists: true } })
      .sort({ attendanceRevisionAt: -1 }).select('attendanceRevisionAt').lean(),
    LearnerAccess.findById(student).lean(),
  ]);
  return [config.attendanceHistoryCutoff ?? 'no-cutoff', global,
    stamp(attendance, attendance?.updatedAt), stamp(recording, recording?.attendanceRevisionAt), access?.revision ?? 0].join('|');
};
