import { ILiveClass, LiveClass } from '../models/LiveClass.model';
import { listZoomPastOccurrences, ZoomPastOccurrence } from './zoom.service';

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
  expectedClassId?: string, leaseToken?: string
) => {
  const candidates = await occurrenceCandidates(meetingId, occurrence);
  if (candidates.length !== 1) return null;
  const cls = candidates[0];
  if (expectedClassId && String(cls._id) !== expectedClassId) return null;
  if ((cls.zoomOccurrenceVerifiedAt || cls.zoomAttendanceSyncStatus === 'completed') &&
      cls.zoomMeetingUuid && cls.zoomMeetingUuid !== occurrence.uuid) return null;
  if (cls.zoomOccurrenceVerifiedAt && cls.zoomMeetingUuid === occurrence.uuid && cls.status === 'ended') return cls;

  const startedAt = new Date(occurrence.start_time);
  const endedAt = endTime ? new Date(endTime) : new Date();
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
        ...(leaseToken || cls.zoomAttendanceSyncStatus === 'completed' ? {} : {
          zoomAttendanceSyncStatus: 'pending',
          zoomAttendanceNextAttemptAt: new Date(),
        }),
      },
    },
    { new: true }
  );
};

export const recoverZoomOccurrence = async (cls: ILiveClass, leaseToken: string) => {
  if (!cls.zoomMeetingId) return null;
  const occurrence = matchZoomOccurrence(cls, await listZoomPastOccurrences(cls.zoomMeetingId));
  return occurrence ? reconcileZoomOccurrence(
    cls.zoomMeetingId, occurrence, undefined, String(cls._id), leaseToken
  ) : null;
};
