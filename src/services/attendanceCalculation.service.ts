import type { IAttendance } from '../models/Attendance.model';
import { config } from '../config/env';
import { attendanceCompletionTime, attendanceReconciliationWindowMs, attendanceScope, finishedForAttendance, isCancelledClass } from './attendanceScope.service';
import { attendanceCreditSource, earnedRecordingClasses } from './recordedAttendance.service';

interface ClassForAttendance {
  _id: unknown;
  batch: unknown;
  status: string;
  scheduledAt: Date;
  startedAt?: Date;
  endedAt?: Date;
  duration?: number;
  archivedAt?: Date;
  zoomAttendanceSyncStatus?: string;
  zoomAttendanceFinalizedAt?: Date;
  zoomAttendancePreviouslyCompleted?: boolean;
}

type StoredAttendance = Pick<IAttendance,
  'liveClass' | 'status' | 'attendanceSource' | 'isManualOverride' | 'markedAt' | 'manualMarkedAt' | 'updatedAt' | 'zoomVerifiedAbsentAt'>;
export type LiveAttendanceStatus = 'present' | 'absent' | 'pending' | 'unresolved' | 'cancelled';

interface AttendanceRow<C extends ClassForAttendance = ClassForAttendance, A extends StoredAttendance = StoredAttendance> {
  classId: string;
  cls: C;
  record?: A;
  liveStatus: LiveAttendanceStatus;
  recorded: boolean;
  creditSource: 'live' | 'recorded' | 'legacy' | null;
  completed: boolean;
  upcoming: boolean;
  cancelled: boolean;
  manual: boolean;
  historicalUnverified: boolean;
}

const isManual = (row?: StoredAttendance) =>
  row?.isManualOverride === true || row?.attendanceSource === 'manual';

const evidenceRank = (row: StoredAttendance) =>
  isManual(row) ? 3 : row.status === 'present' && row.attendanceSource === 'live' ? 2 : 1;

const evidenceTime = (row: StoredAttendance) =>
  +(row.manualMarkedAt ?? row.markedAt ?? row.updatedAt ?? 0);

export const calculateAttendance = <C extends ClassForAttendance, A extends StoredAttendance>(
  classes: C[],
  records: A[],
  earnedRecordingIds: ReadonlySet<string>,
  datedClassIds: ReadonlySet<string>,
  now = Date.now(),
  historyCutoff = config.attendanceHistoryCutoff
) => {
  const byClass = new Map<string, A>();
  for (const record of records) {
    const key = String(record.liveClass);
    const previous = byClass.get(key);
    if (!previous || evidenceRank(record) > evidenceRank(previous) ||
        (evidenceRank(record) === evidenceRank(previous) && evidenceTime(record) > evidenceTime(previous))) {
      byClass.set(key, record);
    }
  }

  const uniqueClasses = new Map(classes.map(cls => [String(cls._id), cls]));
  const rows = [...uniqueClasses.values()].map<AttendanceRow<C, A>>(cls => {
    const classId = String(cls._id);
    const record = byClass.get(classId);
    const manual = isManual(record);
    const cancelled = isCancelledClass(cls);
    const completed = !cancelled && finishedForAttendance(cls, now);
    const upcoming = !cancelled && +cls.scheduledAt > now;
    let liveStatus: LiveAttendanceStatus = cancelled ? 'cancelled' : 'pending';
    if (completed) {
      if (record && manual) liveStatus = record.status;
      else if (record?.status === 'present' && record.attendanceSource === 'live') liveStatus = 'present';
      else if (record?.zoomVerifiedAbsentAt) liveStatus = 'absent';
      else if (record?.status === 'absent' && (record.attendanceSource === 'live' || (record.attendanceSource !== 'recorded' &&
          (cls.zoomAttendanceSyncStatus === 'completed' || cls.zoomAttendancePreviouslyCompleted) && datedClassIds.has(classId)))) liveStatus = 'absent';
      else if (cls.zoomAttendanceFinalizedAt ||
        (cls.duration !== undefined && now >= attendanceCompletionTime(cls) + attendanceReconciliationWindowMs) ||
        !['pending', 'syncing', 'failed'].includes(cls.zoomAttendanceSyncStatus ?? '')) liveStatus = 'unresolved';
    }
    const recorded = completed && earnedRecordingIds.has(classId);
    const historicalCredit = completed &&
      !manual &&
      record != null &&
      String(record.status).trim() === 'present' &&
      (record.attendanceSource == null ||
       record.attendanceSource === 'legacy');

    const verifiedCredit = attendanceCreditSource(
      liveStatus === 'present', recorded
    );

    const creditSource = verifiedCredit ??
      (historicalCredit ? 'legacy' : null);
    const historicalUnverified = completed && !creditSource &&
      (liveStatus === 'pending' || liveStatus === 'unresolved') &&
      historyCutoff !== undefined && +(cls.startedAt ?? cls.scheduledAt) < historyCutoff;
    return { classId, cls, record, liveStatus, recorded, creditSource, completed, upcoming, cancelled, manual,
      historicalUnverified };
  });

  return { rows, summary: summarizeAttendance(rows) };
};

export const summarizeAttendance = (rows: AttendanceRow[]) => {
  const completed = rows.filter(row => row.completed && !row.cancelled);
  const liveAttended = completed.filter(row => row.liveStatus === 'present').length;
  const liveAbsent = completed.filter(row => row.liveStatus === 'absent').length;
  const recordedAttended = completed.filter(row => row.recorded).length;
  const recordedOnlyClasses = completed.filter(row => row.creditSource === 'recorded').length;
  const legacyAttended = completed.filter(
    row => row.creditSource === 'legacy'
  ).length;

  const coveredClasses =
    liveAttended + recordedOnlyClasses + legacyAttended;
  const confirmedUncoveredClasses = completed.filter(
    row => !row.creditSource && row.liveStatus === 'absent'
  ).length;
  const eligibleOverallClasses = coveredClasses + confirmedUncoveredClasses;
  const unverified = completed.filter(row => !row.creditSource &&
    (row.liveStatus === 'pending' || row.liveStatus === 'unresolved'));
  const historicalUnverifiedClasses = unverified.filter(row => row.historicalUnverified).length;
  const overallCoverageClasses = completed.length - historicalUnverifiedClasses;
  const verifiedLiveClasses = liveAttended + liveAbsent;
  const percent = (numerator: number, denominator: number) =>
    denominator ? Math.round(numerator / denominator * 100) : 0;
  return {
    totalClasses: rows.length,
    finishedClasses: completed.length,
    upcomingClasses: rows.filter(row => row.upcoming).length,
    cancelledClasses: rows.filter(row => row.cancelled).length,
    verifiedLiveClasses,
    eligibleOverallClasses,
    overallCoverageClasses,
    liveAttended,
    liveAbsent,
    recordedAttended,
    recordedOnlyClasses,
    legacyAttended,
    coveredClasses,
    pendingClasses: completed.filter(row => row.liveStatus === 'pending').length,
    unresolvedClasses: completed.filter(row => row.liveStatus === 'unresolved').length,
    unverifiedUncoveredClasses: unverified.length,
    pendingVerificationClasses: unverified.length - historicalUnverifiedClasses,
    historicalUnverifiedClasses,
    manualAttendanceCount: completed.filter(row => row.manual).length,
    liveAttendancePercentage: percent(liveAttended, verifiedLiveClasses),
    recordedAttendancePercentage: percent(recordedAttended, completed.length),
    overallCoveragePercentage: percent(coveredClasses, overallCoverageClasses),
    certificateAttendancePercentage: percent(coveredClasses, eligibleOverallClasses),
  };
};

export const attendanceMeetsCertificateRequirement = (summary: ReturnType<typeof summarizeAttendance>, threshold = 70) =>
  summary.finishedClasses > 0 && summary.certificateAttendancePercentage >= threshold && summary.unverifiedUncoveredClasses === 0;

export const loadStudentAttendance = async (student: string) => {
  const scope = await attendanceScope(student);
  const calculated = calculateAttendance(
    scope.classes, scope.attendanceRecords,
    earnedRecordingClasses(scope.progressRecords, scope.historicalRecordings, scope.attendanceRecords),
    scope.datedClassIds
  );
  return { ...scope, ...calculated };
};

export const publicAttendanceRow = (row: AttendanceRow) => ({
  classId: row.classId,
  batchId: String(row.cls.batch),
  liveStatus: row.liveStatus,
  recorded: row.recorded,
  creditSource: row.creditSource,
  completed: row.completed,
  upcoming: row.upcoming,
  cancelled: row.cancelled,
  historicalUnverified: row.historicalUnverified,
});
