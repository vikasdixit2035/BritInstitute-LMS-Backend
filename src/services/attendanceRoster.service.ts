import { Attendance } from '../models/Attendance.model';
import { Batch } from '../models/Batch.model';
import { BatchEnrollment } from '../models/BatchEnrollment.model';
import { ILiveClass } from '../models/LiveClass.model';
import { ZoomRegistration } from '../models/ZoomRegistration.model';

export const enrollmentCovers = (
  enrollment: { joinedAt?: Date; leftAt?: Date },
  occurrence: Date
): boolean => Boolean(enrollment.joinedAt &&
  +enrollment.joinedAt <= +occurrence &&
  (!enrollment.leftAt || +enrollment.leftAt > +occurrence));

export const loadAttendanceRoster = async (
  cls: Pick<ILiveClass, '_id' | 'batch' | 'scheduledAt' | 'startedAt' | 'zoomMeetingId'>,
  occurrence = cls.startedAt ?? cls.scheduledAt
) => {
  const [batch, enrollments, attendance, registrations] = await Promise.all([
    Batch.findById(cls.batch).select('students archivedAt').lean(),
    BatchEnrollment.find({ batch: cls.batch }).select('student joinedAt leftAt').lean(),
    Attendance.find({ liveClass: cls._id }).select('student').lean(),
    ZoomRegistration.find({ liveClass: cls._id, zoomMeetingId: cls.zoomMeetingId, zoomRegistrantId: { $not: /^pending:/ } }).select('student').lean(),
  ]);
  const datedStudents = new Set(enrollments.filter(row => row.joinedAt).map(row => String(row.student)));
  const unknownStudents = new Set(enrollments.filter(row => !row.joinedAt &&
    (!row.leftAt || +row.leftAt > +occurrence)).map(row => String(row.student)));
  const dated = enrollments.filter(row => enrollmentCovers(row, occurrence)).map(row => String(row.student));
  const registered = registrations.map(row => String(row.student));
  const validBatchDate = !batch?.archivedAt || +occurrence < +batch.archivedAt;
  return {
    eligible: new Set([
      ...(validBatchDate ? [
        ...dated,
        ...(batch?.students ?? []).map(String).filter(id => !datedStudents.has(id) || unknownStudents.has(id)),
      ] : []),
      ...attendance.map(row => String(row.student)),
      ...registered,
    ]),
    dated: new Set(validBatchDate ? dated : []),
    confirmed: new Set([...(validBatchDate ? dated : []), ...registered]),
  };
};

export const getAttendanceRoster = async (...args: Parameters<typeof loadAttendanceRoster>) =>
  (await loadAttendanceRoster(...args)).eligible;
