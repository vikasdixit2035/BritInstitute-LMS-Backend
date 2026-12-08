import { randomUUID } from 'node:crypto';

import { Attendance } from '../models/Attendance.model';
import { ILiveClass, LiveClass } from '../models/LiveClass.model';
import { User } from '../models/User.model';
import { ZoomIdentity } from '../models/ZoomIdentity.model';
import { ZoomRegistration } from '../models/ZoomRegistration.model';
import { getAttendanceRoster } from './attendanceRoster.service';
import { recoverZoomOccurrence } from './zoomOccurrence.service';
import { getZoomPastParticipants, ZoomApiError, ZoomPastParticipant } from './zoom.service';

export const normalizeZoomName = (value?: string): string =>
  String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export const normalizeZoomEmail = (value?: string): string =>
  String(value ?? '').trim().toLowerCase();

type VerifiedIdentity = { student: unknown; zoomName: string; normalizedEmail?: string };
type Registration = { student: unknown; zoomRegistrantId: string };

export const matchZoomParticipants = (
  participants: ZoomPastParticipant[],
  roster: Set<string>,
  registrations: Registration[],
  identities: VerifiedIdentity[],
  uniqueEmails: Set<string>
) => {
  const registrationsById = new Map(registrations.map(row => [row.zoomRegistrantId, String(row.student)]));
  const names = new Map<string, Set<string>>();
  const emails = new Map<string, Set<string>>();
  const verifiedEmailsByStudent = new Map<string, Set<string>>();
  const add = (index: Map<string, Set<string>>, key: string, id: string) => {
    if (!key) return;
    const ids = index.get(key) ?? new Set<string>();
    ids.add(id);
    index.set(key, ids);
  };

  for (const identity of identities) {
    add(names, normalizeZoomName(identity.zoomName), String(identity.student));
    const email = normalizeZoomEmail(identity.normalizedEmail);
    if (uniqueEmails.has(email)) {
      add(emails, email, String(identity.student));
      add(verifiedEmailsByStudent, String(identity.student), email);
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
  for (const row of participants) {
    if (!row || !Number.isFinite(Number(row.duration)) || Number(row.duration) <= 0) continue;
    const name = normalizeZoomName(row.name);
    const email = normalizeZoomEmail(row.user_email);
    const registrant = row.registrant_id && registrationsById.get(row.registrant_id);
    const emailIds = emails.get(email) ?? new Set<string>();
    const nameIds = names.get(name) ?? new Set<string>();
    const trusted = new Set([...emailIds, ...(registrant ? [registrant] : [])]);
    const candidates = trusted.size ? trusted : nameIds;
    const student = candidates.size === 1 ? candidates.values().next().value : undefined;
    const conflicts = trusted.size > 1 || (student && nameIds.size === 1 && !nameIds.has(student));
    const verifiedEmails = student ? verifiedEmailsByStudent.get(student) : undefined;
    const ambiguousName = !trusted.size && (nameIds.size > 1 || (participantsByName.get(name)?.size ?? 0) > 1 ||
      (email && verifiedEmails && !verifiedEmails.has(email)));
    if (!conflicts && !ambiguousName && student && roster.has(student)) {
      present.add(student);
      continue;
    }

    const reason = conflicts || ambiguousName ? 'ambiguous_identity' : 'unmatched_identity';
    const label = String(row.name || 'Unknown participant').slice(0, 120);
    if (review.size < 100) review.set(JSON.stringify([label, reason]), { name: label, reason });
  }
  return { present, review: [...review.values()] };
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
  }, { $set: { status: 'present', attendanceSource: 'live', markedAt: new Date() } });
};

const getVerifiedEmailSet = async (identities: VerifiedIdentity[]) => {
  const emails = [...new Set(identities.map(row => normalizeZoomEmail(row.normalizedEmail)).filter(Boolean))];
  const users = await User.find({ role: 'student', email: { $in: emails } }).select('_id email').lean();
  return new Set(emails.filter(email => {
    const owners = users.filter(user => normalizeZoomEmail(user.email) === email);
    return owners.length === 0 || (owners.length === 1 && identities
      .filter(row => normalizeZoomEmail(row.normalizedEmail) === email)
      .every(row => String(row.student) === String(owners[0]._id)));
  }));
};

export const syncZoomAttendanceForLiveClass = async (id: string): Promise<boolean> => {
  const now = new Date();
  const leaseToken = randomUUID();
  const claimed = await LiveClass.findOneAndUpdate({
    _id: id,
    status: { $in: ['live', 'ended'] },
    zoomAttendanceSyncStatus: { $ne: 'completed' },
    $and: [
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
    $inc: { zoomAttendanceAttempts: 1 },
  }, { new: true });
  if (!claimed) return false;

  const ownsLease = { _id: id, zoomAttendanceLeaseToken: leaseToken, zoomAttendanceLeaseUntil: { $gt: new Date() } };
  const finish = (status: 'completed' | 'failed' | 'review', reason?: string,
    review?: ReturnType<typeof matchZoomParticipants>['review'], unresolved?: number, reviewRetryAt?: Date) => {
    ownsLease.zoomAttendanceLeaseUntil.$gt = new Date();
    return LiveClass.updateOne(ownsLease, {
      $set: {
        zoomAttendanceSyncStatus: status,
        ...(reason ? { zoomAttendanceFailure: reason } : {}),
        ...(status === 'failed' ? {
          zoomAttendanceNextAttemptAt: new Date(Date.now() +
            Math.min(24 * 60, 15 * 2 ** Math.min((claimed.zoomAttendanceAttempts ?? 1) - 1, 7)) * 60_000),
        } : {}),
        ...(reviewRetryAt ? { zoomAttendanceNextAttemptAt: reviewRetryAt } : {}),
        ...(review ? { zoomAttendanceReview: review } : {}),
        ...(unresolved !== undefined ? { zoomAttendanceUnresolvedCount: unresolved } : {}),
      },
      $unset: {
        zoomAttendanceLeaseToken: 1,
        zoomAttendanceLeaseUntil: 1,
        ...(!reason ? { zoomAttendanceFailure: 1 } : {}),
        ...(status !== 'failed' && !reviewRetryAt ? { zoomAttendanceNextAttemptAt: 1 } : {}),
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
    const matched = matchZoomParticipants(participants, eligible, registrations, identities, await getVerifiedEmailSet(identities));

    for (const student of matched.present) {
      ownsLease.zoomAttendanceLeaseUntil.$gt = new Date();
      if (!await LiveClass.exists({ ...ownsLease, zoomMeetingUuid: cls.zoomMeetingUuid })) return false;
      await creditPresence(cls, student);
    }

    const confirmed = await Attendance.find({
      liveClass: cls._id,
      $or: [{ isManualOverride: true }, { attendanceSource: 'manual' }, { status: 'present', attendanceSource: 'live' }],
    }).select('student').lean();
    const resolved = new Set(confirmed.map(row => String(row.student)));
    const unresolved = [...eligible].filter(student => !resolved.has(student)).length;
    const completed = unresolved === 0 && eligible.size > 0;
    const retryAt = !completed && cls.endedAt && Date.now() - +cls.endedAt < 60 * 60_000
      ? new Date(Date.now() + 15 * 60_000) : undefined;
    const result = await finish(completed ? 'completed' : 'review',
      completed ? undefined : 'student_attendance_requires_review', matched.review, unresolved, retryAt);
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
    $or: [
      { status: 'ended' },
      {
        status: 'live',
        $or: [{ startedAt: { $lte: new Date(+now - 15 * 60_000) } }, { startedAt: null }],
        $expr: { $lte: [{ $add: ['$scheduledAt', { $multiply: ['$duration', 60_000] }] }, now] },
      },
    ],
    $and: [
      { $or: [{ zoomAttendanceSyncStatus: { $nin: ['completed', 'review'] } },
        { zoomAttendanceSyncStatus: 'review', zoomAttendanceNextAttemptAt: { $lte: now } }] },
      { $or: [{ zoomAttendanceLeaseUntil: { $exists: false } }, { zoomAttendanceLeaseUntil: { $lte: now } }] },
      { $or: [{ zoomAttendanceNextAttemptAt: { $exists: false } }, { zoomAttendanceNextAttemptAt: { $lte: now } }] },
    ],
  }).sort({ zoomAttendanceNextAttemptAt: 1, zoomAttendanceLastAttemptAt: 1 }).limit(20).select('_id');
  let completed = 0;
  for (const cls of classes) {
    try {
      if (await syncZoomAttendanceForLiveClass(String(cls._id))) completed++;
    } catch {
      console.error('[Zoom Attendance] Unable to persist sync state for class', String(cls._id));
    }
  }
  return { checked: classes.length, completed };
};
