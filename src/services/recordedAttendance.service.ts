import { ILectureProgress } from '../models/LectureProgress.model';
import { IAttendance } from '../models/Attendance.model';
import { IRecordedLecture } from '../models/RecordedLecture.model';

type ProgressEvidence = Pick<ILectureProgress, 'lecture' | 'isCompleted' | 'attendanceClass' | 'recordingAttendanceEarnedAt' | 'verifiedPlaybackProtocol'>;
type RecordingLink = Pick<IRecordedLecture, '_id' | 'liveClass' | 'fullVideoCreditRequired'>;

export const earnedRecordingClasses = (
  progress: ProgressEvidence[], recordings: RecordingLink[],
  historical: Pick<IAttendance, 'liveClass' | 'status' | 'attendanceSource' | 'historicalRecordedCredit'>[] = []
): Set<string> => {
  const linkedClasses = new Map(recordings.filter(row => row.liveClass && !row.fullVideoCreditRequired).map(row => [String(row._id), row.liveClass!]));
  const result = new Set(historical
    .filter(row => row.historicalRecordedCredit || (row.status === 'present' && row.attendanceSource === 'recorded'))
    .map(row => String(row.liveClass)));
  for (const row of progress) {
    const classId = row.recordingAttendanceEarnedAt && row.attendanceClass
      ? row.attendanceClass
      : row.isCompleted && !row.verifiedPlaybackProtocol ? linkedClasses.get(String(row.lecture)) : undefined;
    if (classId) result.add(String(classId));
  }
  return result;
};

export const attendanceCreditSource = (livePresent: boolean, recordedEarned: boolean) =>
  livePresent ? 'live' : recordedEarned ? 'recorded' : null;
