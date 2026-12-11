import { ILiveClass, LiveClass } from '../models/LiveClass.model';
import { listZoomPastOccurrences, ZoomApiError, ZoomPastOccurrence } from './zoom.service';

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
  if (candidates.length !== 1) return null;
  const cls = candidates[0];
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
        ...(leaseToken || cls.zoomAttendanceFinalizedAt || cls.zoomAttendanceSyncStatus === 'completed' ? {} : {
          zoomAttendanceSyncStatus: 'pending',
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
  const ids = [...new Set([cls.zoomMeetingId, linkedId].filter((id): id is string => Boolean(id)))];
  for (const meetingId of ids) {
    let instances: ZoomPastOccurrence[];
    try {
      instances = await listZoomPastOccurrences(meetingId, true);
    } catch (error) {
      if (meetingId === ids.at(-1) || !(error instanceof ZoomApiError) || error.status !== 404) throw error;
      continue;
    }
    const occurrence = matchZoomOccurrence(cls, instances);
    if (!occurrence || occurrence.uuid === rejectedUuid) continue;
    const conflicts = await LiveClass.exists({ _id: { $ne: cls._id }, zoomMeetingUuid: occurrence.uuid,
      zoomOccurrenceVerifiedAt: { $exists: true } });
    if (conflicts) return null;
    if (meetingId === cls.zoomMeetingId) return reconcileZoomOccurrence(
      meetingId, occurrence, undefined, String(cls._id), leaseToken, rejectedUuid
    );
    if ((cls.zoomOccurrenceVerifiedAt && cls.zoomMeetingUuid !== rejectedUuid) ||
        (await occurrenceCandidates(meetingId, occurrence)).length) return null;
    const start = new Date(occurrence.start_time);
    return LiveClass.findOneAndUpdate({
      _id: cls._id, zoomMeetingId: cls.zoomMeetingId ?? null, zoomMeetingUuid: cls.zoomMeetingUuid ?? null,
      zoomAttendanceLeaseToken: leaseToken, zoomAttendanceLeaseUntil: { $gt: new Date() },
    }, { $set: {
      zoomMeetingId: meetingId, zoomMeetingUuid: occurrence.uuid, zoomOccurrenceVerifiedAt: new Date(),
      status: 'ended', startedAt: start,
      endedAt: cls.endedAt && cls.endedAt >= start ? cls.endedAt : new Date(Math.min(Date.now(), +start + cls.duration * 60_000)),
    } }, { new: true });
  }
  return null;
};
