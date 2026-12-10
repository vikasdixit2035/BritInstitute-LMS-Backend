import { config } from '../config/env';
import { Types } from 'mongoose';
import { Attendance } from '../models/Attendance.model';
import { Booking } from '../models/Booking.model';
import { LiveClass } from '../models/LiveClass.model';
import { LectureProgress } from '../models/LectureProgress.model';
import { RecordedLecture } from '../models/RecordedLecture.model';
import { Batch } from '../models/Batch.model';
import { User } from '../models/User.model';
import { UserSession } from '../models/UserSession.model';
import { EngagementStatus, LearnerEngagement, MentoringAttendanceEvidence } from '../models/LearnerEngagement.model';
import { calculateAttendance } from './attendanceCalculation.service';
import { enrollmentCovers } from './attendanceRoster.service';
import { earnedRecordingClasses } from './recordedAttendance.service';
import { loadStudentBatches } from './studentBatches.service';

const dayMs = 86_400_000;
const london = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });
export function londonDay(date: Date) {
  const parts = Object.fromEntries(london.formatToParts(date).map(part => [part.type, part.value]));
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day) / dayMs;
}

export function classifyEngagement(now: Date, enrolled: Date, activity: Date | undefined, opportunity: boolean, unresolved: boolean) {
  if (londonDay(now) - londonDay(enrolled) < 14) return null;
  const anchor = activity && activity > enrolled ? activity : enrolled;
  const days = londonDay(now) - londonDay(anchor);
  if (days < 14) return { status: 'active' as const, inactiveDays: days, inactiveSince: null };
  if (unresolved) return { status: 'pending_verification' as const, inactiveDays: days, inactiveSince: null };
  if (!opportunity) return null;
  const status = days < 21 ? 'inactive' : days < 30 ? 'highly_inactive' : 'critical';
  // Project the London calendar date from the actual latest engagement or enrolment.
  const target = londonDay(anchor) + 14;
  let inactiveSince = target * dayMs;
  while (londonDay(new Date(inactiveSince - 3_600_000)) === target) inactiveSince -= 3_600_000;
  return { status, inactiveDays: days, inactiveSince: new Date(inactiveSince) } as const;
}

const byStudent = <T extends { student: unknown }>(rows: T[]) => {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = String(row.student);
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  return groups;
};
const latest = (dates: (Date | undefined)[], now: Date) =>
  dates.reduce<Date | undefined>((result, date) => date && date <= now && (!result || date > result) ? date : result, undefined);
const levels: Record<EngagementStatus, number> = {
  active: 0, pending_verification: 0, inactive: 1, highly_inactive: 2, critical: 3,
};
let evaluating = false;

export async function evaluateLearnerEngagement(now = new Date()) {
  if (evaluating) return;
  evaluating = true;
  try {
    const cursor = User.find({ role: 'student', isActive: true }).select('name email phone').lean().cursor();
    let chunk: Awaited<ReturnType<typeof cursor.next>>[] = [];
    for await (const student of cursor) {
      chunk.push(student);
      if (chunk.length === 100) {
        await evaluateChunk(chunk.filter(row => row !== null), now);
        chunk = [];
      }
    }
    if (chunk.length) await evaluateChunk(chunk.filter(row => row !== null), now);
    await LearnerEngagement.deleteMany({ evaluatedAt: { $lt: now } });
  } finally {
    evaluating = false;
  }
}

export async function refreshLearnerEngagement(studentId: string, now = new Date()) {
  await refreshLearnersEngagement([studentId], now);
}

export async function refreshLearnersEngagement(studentIds: string[], now = new Date()) {
  for (let offset = 0; offset < studentIds.length; offset += 100) {
    const ids = studentIds.slice(offset, offset + 100);
    const students = await User.find({ _id: { $in: ids }, role: 'student', isActive: true }).select('name email phone').lean();
    if (students.length) await evaluateChunk(students, now);
    await LearnerEngagement.deleteMany({ _id: { $in: ids }, evaluatedAt: { $lt: now } });
  }
}

async function evaluateChunk(students: { _id: unknown; name: string; email?: string; phone?: string }[], now: Date) {
  const ids = students.map(row => String(row._id));
  const [memberships, records, progress, bookings, mentoring, logins] = await Promise.all([
    loadStudentBatches(ids),
    Attendance.find({ student: { $in: ids } }).lean(),
    LectureProgress.find({ student: { $in: ids },
      $or: [{ isCompleted: true }, { recordingAttendanceEarnedAt: { $exists: true } }],
    }).lean(),
    Booking.find({ student: { $in: ids }, status: 'completed', dateTime: { $lte: now } }).select('student dateTime').lean(),
    MentoringAttendanceEvidence.find({ student: { $in: ids } }).lean(),
    UserSession.aggregate<{ _id: unknown; loginAt: Date }>([
      { $match: { user: { $in: students.map(student => student._id) } } }, { $group: { _id: '$user', loginAt: { $max: '$loginAt' } } },
    ]),
  ]);
  const batchIds = [...new Set([...memberships.values()].flatMap(row =>
    [...row.currentBatches.map(batch => batch.id), ...row.periods.map(period => String(period.batch))]))];
  const [classes, recordings, batchBoundaries] = await Promise.all([
    LiveClass.find({ status: 'ended', $or: [
      { batch: { $in: batchIds } }, { _id: { $in: [...records.map(row => row.liveClass), ...progress.flatMap(row => row.attendanceClass ? [row.attendanceClass] : [])] } },
    ] }).lean(),
    RecordedLecture.find({ $or: [
      { batch: { $in: batchIds }, recordingStatus: 'available', archivedAt: { $exists: false } },
      { _id: { $in: progress.map(row => row.lecture) } },
    ] }).select('batch liveClass createdAt archivedAt recordingStatus recordingCompletedAt fullVideoCreditRequired videoUrl').lean(),
    Batch.find({ _id: { $in: batchIds } }).select('archivedAt endDate').lean(),
  ]);
  const boundaries = new Map(batchBoundaries.map(row => [String(row._id), row]));
  const classById = new Map(classes.map(row => [String(row._id), row]));
  const classesByBatch = new Map<string, typeof classes>();
  for (const cls of classes) {
    const key = String(cls.batch);
    const list = classesByBatch.get(key) ?? [];
    list.push(cls);
    classesByBatch.set(key, list);
  }
  const loginById = new Map(logins.map(row => [String(row._id), row.loginAt]));
  const storedByStudent = byStudent(records);
  const progressByStudent = byStudent(progress);
  const bookingByStudent = byStudent(bookings);
  const mentoringByStudent = byStudent(mentoring);
  const holidays = new Set(config.engagementHolidays.map(date => +new Date(date) / dayMs));
  const recentStart = londonDay(now) - 14;
  const recent = (date: Date) => date <= now && londonDay(date) >= recentStart && !holidays.has(londonDay(date));

  const operations = students.flatMap(student => {
    const id = String(student._id);
    const membership = memberships.get(id)!;
    if (!membership.currentBatches.length) return [];
    const currentIds = new Set(membership.currentBatches.map(row => row.id));
    const eligibleIds = new Set([...currentIds].filter(batch => {
      const boundary = boundaries.get(batch);
      return !boundary?.archivedAt && (!boundary?.endDate || londonDay(boundary.endDate) >= londonDay(now));
    }));
    if (!eligibleIds.size) return [];
    const open = membership.periods.filter(row => row.isActive && eligibleIds.has(String(row.batch)));
    const start = open.filter(row => row.joinedAt && row.joinedAt <= now)
      .reduce<Date | undefined>((result, row) => !result || row.joinedAt! < result ? row.joinedAt : result, undefined);
    let enrolled = start;
    for (const period of membership.periods) {
      if (enrolled && period.joinedAt && period.joinedAt < enrolled && period.leftAt && period.leftAt >= enrolled) enrolled = period.joinedAt;
    }
    const covers = (batch: string, date: Date) => {
      const boundary = boundaries.get(batch);
      return (!boundary?.archivedAt || date < boundary.archivedAt) &&
        membership.periods.some(row => String(row.batch) === batch && enrollmentCovers(row, date));
    };
    const stored = storedByStudent.get(id) ?? [];
    const watches = progressByStudent.get(id) ?? [];
    const earned = earnedRecordingClasses(watches, recordings, stored);
    const evidenceIds = new Set([...stored.map(row => String(row.liveClass)), ...earned]);
    const scopedBatches = new Set([...currentIds, ...membership.periods.map(row => String(row.batch))]);
    const candidates = new Map([...scopedBatches].flatMap(batch => classesByBatch.get(batch) ?? []).map(cls => [String(cls._id), cls]));
    for (const classId of evidenceIds) {
      const cls = classById.get(classId);
      if (cls) candidates.set(classId, cls);
    }
    const dated = new Set([...candidates].filter(([, cls]) => covers(String(cls.batch), cls.startedAt ?? cls.scheduledAt)).map(([key]) => key));
    const { rows, summary } = calculateAttendance([...candidates].filter(([key, cls]) =>
      dated.has(key) || evidenceIds.has(key) || (currentIds.has(String(cls.batch)) &&
        !open.some(row => String(row.batch) === String(cls.batch) && row.joinedAt))).map(([, cls]) => cls),
      stored, earned, dated, +now);
    const relevant = rows.filter(row => row.completed && recent(row.cls.endedAt ?? row.cls.scheduledAt));
    const verifiedMentoring = mentoringByStudent.get(id) ?? [];
    const verifiedBookingIds = new Set(verifiedMentoring.map(row => String(row._id)));
    const lastMentoringAt = latest(verifiedMentoring.map(row => row.attendedAt), now);
    const lastLiveAt = latest(rows.filter(row => row.completed && row.liveStatus === 'present')
      .map(row => row.cls.endedAt ?? row.cls.startedAt ?? row.cls.scheduledAt), now);
    const lastRecordingAt = latest(watches.map(row => row.verifiedPlaybackProtocol
      ? row.recordingAttendanceEarnedAt ?? row.attendanceRevisionAt
      : row.attendanceClass && earned.has(String(row.attendanceClass)) ? row.recordingAttendanceEarnedAt : undefined), now);
    const activity = latest([lastMentoringAt, lastLiveAt, lastRecordingAt], now);
    const anchor = activity && (!enrolled || activity > enrolled) ? activity : enrolled;
    const uncertainDate = (date: Date) => date <= now && (!anchor || date > anchor);
    const unresolved = rows.some(row => row.completed && !row.creditSource &&
      (row.liveStatus === 'pending' || row.liveStatus === 'unresolved') &&
      uncertainDate(row.cls.endedAt ?? row.cls.scheduledAt) && !holidays.has(londonDay(row.cls.endedAt ?? row.cls.scheduledAt))) ||
      (bookingByStudent.get(id) ?? []).some(booking => !verifiedBookingIds.has(String(booking._id)) && uncertainDate(booking.dateTime)) ||
      watches.some(row => !row.recordingAttendanceEarnedAt && !row.verifiedPlaybackProtocol &&
        uncertainDate(row.updatedAt));
    const opportunity = relevant.length > 0 || recordings.some(recording =>
      !recording.archivedAt && recording.recordingStatus === 'available' && Boolean(recording.videoUrl) &&
      eligibleIds.has(String(recording.batch)) && (recording.recordingCompletedAt ?? recording.createdAt) <= now);
    const classification = enrolled ? classifyEngagement(now, enrolled, activity, opportunity, unresolved) :
      { status: 'pending_verification' as const, inactiveDays: null, inactiveSince: null };
    if (!classification) return [];

    const snapshot = {
      name: student.name, email: student.email ?? null, phone: student.phone ?? null,
      currentBatches: membership.currentBatches, previousBatches: membership.previousBatches,
      lastTransferAt: membership.lastTransferAt, lastLoginAt: loginById.get(id) ?? null,
      lastLiveAt: lastLiveAt ?? null, lastRecordingAt: lastRecordingAt ?? null, lastMentoringAt: lastMentoringAt ?? null,
      missedClasses: rows.filter(row => row.completed && row.liveStatus === 'absent' && !row.creditSource).length,
      overallCoveragePercentage: summary.overallCoveragePercentage, evaluatedAt: now, ...classification,
      liveAttendancePercentage: summary.liveAttendancePercentage, recordedAttendancePercentage: summary.recordedAttendancePercentage,
    };
    const severity = levels[classification.status];
    return [{ updateOne: {
      filter: { _id: new Types.ObjectId(id) },
      update: [{ $set: {
        notifications: { $cond: [
          { $and: [
            { $lt: [{ $ifNull: ['$evaluatedAt', new Date(0)] }, now] },
            { $lt: [{ $ifNull: ['$notificationLevel', 0] }, severity] },
          ] },
          { $slice: [{ $concatArrays: [{ $ifNull: ['$notifications', []] }, [{ status: classification.status, at: now }]] }, -10] },
          { $ifNull: ['$notifications', []] },
        ] },
        notificationLevel: { $cond: [
          { $lt: [{ $ifNull: ['$evaluatedAt', new Date(0)] }, now] },
          classification.status === 'active' ? 0 : { $max: [{ $ifNull: ['$notificationLevel', 0] }, severity] },
          '$notificationLevel',
        ] },
        ...Object.fromEntries(Object.entries(snapshot).map(([key, value]) => [key, {
          $cond: [{ $lt: [{ $ifNull: ['$evaluatedAt', new Date(0)] }, now] }, { $literal: value }, '$' + key],
        }])),
      } }], upsert: true,
    } }];
  });
  if (operations.length) await LearnerEngagement.bulkWrite(operations, { ordered: false });
}

