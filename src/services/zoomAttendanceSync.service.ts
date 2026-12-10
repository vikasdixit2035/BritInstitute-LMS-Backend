import { randomUUID } from 'node:crypto';

import { Attendance } from '../models/Attendance.model';
import { ILiveClass, LiveClass } from '../models/LiveClass.model';
import { User } from '../models/User.model';
import { ZoomIdentity } from '../models/ZoomIdentity.model';
import { ZoomRegistration } from '../models/ZoomRegistration.model';
import { getAttendanceRoster } from './attendanceRoster.service';
import { recoverZoomOccurrence } from './zoomOccurrence.service';
import { getZoomPastParticipants, ZoomApiError, ZoomPastParticipant } from './zoom.service';
import { meetsAttendanceThreshold } from './attendancePolicy';

const maxAttendanceAttempts = 8;
const retriableAttempts = { $or: [
  { zoomAttendancePolicyAttempts: { $exists: false } },
  { zoomAttendancePolicyAttempts: { $lt: maxAttendanceAttempts } },
] };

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
  policy?: { durationSeconds: number; percent?: number; signedInEmailOwners?: ReadonlyMap<string, string> }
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
  for (const row of participants) {
    if (!row || row.status === 'in_waiting_room' || !Number.isFinite(Number(row.duration)) || Number(row.duration) <= 0) continue;
    const name = normalizeZoomName(row.name);
    const email = normalizeZoomEmail(row.user_email);
    const registrantIds = registrationsById.get(row.registrant_id ?? '') ?? [];
    const emailIds = emails.get(email) ?? new Set<string>();
    const nameIds = names.get(name) ?? new Set<string>();
    const signedInOwner = row.id?.trim() ? policy?.signedInEmailOwners?.get(email) : undefined;
    const trusted = new Set([...emailIds, ...registrantIds, ...(signedInOwner ? [signedInOwner] : [])]);
    const student = trusted.size === 1 ? trusted.values().next().value : undefined;
    if (student && roster.has(student)) {
      const matches = matchedRows.get(student) ?? [];
      matches.push(row);
      matchedRows.set(student, matches);
      continue;
    }

    const ambiguous = trusted.size > 1 ||
      (!trusted.size && (nameIds.size > 1 || (participantsByName.get(name)?.size ?? 0) > 1));
    const reason = ambiguous ? 'ambiguous_identity' : 'unmatched_identity';
    for (const id of ambiguous ? trusted : nameIds) {
      if (roster.has(id)) learnerReasons.set(id, reason);
    }
    const label = String(row.name || 'Unknown participant').slice(0, 120);
    if (review.size < 100) review.set(JSON.stringify([label, reason]), { name: label, reason });
  }
  for (const [student, matches] of matchedRows) {
    if (!policy?.percent || meetsAttendanceThreshold(verifiedLiveSeconds(matches), policy.durationSeconds, policy.percent)) {
      present.add(student);
    } else {
      learnerReasons.set(student, 'verified_duration_below_threshold');
    }
  }
  return { present, review: [...review.values()], learnerReasons };
};

const creditPresence = async (cls: ILiveClass, student: string): Promise<void> => {
  const key = { liveClass: cls._id, student };
  try {
    await Attendance.updateOne(key, {
      $setOnInsert: { batch: cls.batch, status: 'present', attendanceSource: 'live', markedAt: new Date() },
    }, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
  }

  await Attendance.updateOne({
    ...key,
    isManualOverride: { $ne: true },
    attendanceSource: { $ne: 'manual' },
    $or: [{ status: { $ne: 'present' } }, { attendanceSource: { $ne: 'live' } }],
  }, [{ $set: {
    historicalRecordedCredit: { $or: [
      { $eq: ['$historicalRecordedCredit', true] },
      { $and: [{ $eq: ['$attendanceSource', 'recorded'] }, { $eq: ['$status', 'present'] }] },
    ] },
    status: 'present', attendanceSource: 'live', markedAt: new Date(),
  } }]);
};

// Match only globally unique account emails; never guess from display names.
const getEmailEvidence = async (identities: VerifiedIdentity[], participants: ZoomPastParticipant[], eligible: Set<string>) => {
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
    if (accountOwners.size === 1 && owner && eligible.has(owner) &&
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
    status: { $in: ['live', 'ended'] },
    zoomAttendanceSyncStatus: { $ne: 'completed' },
    $and: [
      retriableAttempts,
      { $or: [{ zoomAttendanceLeaseUntil: { $exists: false } }, { zoomAttendanceLeaseUntil: { $lte: now } }] },
      { $or: [{ zoomAttendanceNextAttemptAt: { $exists: false } }, { zoomAttendanceNextAttemptAt: { $lte: now } }] },
    ],
  }, {
    $set: {
      zoomAttendanceSyncStatus: 'syncing',
      zoomAttendanceLastAttemptAt: now,
      zoomAttendanceLeaseToken: leaseToken,
      zoomAttendanceLeaseUntil: new Date(+now + 5 * 60_000),
    },
    $inc: { zoomAttendanceAttempts: 1, zoomAttendancePolicyAttempts: 1 },
  }, { new: true });
  if (!claimed) return false;

  const ownsLease = { _id: id, zoomAttendanceLeaseToken: leaseToken, zoomAttendanceLeaseUntil: { $gt: new Date() } };
  const finish = (status: 'completed' | 'failed' | 'review', reason?: string,
    review?: ReturnType<typeof matchZoomParticipants>['review'], unresolved?: number, reviewRetryAt?: Date,
    learnerReview?: { student: string; reason: string }[]) => {
    ownsLease.zoomAttendanceLeaseUntil.$gt = new Date();
    const attempts = claimed.zoomAttendancePolicyAttempts ?? 1;
    const retryAt = attempts >= maxAttendanceAttempts ? undefined : status === 'failed'
      ? new Date(Date.now() + Math.min(24 * 60, 15 * 2 ** (attempts - 1)) * 60_000)
      : reviewRetryAt;
    return LiveClass.updateOne(ownsLease, {
      $set: {
        zoomAttendanceSyncStatus: status,
        ...(reason ? { zoomAttendanceFailure: reason } : {}),
        ...(retryAt ? { zoomAttendanceNextAttemptAt: retryAt } : {}),
        ...(review ? { zoomAttendanceReview: review } : {}),
        ...(learnerReview ? { zoomAttendanceLearnerReview: learnerReview } : {}),
        ...(unresolved !== undefined ? { zoomAttendanceUnresolvedCount: unresolved } : {}),
      },
      $unset: {
        zoomAttendanceLeaseToken: 1,
        zoomAttendanceLeaseUntil: 1,
        ...(!reason ? { zoomAttendanceFailure: 1 } : {}),
        ...(!retryAt ? { zoomAttendanceNextAttemptAt: 1 } : {}),
      },
    });
  };

  try {
    // A completed report can be reviewed without repeatedly querying Zoom.
    const cls = claimed.zoomOccurrenceVerifiedAt && claimed.zoomMeetingUuid && claimed.status === 'ended'
      ? claimed : await recoverZoomOccurrence(claimed, leaseToken);
    if (!cls?.zoomMeetingUuid) {
      await finish(claimed.zoomMeetingId ? 'failed' : 'review',
        claimed.zoomMeetingId ? 'occurrence_unavailable_or_ambiguous' : 'missing_meeting_id');
      return false;
    }
    if (await LiveClass.exists({ _id: { $ne: cls._id }, zoomMeetingUuid: cls.zoomMeetingUuid,
      zoomOccurrenceVerifiedAt: { $exists: true } })) {
      await finish('review', 'occurrence_shared_by_multiple_classes');
      return false;
    }

    const participants = await getZoomPastParticipants(cls.zoomMeetingUuid);
    if (!participants.length) {
      await finish('failed', 'empty_participant_report');
      return false;
    }

    const [roster, registrations, identities] = await Promise.all([
      getAttendanceRoster(cls),
      ZoomRegistration.find({ liveClass: cls._id, zoomMeetingId: cls.zoomMeetingId, zoomRegistrantId: { $not: /^pending:/ } }).lean(),
      ZoomIdentity.find({ batch: cls.batch, isVerified: true, verifiedBy: { $ne: null }, verifiedAt: { $ne: null } }).lean(),
    ]);
    const students = await User.find({ _id: { $in: [...roster] }, role: 'student' }).select('_id').lean();
    const eligible = new Set(students.map(row => String(row._id)));
    const { evidence, uniqueEmails, signedInEmailOwners } = await getEmailEvidence(identities, participants, eligible);
    const matched = matchZoomParticipants(participants, eligible, registrations, evidence, uniqueEmails,
      { durationSeconds: cls.duration * 60, percent: cls.attendanceThresholdPercent, signedInEmailOwners });

    for (const student of matched.present) {
      ownsLease.zoomAttendanceLeaseUntil.$gt = new Date();
      if (!await LiveClass.exists({ ...ownsLease, zoomMeetingUuid: cls.zoomMeetingUuid })) return false;
      await creditPresence(cls, student);
      onVerified?.(student);
    }

    const confirmed = await Attendance.find({
      liveClass: cls._id,
      $or: [{ isManualOverride: true }, { attendanceSource: 'manual' }, { status: 'present', attendanceSource: 'live' }],
    }).select('student').lean();
    const resolved = new Set(confirmed.map(row => String(row.student)));
    const learnerReview = [...eligible].filter(student => !resolved.has(student)).map(student => ({
      student, reason: matched.learnerReasons.get(student) ?? 'no_verified_participant_match',
    }));
    const unresolved = learnerReview.length;
    const completed = unresolved === 0 && eligible.size > 0;
    const retryAt = !completed ? new Date(Date.now() +
      (cls.endedAt && Date.now() - +cls.endedAt < 60 * 60_000 ? 15 : 360) * 60_000) : undefined;
    const result = await finish(completed ? 'completed' : 'review',
      completed ? undefined : 'student_attendance_requires_review', matched.review, unresolved, retryAt, learnerReview);
    return completed && result.modifiedCount === 1;
  } catch (error) {
    const reason = error instanceof ZoomApiError ? `zoom_http_${error.status}` :
      error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name) ? 'zoom_timeout' : 'sync_request_failed';
    await finish('failed', reason);
    return false;
  }
};

export const syncPendingZoomAttendance = async () => {
  const now = new Date();
  const classes = await LiveClass.find({
    zoomMeetingId: { $type: 'string', $ne: '' },
    $or: [
      { status: 'ended' },
      {
        status: 'live',
        $or: [{ startedAt: { $lte: new Date(+now - 15 * 60_000) } }, { startedAt: null }],
        $expr: { $lte: [{ $add: ['$scheduledAt', { $multiply: ['$duration', 60_000] }] }, now] },
      },
    ],
    $and: [
      retriableAttempts,
      { $or: [{ zoomAttendanceSyncStatus: { $nin: ['completed', 'review'] } },
        { zoomAttendanceSyncStatus: 'review', zoomAttendanceNextAttemptAt: { $lte: now } },
        { zoomAttendanceSyncStatus: 'review', zoomAttendancePolicyAttempts: { $exists: false } }] },
      { $or: [{ zoomAttendanceLeaseUntil: { $exists: false } }, { zoomAttendanceLeaseUntil: { $lte: now } }] },
      { $or: [{ zoomAttendanceNextAttemptAt: { $exists: false } }, { zoomAttendanceNextAttemptAt: { $lte: now } }] },
    ],
  }).sort({ zoomAttendanceNextAttemptAt: 1, zoomAttendanceLastAttemptAt: 1 }).limit(20).select('_id');
  let completed = 0;
  const verifiedStudents = new Set<string>();
  for (const cls of classes) {
    try {
      if (await syncZoomAttendanceForLiveClass(String(cls._id), student => verifiedStudents.add(student))) completed++;
    } catch {
      console.error('[Zoom Attendance] Unable to persist sync state for class', String(cls._id));
    }
  }
  return { checked: classes.length, completed, verifiedStudents: [...verifiedStudents] };
};
