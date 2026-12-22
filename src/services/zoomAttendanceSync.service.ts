import { randomUUID } from 'node:crypto';

import { Attendance } from '../models/Attendance.model';
import { ILiveClass, LiveClass } from '../models/LiveClass.model';
import { User } from '../models/User.model';
import { ZoomIdentity } from '../models/ZoomIdentity.model';
import { ZoomRegistration } from '../models/ZoomRegistration.model';
import { loadAttendanceRoster } from './attendanceRoster.service';
import { occurrenceMatchesClass, recoverZoomOccurrence } from './zoomOccurrence.service';
import { attendanceCompletionTime } from './attendanceScope.service';
import { getZoomPastDetails, getZoomPastParticipants, ZoomApiError, ZoomPastParticipant } from './zoom.service';
import { meetsAttendanceThreshold, NEW_ATTENDANCE_PERCENT } from './attendancePolicy';

const maxAttendanceAttempts = 8;
const reportSettlementMs = 15 * 60_000;
const retryTime = (cls: ILiveClass, now: number, delayMs: number) => {
  return (cls.zoomAttendanceReportAttempts ?? 1) < maxAttendanceAttempts ? new Date(now + delayMs) : undefined;
};
const availableLease = (now: Date) => ({ $or: [
  { zoomAttendanceLeaseUntil: null }, { zoomAttendanceLeaseUntil: { $lte: now } },
] });
const dueForAttendance = (now: Date) => ({
  $or: [
    { zoomAttendanceManualRetryAt: { $lte: now } },
    // Revisit pre-duration reviews once, including those finalized by the old worker.
    { zoomAttendanceReportAttempts: null },
    { zoomAttendanceFinalizedAt: null, $or: [
      { zoomAttendanceNextAttemptAt: null }, { zoomAttendanceNextAttemptAt: { $lte: now } },
    ] },
  ],
});

export const normalizeZoomName = (value?: string): string =>
  String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export const normalizeZoomEmail = (value?: string): string =>
  String(value ?? '').trim().toLowerCase();

type VerifiedIdentity = { student: unknown; zoomName: string; normalizedEmail?: string };
type Registration = { student: unknown; zoomRegistrantId: string };

// Join/leave intervals from re-joins and multiple devices can overlap.
export function verifiedLiveSeconds(rows: ZoomPastParticipant[]): number {
  const intervals: [number, number][] = [];
  let longest = 0;
  for (const row of rows) {
    const duration = Number(row.duration);
    if (!Number.isFinite(duration) || duration <= 0) continue;
    const start = Date.parse(row.join_time ?? '');
    const end = Date.parse(row.leave_time ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      longest = Math.max(longest, duration);
      continue;
    }
    if (end <= start) continue;
    longest = Math.max(longest, Math.min(duration, (end - start) / 1000));
    // Allow second rounding, but avoid guessing where reported gaps occurred.
    if (Math.abs((end - start) / 1000 - duration) <= 1) {
      intervals.push([start, Math.min(end, start + duration * 1000)]);
    }
  }
  intervals.sort(([a], [b]) => a - b);
  let covered = 0;
  let previousEnd = -Infinity;
  for (const [start, end] of intervals) {
    covered += Math.max(0, end - Math.max(start, previousEnd)) / 1000;
    previousEnd = Math.max(end, previousEnd);
  }
  return Math.max(covered, longest);
}

export const matchZoomParticipants = (
  participants: ZoomPastParticipant[],
  roster: Set<string>,
  registrations: Registration[],
  identities: VerifiedIdentity[],
  uniqueEmails: Set<string>,
  policy?: { durationSeconds: number; percent?: number; hostId?: string; signedInEmailOwners?: ReadonlyMap<string, string> }
) => {
  const registrationsById = new Map<string, Set<string>>();
  const names = new Map<string, Set<string>>();
  const emails = new Map<string, Set<string>>();
  const add = (index: Map<string, Set<string>>, key: string, id: string) => {
    if (!key) return;
    const ids = index.get(key) ?? new Set<string>();
    ids.add(id);
    index.set(key, ids);
  };

  for (const row of registrations) {
    if (!row.zoomRegistrantId.startsWith('pending:')) {
      add(registrationsById, row.zoomRegistrantId, String(row.student));
    }
  }

  for (const identity of identities) {
    add(names, normalizeZoomName(identity.zoomName), String(identity.student));
    const email = normalizeZoomEmail(identity.normalizedEmail);
    if (uniqueEmails.has(email)) {
      add(emails, email, String(identity.student));
    }
  }

  // Two different report identities using the same display name require review.
  const participantsByName = new Map<string, Set<string>>();
  for (const [index, row] of participants.entries()) {
    if (!row) continue;
    const identity = row.registrant_id || normalizeZoomEmail(row.user_email) || row.user_id || row.id;
    add(participantsByName, normalizeZoomName(row.name), identity || `unidentified:${index}`);
  }

  const present = new Set<string>();
  const review = new Map<string, { name: string; reason: string }>();
  const matchedRows = new Map<string, ZoomPastParticipant[]>();
  const learnerReasons = new Map<string, string>();
  let unmatchedSeconds = 0;
  let activeSamples = 0;
  let missingDurations = false;
  for (const row of participants) {
    if (row?.status === 'in_waiting_room') continue;
    // Zoom user_id is session-local. Only the authenticated account ID identifies the host.
    if (policy?.hostId && row?.id === policy.hostId) continue;
    if (!row || !Number.isFinite(Number(row.duration)) || Number(row.duration) <= 0) {
      missingDurations = true;
      continue;
    }
    const name = normalizeZoomName(row.name);
    const email = normalizeZoomEmail(row.user_email);
    const registrantIds = registrationsById.get(row.registrant_id ?? '') ?? [];
    const emailIds = emails.get(email) ?? new Set<string>();
    const nameIds = names.get(name) ?? new Set<string>();
    const signedInOwner = row.id?.trim() ? policy?.signedInEmailOwners?.get(email) : undefined;
    const trusted = new Set([...emailIds, ...registrantIds, ...(signedInOwner ? [signedInOwner] : [])]);
    const student = trusted.size === 1 ? trusted.values().next().value : undefined;
    if (student && !roster.has(student)) continue;
    activeSamples++;
    if (student) {
      const matches = matchedRows.get(student) ?? [];
      matches.push(row);
      matchedRows.set(student, matches);
      continue;
    }

    unmatchedSeconds += Number(row.duration);
    const ambiguous = trusted.size > 1 ||
      (!trusted.size && (nameIds.size > 1 || (participantsByName.get(name)?.size ?? 0) > 1));
    const reason = ambiguous ? 'ambiguous_identity' : 'unmatched_identity';
    for (const id of ambiguous ? trusted : nameIds) {
      if (roster.has(id)) learnerReasons.set(id, reason);
    }
    const label = String(row.name || 'Unknown participant').slice(0, 120);
    if (review.size < 100) review.set(JSON.stringify([label, reason]), { name: label, reason });
  }
  const incompleteDurations = activeSamples === 0 || missingDurations;
  const possibleSeconds = new Map<string, number>();
  for (const [student, matches] of matchedRows) {
    const verified = verifiedLiveSeconds(matches);
    // Exact intervals can be merged. Ambiguous timing is included in the upper bound for absence.
    const uncertain = matches.filter(row => {
      const elapsed = (Date.parse(row.leave_time ?? '') - Date.parse(row.join_time ?? '')) / 1000;
      return !Number.isFinite(elapsed) || Math.abs(elapsed - Number(row.duration)) > 1;
    });
    possibleSeconds.set(student, verifiedLiveSeconds(matches.filter(row => !uncertain.includes(row))) +
      uncertain.reduce((seconds, row) => seconds + Number(row.duration), 0));
    if (!policy?.percent || meetsAttendanceThreshold(verified, policy.durationSeconds, policy.percent)) {
      present.add(student);
    } else {
      learnerReasons.set(student, 'verified_duration_below_threshold');
    }
  }
  return { present, review: [...review.values()], learnerReasons, possibleSeconds, unmatchedSeconds, incompleteDurations };
};

const automaticOnly = {
  isManualOverride: { $ne: true }, manuallyMarkedBy: null, manualMarkedAt: null,
  'manualCorrections.0': { $exists: false },
};

const creditPresence = async (cls: ILiveClass, student: string): Promise<void> => {
  const key = { liveClass: cls._id, student };
  const now = new Date();
  try {
    await Attendance.updateOne(key, {
      $setOnInsert: { batch: cls.batch, status: 'present', attendanceSource: 'live', markedAt: now, createdAt: now, updatedAt: now },
    }, { upsert: true, timestamps: false });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
  }

  await Attendance.updateOne({
    ...key,
    ...automaticOnly,
    attendanceSource: { $ne: 'manual' },
    $nor: [{ attendanceSource: 'live' }, { zoomVerifiedAbsentAt: { $exists: true } }],
  }, [{ $set: {
    historicalRecordedCredit: { $or: [
      { $eq: ['$historicalRecordedCredit', true] },
      { $and: [{ $eq: ['$attendanceSource', 'recorded'] }, { $eq: ['$status', 'present'] }] },
    ] },
    status: 'present', attendanceSource: 'live', markedAt: new Date(),
  } }]);
};

const creditAbsence = async (cls: ILiveClass, student: string, now: Date): Promise<void> => {
  const key = { liveClass: cls._id, student };
  try {
    await Attendance.updateOne(key, {
      $setOnInsert: { batch: cls.batch, status: 'absent', attendanceSource: 'live', markedAt: now, createdAt: now, updatedAt: now },
    }, { upsert: true, timestamps: false });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
  }
  // A legacy recording may already be stored as Present on the same unique row.
  await Attendance.updateOne({ ...key, ...automaticOnly,
    attendanceSource: { $nin: ['manual', 'live'] }, zoomVerifiedAbsentAt: null,
    $or: [{ status: 'absent' }, { status: 'present', attendanceSource: 'recorded' }],
  }, { $set: { zoomVerifiedAbsentAt: now } });
};

export const confirmedLiveAttendance = (row: { status: string; attendanceSource?: string;
  isManualOverride?: boolean; zoomVerifiedAbsentAt?: Date }, legacyCompleted = false) =>
  row.isManualOverride === true || row.attendanceSource === 'manual' ||
  row.attendanceSource === 'live' || Boolean(row.zoomVerifiedAbsentAt) ||
  (legacyCompleted && row.status === 'absent' && row.attendanceSource !== 'recorded');

// Match only globally unique account emails; never guess from display names.
const getEmailEvidence = async (identities: VerifiedIdentity[], participants: ZoomPastParticipant[]) => {
  const candidateEmails = [...new Set([...identities.map(row => normalizeZoomEmail(row.normalizedEmail)),
    ...participants.filter(row => row?.id?.trim()).map(row => normalizeZoomEmail(row.user_email))].filter(Boolean))];
  const users = candidateEmails.length
    ? await User.find({ email: { $in: candidateEmails } }).collation({ locale: 'en', strength: 2 }).select('_id email').lean()
    : [];
  const owners = new Map<string, Set<string>>();
  for (const user of users) {
    const email = normalizeZoomEmail(user.email);
    if (!email) continue;
    const ids = owners.get(email) ?? new Set<string>();
    ids.add(String(user._id));
    owners.set(email, ids);
  }
  const evidence = [...identities];
  const claims = new Map<string, Set<string>>();
  for (const row of evidence) {
    const email = normalizeZoomEmail(row.normalizedEmail);
    if (!email) continue;
    const ids = claims.get(email) ?? new Set<string>();
    ids.add(String(row.student));
    claims.set(email, ids);
  }
  const uniqueEmails = new Set<string>();
  for (const [email, ids] of claims) {
    const accountOwners = owners.get(email);
    if (ids.size === 1 && (!accountOwners || (accountOwners.size === 1 && accountOwners.has([...ids][0])))) {
      uniqueEmails.add(email);
    }
  }
  const signedInEmailOwners = new Map<string, string>();
  for (const [email, accountOwners] of owners) {
    const owner = accountOwners.values().next().value;
    const verifiedClaims = claims.get(email);
    if (accountOwners.size === 1 && owner &&
        (!verifiedClaims || (verifiedClaims.size === 1 && verifiedClaims.has(owner)))) {
      signedInEmailOwners.set(email, owner);
    }
  }
  return { evidence, uniqueEmails, signedInEmailOwners };
};

export const syncZoomAttendanceForLiveClass = async (id: string, onVerified?: (student: string) => void): Promise<boolean> => {
  const now = new Date();
  const leaseToken = randomUUID();
  const claimed = await LiveClass.findOneAndUpdate({
    _id: id,
    status: { $in: ['scheduled', 'live', 'ended'] }, scheduledAt: { $lte: now },
    zoomAttendanceSyncStatus: { $ne: 'completed' },
    $and: [availableLease(now), dueForAttendance(now)],
  }, {
    $set: {
      zoomAttendanceSyncStatus: 'syncing',
      zoomAttendanceLastAttemptAt: now,
      zoomAttendanceLeaseToken: leaseToken,
      zoomAttendanceLeaseUntil: new Date(+now + 5 * 60_000),
    },
    // A crash during a historical recheck must remain recoverable after the lease expires.
    $unset: { zoomAttendanceFinalizedAt: 1 },
    $inc: { zoomAttendanceAttempts: 1, zoomAttendancePolicyAttempts: 1, zoomAttendanceReportAttempts: 1 },
  }, { new: true });
  if (!claimed) return false;

  let currentClass = claimed;
  const ownsLease = { _id: id, zoomAttendanceLeaseToken: leaseToken, zoomAttendanceLeaseUntil: { $gt: new Date() } };
  const finish = (status: 'completed' | 'failed' | 'review', reason?: string,
    review?: ReturnType<typeof matchZoomParticipants>['review'], unresolved?: number, delayMs = 0,
    learnerReview?: { student: string; reason: string; possibleSeconds?: number }[]) => {
    const finishedAt = new Date();
    ownsLease.zoomAttendanceLeaseUntil.$gt = finishedAt;
    const historical = +finishedAt - attendanceCompletionTime(currentClass) >= 24 * 3600_000;
    const permanent = reason === 'missing_meeting_id' ||
      (historical && ['empty_participant_report', 'occurrence_unavailable_or_ambiguous', 'zoom_http_404'].includes(reason ?? ''));
    const retryAt = !permanent && status !== 'completed' && delayMs
      ? retryTime(currentClass, +finishedAt, delayMs) : undefined;
    return LiveClass.updateOne(ownsLease, {
      $set: {
        zoomAttendanceSyncStatus: status === 'completed' ? status : retryAt ? status : 'review',
        ...(currentClass.zoomActualDurationSeconds ? { zoomActualDurationSeconds: currentClass.zoomActualDurationSeconds } : {}),
        ...(reason ? { zoomAttendanceFailure: reason } : {}),
        ...(retryAt ? { zoomAttendanceNextAttemptAt: retryAt } : { zoomAttendanceFinalizedAt: finishedAt }),
        ...(review ? { zoomAttendanceReview: review } : {}),
        ...(learnerReview ? { zoomAttendanceLearnerReview: learnerReview } : {}),
        ...(unresolved !== undefined ? { zoomAttendanceUnresolvedCount: unresolved } : {}),
      },
      $unset: {
        zoomAttendanceLeaseToken: 1,
        zoomAttendanceLeaseUntil: 1,
        zoomAttendanceManualRetryAt: 1,
        ...(!reason ? { zoomAttendanceFailure: 1 } : {}),
        ...(retryAt ? { zoomAttendanceFinalizedAt: 1 } : {}),
        ...(!retryAt ? { zoomAttendanceNextAttemptAt: 1 } : {}),
      },
    });
  };

  try {
    let cls = claimed.zoomOccurrenceVerifiedAt && claimed.zoomMeetingUuid && claimed.status === 'ended'
      ? claimed : await recoverZoomOccurrence(claimed, leaseToken);
    if (!cls?.zoomMeetingUuid) {
      await finish('review', claimed.zoomMeetingId ? 'occurrence_unavailable_or_ambiguous' : 'missing_meeting_id',
        undefined, undefined, claimed.zoomMeetingId || claimed.status !== 'ended' ? reportSettlementMs : 0);
      return false;
    }
    currentClass = cls;
    const sharedOccurrence = (uuid: string) => LiveClass.exists({ _id: { $ne: id }, zoomMeetingUuid: uuid,
      zoomOccurrenceVerifiedAt: { $exists: true } });
    if (await sharedOccurrence(cls.zoomMeetingUuid)) {
      await finish('review', 'occurrence_shared_by_multiple_classes');
      return false;
    }
    const readReport = async (uuid: string, current: ILiveClass) => {
      const rows = await getZoomPastParticipants(uuid, true);
      const starts = rows.flatMap(row => row?.join_time && Number.isFinite(Date.parse(row.join_time)) ? [row.join_time] : []);
      if (starts.length && !starts.some(start => occurrenceMatchesClass(current, start))) {
        throw new ZoomApiError('Report dates do not match the class occurrence', 404);
      }
      return rows;
    };
    let participants: ZoomPastParticipant[];
    try {
      participants = await readReport(cls.zoomMeetingUuid, cls);
    } catch (error) {
      if (!(error instanceof ZoomApiError) || error.status !== 404) throw error;
      const recovered = await recoverZoomOccurrence(cls, leaseToken, cls.zoomMeetingUuid);
      if (!recovered?.zoomMeetingUuid) throw error;
      cls = recovered;
      currentClass = recovered;
      if (await sharedOccurrence(recovered.zoomMeetingUuid)) {
        await finish('review', 'occurrence_shared_by_multiple_classes');
        return false;
      }
      participants = await readReport(recovered.zoomMeetingUuid, recovered);
    }
    if (!participants.length) {
      await finish('failed', 'empty_participant_report', undefined, undefined, reportSettlementMs);
      return false;
    }

    const [roster, registrations, identities] = await Promise.all([
      loadAttendanceRoster(cls),
      ZoomRegistration.find({ liveClass: cls._id, zoomMeetingId: cls.zoomMeetingId, zoomRegistrantId: { $not: /^pending:/ } }).lean(),
      ZoomIdentity.find({ batch: cls.batch, isVerified: true, verifiedBy: { $ne: null }, verifiedAt: { $ne: null } }).lean(),
    ]);
    const students = await User.find({ _id: { $in: [...roster.eligible] }, role: 'student' }).select('_id').lean();
    const eligible = new Set(students.map(row => String(row._id)));
    const { evidence, uniqueEmails, signedInEmailOwners } = await getEmailEvidence(identities, participants);
    const percent = NEW_ATTENDANCE_PERCENT;
    if (!cls.zoomMeetingId || !cls.zoomMeetingUuid) throw new ZoomApiError('Missing Zoom identifiers', 409);
    const { seconds: durationSeconds, hostId, startTime, endTime } =
      await getZoomPastDetails(cls.zoomMeetingId, cls.zoomMeetingUuid);
    if (!occurrenceMatchesClass(cls, startTime)) {
      await finish('review', 'occurrence_time_mismatch');
      return false;
    }
    cls.zoomActualDurationSeconds = durationSeconds;
    const matched = matchZoomParticipants(participants, eligible, registrations, evidence, uniqueEmails,
      { durationSeconds, percent, hostId, signedInEmailOwners });
    const priorLegacyAbsences = cls.zoomAttendancePreviouslyCompleted ? new Set(
      (await Attendance.find({ liveClass: cls._id, status: 'absent', attendanceSource: { $ne: 'recorded' } })
        .select('student').lean()).map(row => String(row.student)).filter(student => roster.dated.has(student))
    ) : new Set<string>();
    // Host-only and entirely anonymous reports cannot establish roster absences.
    const absenceAllowed = matched.possibleSeconds.size > 0 && !matched.incompleteDurations &&
      +now >= Date.parse(endTime) + reportSettlementMs;
    for (const student of eligible) {
      if (priorLegacyAbsences.has(student)) continue;
      const present = matched.present.has(student);
      const possibleSeconds = (matched.possibleSeconds.get(student) ?? 0) + matched.unmatchedSeconds;
      const absent = absenceAllowed && (roster.confirmed.has(student) || matched.possibleSeconds.has(student)) &&
        Number.isFinite(durationSeconds) && durationSeconds > 0 &&
        !meetsAttendanceThreshold(possibleSeconds, durationSeconds, percent);
      if (!present && !absent) continue;
      ownsLease.zoomAttendanceLeaseUntil.$gt = new Date();
      if (!await LiveClass.exists({ ...ownsLease, zoomMeetingUuid: cls.zoomMeetingUuid })) return false;
      if (present) await creditPresence(cls, student);
      else await creditAbsence(cls, student, now);
      onVerified?.(student);
    }

    const attendance = await Attendance.find({ liveClass: cls._id,
      $or: [{ isManualOverride: true }, { attendanceSource: { $in: ['manual', 'live'] } }, { zoomVerifiedAbsentAt: { $exists: true } }],
    }).select('student').lean();
    const resolved = new Set([...priorLegacyAbsences, ...attendance.map(row => String(row.student))]);
    const learnerReview = [...eligible].filter(student => !resolved.has(student)).map(student => ({
      student, possibleSeconds: (matched.possibleSeconds.get(student) ?? 0) + matched.unmatchedSeconds,
      reason: matched.learnerReasons.get(student) ??
        (matched.incompleteDurations ? 'incomplete_participant_durations' :
          matched.unmatchedSeconds ? 'unidentified_participant_activity' :
            roster.confirmed.has(student) ? 'participant_report_not_settled' : 'class_time_enrollment_unverified'),
    }));
    const unresolved = learnerReview.length;
    const completed = unresolved === 0;
    const age = +now - attendanceCompletionTime(cls);
    const delay = age < 60 * 60_000 ? reportSettlementMs : age < 24 * 3600_000 ? 6 * 3600_000 : 0;
    const result = await finish(completed ? 'completed' : 'review',
      completed ? undefined : 'student_attendance_requires_review', matched.review, unresolved, delay, learnerReview);
    return completed && result.modifiedCount === 1;
  } catch (error) {
    const reason = error instanceof ZoomApiError ? `zoom_http_${error.status}` :
      error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name) ? 'zoom_timeout' : 'sync_request_failed';
    const delay = Math.min(6 * 60, 15 * 2 ** ((claimed.zoomAttendanceReportAttempts ?? 1) - 1)) * 60_000;
    if (reason === 'sync_request_failed') {
      console.error('[Zoom Attendance] Worker failure', id, error instanceof Error ? error.name : 'UnknownError');
    }
    // Zoom can return incomplete start/end times while the past meeting report settles.
    const temporary = !(error instanceof ZoomApiError) || [404, 408, 409, 429].includes(error.status) || error.status >= 500;
    await finish('failed', reason, undefined, undefined, temporary ? Math.max(delay,
      error instanceof ZoomApiError ? error.retryAfterMs ?? 0 : 0) : 0);
    return false;
  }
};

// Older workers could close a class before all currently eligible learners had a live result.
const inspectPreviouslyCompletedClasses = async (now: Date) => {
  const classes = await LiveClass.find({
    status: 'ended', zoomAttendanceSyncStatus: 'completed', zoomAttendanceFinalizedAt: null,
    scheduledAt: { $lte: now }, $or: [{ endedAt: null }, { endedAt: { $lte: now } }],
  }).sort({ endedAt: 1, _id: 1 }).limit(25);
  for (const cls of classes) {
    try {
      const roster = await loadAttendanceRoster(cls);
      const [students, attendance] = await Promise.all([
        User.find({ _id: { $in: [...roster.eligible] }, role: 'student' }).select('_id').lean(),
        Attendance.find({ liveClass: cls._id }).lean(),
      ]);
      const resolved = new Set(attendance.filter(row =>
        confirmedLiveAttendance(row, roster.dated.has(String(row.student)))).map(row => String(row.student)));
      const unresolved = students.filter(student => !resolved.has(String(student._id))).length;
      await LiveClass.updateOne({ _id: cls._id, zoomAttendanceSyncStatus: 'completed', zoomAttendanceFinalizedAt: null }, {
        $set: unresolved === 0 ? { zoomAttendanceFinalizedAt: now } : {
          zoomAttendancePreviouslyCompleted: true, zoomAttendanceSyncStatus: 'pending', zoomAttendanceNextAttemptAt: now,
          zoomAttendanceUnresolvedCount: unresolved,
        },
      });
    } catch {
      console.error('[Zoom Attendance] Unable to inspect completed class', String(cls._id));
    }
  }
};

export const syncPendingZoomAttendance = async () => {
  const now = new Date();
  await inspectPreviouslyCompletedClasses(now);
  const classes = await LiveClass.find({
    zoomAttendanceSyncStatus: { $ne: 'completed' },
    $or: [
      { status: 'ended', scheduledAt: { $lte: now }, $or: [{ endedAt: null }, { endedAt: { $lte: now } }] },
      { status: { $in: ['live', 'scheduled'] }, archivedAt: null, scheduledAt: { $lte: now },
        $or: [{ zoomMeetingId: { $type: 'string' } }, { meetingLink: /zoom\.us\//i }], $expr: { $lte: [
        { $add: [{ $ifNull: ['$startedAt', '$scheduledAt'] }, { $multiply: ['$duration', 60_000] }] }, now,
      ] } },
    ],
    $and: [availableLease(now), dueForAttendance(now)],
  }).sort({ zoomAttendanceManualRetryAt: -1, zoomAttendanceLastAttemptAt: 1, endedAt: 1, _id: 1 })
    .limit(50).select('_id');
  let completed = 0;
  const verifiedStudents = new Set<string>();
  for (let offset = 0; offset < classes.length; offset += 4) {
    await Promise.all(classes.slice(offset, offset + 4).map(async cls => {
      try {
        if (await syncZoomAttendanceForLiveClass(String(cls._id), student => verifiedStudents.add(student))) completed++;
      } catch {
        console.error('[Zoom Attendance] Unable to persist sync state for class', String(cls._id));
      }
    }));
  }
  return { checked: classes.length, completed, verifiedStudents: [...verifiedStudents] };
};
