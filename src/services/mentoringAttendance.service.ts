import { config, hasZoomApiCredentials } from '../config/env';
import { Booking, IBooking } from '../models/Booking.model';
import { MentoringAttendanceAttempt, MentoringAttendanceEvidence } from '../models/LearnerEngagement.model';
import { User } from '../models/User.model';
import { getZoomPastParticipants, listZoomPastOccurrences, ZoomPastParticipant } from './zoom.service';
import { normalizeZoomEmail } from './zoomAttendanceSync.service';

const hour = 3_600_000;
const lookback = 7 * 24 * hour;

export function verifiedMentoringJoin(
  rows: ZoomPastParticipant[], email: string, startedAt: Date, latestJoin: Date,
): Date | undefined {
  if (!email) return undefined;
  const signedIn = rows.filter(row => row?.id?.trim() && normalizeZoomEmail(row.user_email) === email);
  const accountIds = new Set(signedIn.map(row => row.id));
  if (accountIds.size !== 1 || rows.some(row => row && accountIds.has(row.id) &&
    normalizeZoomEmail(row.user_email) && normalizeZoomEmail(row.user_email) !== email)) return undefined;
  return signedIn.map(row => ({ row, joined: new Date(row.join_time ?? '') }))
    .filter(({ row, joined }) => row.status !== 'in_waiting_room' && Number.isFinite(row.duration) &&
      row.duration! > 0 && joined >= startedAt && joined <= latestJoin)
    .map(({ joined }) => joined).sort((a, b) => +a - +b)[0];
}

export async function reconcileMentoringAttendance(now = new Date()) {
  const from = config.zoomMentoringAttendanceFrom;
  const cutoff = from ? new Date(from) : undefined;
  if (!hasZoomApiCredentials() || !cutoff || !Number.isFinite(+cutoff) || cutoff.toISOString() !== from) return;
  const candidates = await Booking.aggregate<Pick<IBooking, '_id' | 'student' | 'dateTime' | 'duration' | 'zoomMeetingId'>>([
    { $match: { status: 'completed', zoomMeetingId: { $type: 'string', $ne: '' },
      dateTime: { $gte: new Date(Math.max(+cutoff, +now - lookback)), $lte: now } } },
    { $sort: { dateTime: 1, _id: 1 } },
    { $lookup: { from: MentoringAttendanceEvidence.collection.name, localField: '_id', foreignField: '_id', as: 'evidence' } },
    { $match: { 'evidence.0': { $exists: false } } },
    { $lookup: { from: MentoringAttendanceAttempt.collection.name, localField: '_id', foreignField: '_id', as: 'attempt' } },
    { $match: { 'attempt.retryAt': { $not: { $gt: now } } } },
    { $limit: 25 },
    { $project: { student: 1, dateTime: 1, duration: 1, zoomMeetingId: 1 } },
  ]);

  for (const booking of candidates) {
    try {
      // The booking ID is the lease and evidence key. Concurrent workers cannot create a second claim.
      await MentoringAttendanceAttempt.updateOne({ _id: booking._id, retryAt: { $lte: now } }, {
        $set: { retryAt: new Date(+now + 6 * hour), expiresAt: new Date(+booking.dateTime + lookback + hour) },
      }, { upsert: true });
      const meetingId = booking.zoomMeetingId!;
      if (await Booking.countDocuments({ zoomMeetingId: meetingId }) !== 1) continue;
      const student = await User.findOne({ _id: booking.student, role: 'student' }).select('email').lean();
      const email = normalizeZoomEmail(student?.email);
      if (!email || await User.countDocuments({ email }).collation({ locale: 'en', strength: 2 }) !== 1) continue;
      const start = +booking.dateTime;
      const occurrences = new Map((await listZoomPastOccurrences(meetingId))
        .filter(row => row?.uuid?.trim() && Date.parse(row.start_time) >= start - 15 * 60_000 &&
          Date.parse(row.start_time) <= Math.min(+now, start + 30 * 60_000))
        .map(row => [row.uuid, row]));
      if (occurrences.size !== 1) continue;
      const occurrence = [...occurrences.values()][0];
      const attendedAt = verifiedMentoringJoin(await getZoomPastParticipants(occurrence.uuid), email,
        new Date(occurrence.start_time), new Date(Math.min(+now, start + (booking.duration + 30) * 60_000)));
      if (!attendedAt) continue;
      await MentoringAttendanceEvidence.updateOne({ _id: booking._id }, { $setOnInsert: {
        student: booking.student, attendedAt, source: 'zoom', zoomOccurrence: occurrence.uuid,
      } }, { upsert: true });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) console.error('Unable to reconcile mentoring attendance; will retry');
    }
  }
}
