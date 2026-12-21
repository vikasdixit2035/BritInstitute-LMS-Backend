import { ILiveClass, LiveClass } from '../models/LiveClass.model';
import { getZoomPastParticipants, getZoomPastDetails, listZoomPastOccurrences, ZoomPastOccurrence } from './zoom.service';

const earlyAllowance = 30 * 60_000;
const lateAllowance = 2 * 60 * 60_000;

export const occurrenceMatchesClass = (
  cls: Pick<ILiveClass, 'scheduledAt' | 'startedAt' | 'duration'>,
  startTime: string
): boolean => {
  const start = Date.parse(startTime);
  const anchor = +(cls.startedAt ?? cls.scheduledAt);
  return start >= anchor - earlyAllowance &&
    start <= anchor + lateAllowance + cls.duration * 60_000 &&
    start <= Date.now();
};

export const matchZoomOccurrence = (
  cls: Pick<ILiveClass, 'scheduledAt' | 'startedAt' | 'duration'>,
  occurrences: ZoomPastOccurrence[]
): ZoomPastOccurrence | undefined => {
  const matching = new Map(occurrences
    .filter(item => item?.uuid?.trim() && occurrenceMatchesClass(cls, item.start_time))
    .map(item => [item.uuid, item]));
  return matching.size === 1 ? matching.values().next().value : undefined;
};

const occurrenceCandidates = async (meetingId: string, occurrence: ZoomPastOccurrence) => {
  const classes = await LiveClass.find({
    zoomMeetingId: meetingId,
    status: { $ne: 'cancelled' },
    $or: [{ archivedAt: { $exists: false } }, { status: 'ended' }],
  });
  return classes.filter(cls => occurrenceMatchesClass(cls, occurrence.start_time));
};

export const reconcileZoomOccurrence = async (
  meetingId: string, occurrence: ZoomPastOccurrence, endTime?: string,
  expectedClassId?: string, leaseToken?: string, rejectedUuid?: string
) => {
  const candidates = await occurrenceCandidates(meetingId, occurrence);
  const exact = candidates.filter(candidate => candidate.zoomOccurrenceVerifiedAt && candidate.zoomMeetingUuid === occurrence.uuid);
  const unique = exact.length ? exact : candidates;
  if (unique.length !== 1) return null;
  const cls = unique[0];
  if (+cls.scheduledAt > Date.now()) return null;
  if (expectedClassId && String(cls._id) !== expectedClassId) return null;
  if ((cls.zoomOccurrenceVerifiedAt || cls.zoomAttendanceSyncStatus === 'completed') &&
      cls.zoomMeetingUuid && cls.zoomMeetingUuid !== occurrence.uuid &&
      !(leaseToken && cls.zoomMeetingUuid === rejectedUuid && cls.zoomAttendanceSyncStatus !== 'completed')) return null;
  if (cls.zoomOccurrenceVerifiedAt && cls.zoomMeetingUuid === occurrence.uuid && cls.status === 'ended') return cls;

  const startedAt = new Date(occurrence.start_time);
  const endedAt = endTime ? new Date(endTime) :
    new Date(Math.min(Date.now(), +startedAt + cls.duration * 60_000));
  if (+endedAt < +startedAt || +endedAt > Date.now() + 300_000 || !Number.isFinite(+endedAt)) return null;

  return LiveClass.findOneAndUpdate(
    {
      _id: cls._id,
      zoomMeetingId: meetingId,
      zoomMeetingUuid: cls.zoomMeetingUuid ?? null,
      status: cls.status,
      updatedAt: cls.updatedAt,
      ...(leaseToken ? { zoomAttendanceLeaseToken: leaseToken, zoomAttendanceLeaseUntil: { $gt: new Date() } } : {}),
    },
    {
      $set: {
        zoomMeetingUuid: occurrence.uuid,
        zoomOccurrenceVerifiedAt: new Date(),
        status: 'ended',
        startedAt,
        endedAt: endTime || !cls.endedAt || +cls.endedAt < +startedAt ? endedAt : cls.endedAt,
        ...(leaseToken && endTime ? { zoomActualDurationSeconds: (+endedAt - +startedAt) / 1000 } : {}),
        ...(leaseToken || cls.zoomAttendanceSyncStatus === 'completed' ? {} : {
          zoomAttendanceSyncStatus: 'pending',
          zoomAttendanceFinalizedAt: null,
          zoomAttendanceNextAttemptAt: new Date(),
        }),
      },
    },
    { new: true }
  );
};

const meetingIdFromLink = (link: string) => {
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:' || !/(^|\.)zoom\.us$/i.test(url.hostname)) return undefined;
    return url.pathname.match(/^\/(?:j|s)\/(\d+)(?:\/|$)/)?.[1];
  } catch {
    return undefined;
  }
};

export const recoverZoomOccurrence = async (cls: ILiveClass, leaseToken: string, rejectedUuid?: string) => {
  const linkedId = meetingIdFromLink(cls.meetingLink);
  // A conflicting shared link must never redirect recovery to a different meeting.
  if (cls.zoomMeetingId && linkedId && cls.zoomMeetingId !== linkedId) return null;
  const meetingId = cls.zoomMeetingId || linkedId;
  if (!meetingId) return null;
  const instances = await listZoomPastOccurrences(meetingId, true);
  const matches = instances.filter(item => item?.uuid && occurrenceMatchesClass(cls, item.start_time));
  // The creation UUID may be a host test or a restart. Never choose by length or proximity.
  const distinct = [...new Map(matches.map(item => [item.uuid, item])).values()];
  let occurrence = matchZoomOccurrence(cls, distinct);
  if (!occurrence && distinct.length === 2 && cls.status === 'ended') {
    const attended: ZoomPastOccurrence[] = [];
    for (const item of distinct) {
      const details = await getZoomPastDetails(meetingId, item.uuid, new Date(item.start_time));
      const rows = await getZoomPastParticipants(item.uuid, true);
      if (!details.hostId || !rows.length) return null;
      if (rows.every(row => row?.id === details.hostId)) continue;
      if (!rows.some(row => row?.status !== 'in_waiting_room' && row?.id !== details.hostId &&
          Number(row?.duration) > 0)) return null;
      attended.push(item);
    }
    occurrence = matchZoomOccurrence(cls, attended);
  }
  if (!occurrence || occurrence.uuid === rejectedUuid) return null;
  const conflicts = await LiveClass.exists({ _id: { $ne: cls._id }, zoomMeetingUuid: occurrence.uuid,
    zoomOccurrenceVerifiedAt: { $exists: true } });
  if (conflicts) return null;
  const start = new Date(occurrence.start_time);
  const { seconds } = await getZoomPastDetails(meetingId, occurrence.uuid, start);
  const end = new Date(+start + seconds * 1000);
  if (meetingId === cls.zoomMeetingId) return reconcileZoomOccurrence(
    meetingId, occurrence, end.toISOString(), String(cls._id), leaseToken, rejectedUuid
  );
  const linkedClasses = await LiveClass.find({ _id: { $ne: cls._id }, zoomMeetingId: null,
    status: { $ne: 'cancelled' }, meetingLink: /zoom\.us\//i }).select('scheduledAt startedAt duration meetingLink').lean();
  if (linkedClasses.some(other => meetingIdFromLink(other.meetingLink) === meetingId &&
      occurrenceMatchesClass(other, occurrence.start_time))) return null;
  if ((cls.zoomOccurrenceVerifiedAt && cls.zoomMeetingUuid !== rejectedUuid) ||
      (await occurrenceCandidates(meetingId, occurrence)).length) return null;
  return LiveClass.findOneAndUpdate({
    _id: cls._id, status: cls.status, updatedAt: cls.updatedAt, zoomMeetingId: cls.zoomMeetingId ?? null, zoomMeetingUuid: cls.zoomMeetingUuid ?? null,
    zoomAttendanceLeaseToken: leaseToken, zoomAttendanceLeaseUntil: { $gt: new Date() },
  }, { $set: {
    zoomMeetingId: meetingId, zoomMeetingUuid: occurrence.uuid, zoomOccurrenceVerifiedAt: new Date(),
    status: 'ended', startedAt: start,
    endedAt: end, zoomActualDurationSeconds: seconds,
  } }, { new: true });
};
