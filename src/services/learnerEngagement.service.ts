import { Types } from 'mongoose';
import { Attendance } from '../models/Attendance.model';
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

export function classifyEngagement(now: Date, enrolled: Date | undefined, lastLiveAt: Date | undefined,
  lastRecordingAt: Date | undefined, opportunity: boolean, coveredClasses: number, overallCoverageClasses: number) {
  const today = londonDay(now);
  const anchor = latest([enrolled, lastLiveAt, lastRecordingAt], now);
  const inactiveDays = anchor ? today - londonDay(anchor) : null;
  const noActivity = opportunity && inactiveDays !== null && inactiveDays >= 14;
  const lowAttendance = overallCoverageClasses > 0 && coveredClasses * 5 < overallCoverageClasses * 2;
  const inactiveReason = noActivity && lowAttendance ? 'both' :
    noActivity ? 'no_activity' : lowAttendance ? 'low_attendance' : null;
  // Use the existing overall coverage counts before the attendance summary rounds them.
  const overallCoveragePercentage = overallCoverageClasses ? coveredClasses / overallCoverageClasses * 100 : null;
  let inactiveSince: Date | null = null;
  if (noActivity && anchor) {
    const target = londonDay(anchor) + 14;
    let midnight = target * dayMs;
    while (londonDay(new Date(midnight - 3_600_000)) === target) midnight -= 3_600_000;
    inactiveSince = new Date(midnight);
  }
  const status: EngagementStatus = inactiveReason ? 'inactive' : 'active';
  return { status, inactiveReason, inactiveDays, inactiveSince, overallCoveragePercentage };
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
    const cursor = User.find({ role: 'student', isActive: true }).select('name email phone createdAt').lean().cursor();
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
    const students = await User.find({ _id: { $in: ids }, role: 'student', isActive: true }).select('name email phone createdAt').lean();
    if (students.length) await evaluateChunk(students, now);
    await LearnerEngagement.deleteMany({ _id: { $in: ids }, evaluatedAt: { $lt: now } });
  }
}

async function evaluateChunk(students: { _id: unknown; name: string; email?: string; phone?: string; createdAt?: Date }[], now: Date) {
  const ids = students.map(row => String(row._id));
  const [memberships, records, progress, mentoring, logins] = await Promise.all([
    loadStudentBatches(ids),
    Attendance.find({ student: { $in: ids } }).lean(),
    LectureProgress.find({ student: { $in: ids } }).lean(),
    MentoringAttendanceEvidence.find({ student: { $in: ids } }).lean(),
    UserSession.aggregate<{ _id: unknown; loginAt: Date }>([
      { $match: { user: { $in: students.map(student => student._id) } } }, { $group: { _id: '$user', loginAt: { $max: '$loginAt' } } },
    ]),
  ]);
  const membershipBatchIds = [...new Set([...memberships.values()].flatMap(row =>
    [...row.currentBatches.map(batch => batch.id), ...row.periods.map(period => String(period.batch))]))];
  const recordings = await RecordedLecture.find({ $or: [
    { batch: { $in: membershipBatchIds }, recordingStatus: 'available', archivedAt: { $exists: false } },
    { _id: { $in: progress.map(row => row.lecture) } },
  ] }).select('batch liveClass createdAt archivedAt recordingStatus recordingCompletedAt fullVideoCreditRequired videoUrl').lean();
  const recordingById = new Map(recordings.map(row => [String(row._id), row]));
  const recordingsByBatch = new Map<string, typeof recordings>();
  for (const recording of recordings) {
    const key = String(recording.batch);
    const list = recordingsByBatch.get(key) ?? [];
    list.push(recording);
    recordingsByBatch.set(key, list);
  }
  const batchIds = [...new Set([...membershipBatchIds, ...records.map(row => String(row.batch)),
    ...recordings.map(row => String(row.batch))])];
  const [classes, batchBoundaries] = await Promise.all([
    LiveClass.find({ status: 'ended', $or: [
      { batch: { $in: batchIds } },
      { _id: { $in: [...records.map(row => row.liveClass), ...progress.map(row => row.attendanceClass).filter(Boolean),
        ...recordings.map(row => row.liveClass).filter(Boolean)] } },
    ] }).lean(),
    Batch.find({ _id: { $in: batchIds } }).select('archivedAt startDate').lean(),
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
  const mentoringByStudent = byStudent(mentoring);
  const recentStart = londonDay(now) - 14;
  const recent = (date: Date) => date <= now && londonDay(date) >= recentStart;

  const operations = students.map(student => {
    const id = String(student._id);
    const membership = memberships.get(id)!;
    const currentIds = new Set(membership.currentBatches.map(row => row.id));
    const activeDatedIds = new Set(membership.periods.filter(row => row.isActive && row.joinedAt).map(row => String(row.batch)));
    const open = membership.periods.filter(row => row.isActive && currentIds.has(String(row.batch)));
    const enrollmentDates = membership.currentBatches.map(batch => {
      const periods = open.filter(row => String(row.batch) === batch.id);
      const dates = periods.flatMap(row => row.joinedAt ? [row.joinedAt] : []);
      if (dates.length) return dates.reduce((first, date) => date < first ? date : first);
      const batchStart = boundaries.get(batch.id)?.startDate;
      return student.createdAt && (!batchStart || student.createdAt > batchStart) ? student.createdAt : batchStart;
    });
    let enrolled = enrollmentDates.reduce<Date | undefined>((first, date) =>
      date && date <= now && (!first || date < first) ? date : first, undefined);
    // Follow contiguous earlier enrolments through transfers.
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
    const historicalRecordings = watches.flatMap(row => {
      const recording = recordingById.get(String(row.lecture));
      return recording ? [recording] : [];
    });
    const earned = earnedRecordingClasses(watches, historicalRecordings, stored);
    // Match the completed-class scope used by the student attendance report.
    const evidenceIds = new Set([...stored.map(row => String(row.liveClass)),
      ...earnedRecordingClasses(watches, historicalRecordings)]);
    const scopedBatches = new Set([...currentIds, ...membership.periods.map(row => String(row.batch)),
      ...stored.map(row => String(row.batch)), ...historicalRecordings.map(row => String(row.batch))]);
    const candidates = new Map([...scopedBatches].flatMap(batch => classesByBatch.get(batch) ?? []).map(cls => [String(cls._id), cls]));
    for (const classId of evidenceIds) {
      const cls = classById.get(classId);
      if (cls) candidates.set(classId, cls);
    }
    const dated = new Set([...candidates].filter(([, cls]) => covers(String(cls.batch), cls.startedAt ?? cls.scheduledAt)).map(([key]) => key));
    const { rows, summary } = calculateAttendance([...candidates].filter(([key, cls]) =>
      dated.has(key) || evidenceIds.has(key) || (currentIds.has(String(cls.batch)) &&
        !activeDatedIds.has(String(cls.batch)))).map(([, cls]) => cls), stored, earned, dated, +now);
    const lastMentoringAt = latest((mentoringByStudent.get(id) ?? []).map(row => row.attendedAt), now);
    const lastLiveAt = latest(rows.filter(row => row.completed && row.liveStatus === 'present')
      .map(row => row.cls.endedAt ?? row.cls.startedAt ?? row.cls.scheduledAt), now);
    const lastRecordingAt = latest([
      ...watches.map(row => row.lastWatchedAt ?? row.recordingAttendanceEarnedAt ??
        (row.isCompleted || row.watchDuration > 0 || row.verifiedWatchSeconds > 0 || (row.coveredContentUs ?? 0) > 0
          ? row.updatedAt : undefined)),
      ...stored.filter(row => row.status === 'present' && row.attendanceSource === 'recorded').map(row => row.markedAt),
    ], now);
    const opportunity = rows.some(row => {
      const occurrence = row.cls.startedAt ?? row.cls.scheduledAt;
      const batch = String(row.cls.batch);
      const archivedAt = boundaries.get(batch)?.archivedAt;
      return row.completed && recent(row.cls.endedAt ?? occurrence) && (dated.has(row.classId) ||
        (currentIds.has(batch) && !activeDatedIds.has(batch) && enrolled && occurrence >= enrolled &&
          (!archivedAt || occurrence < archivedAt)));
    }) || [...currentIds].some(batch => !boundaries.get(batch)?.archivedAt &&
      (recordingsByBatch.get(batch) ?? []).some(recording =>
        !recording.archivedAt && recording.recordingStatus === 'available' && Boolean(recording.videoUrl) &&
        (recording.recordingCompletedAt ?? recording.createdAt) <= now));
    const classification = classifyEngagement(now, enrolled, lastLiveAt, lastRecordingAt, opportunity,
      summary.coveredClasses, summary.overallCoverageClasses);

    const snapshot = {
      name: student.name, email: student.email ?? null, phone: student.phone ?? null,
      currentBatches: membership.currentBatches, previousBatches: membership.previousBatches,
      lastTransferAt: membership.lastTransferAt, lastLoginAt: loginById.get(id) ?? null,
      lastLiveAt: lastLiveAt ?? null, lastRecordingAt: lastRecordingAt ?? null, lastMentoringAt: lastMentoringAt ?? null,
      missedClasses: rows.filter(row => row.completed && row.liveStatus === 'absent' && !row.creditSource).length,
      evaluatedAt: now, ...classification,
      liveAttendancePercentage: summary.liveAttendancePercentage, recordedAttendancePercentage: summary.recordedAttendancePercentage,
    };
    const severity = levels[classification.status];
    return { updateOne: {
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
    } };
  });
  if (operations.length) await LearnerEngagement.bulkWrite(operations, { ordered: false });
}

