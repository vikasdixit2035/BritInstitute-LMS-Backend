import { randomUUID } from 'node:crypto';

import { config } from '../config/env';
import { ILiveClass, LiveClass } from '../models/LiveClass.model';
import { ZoomRegistration } from '../models/ZoomRegistration.model';
import { User } from '../models/User.model';
import { normalizeZoomEmail } from './zoomAttendanceSync.service';
import { ensureScheduledZoomRegistration, registerZoomMeetingStudent, ZoomApiError } from './zoom.service';

export const prepareScheduledRegistration = async (cls: ILiveClass) => {
  if (!config.zoom.registrationEnabled || cls.zoomRegistrationEnabled || cls.status !== 'scheduled' ||
      cls.archivedAt || cls.startedAt || +cls.scheduledAt <= Date.now() || !cls.zoomStartUrl ||
      !cls.zoomMeetingId || !cls.zoomMeetingUuid) return;
  if (await LiveClass.exists({ _id: { $ne: cls._id }, zoomMeetingId: cls.zoomMeetingId })) {
    throw new ZoomApiError('Shared Zoom meeting requires review before registration', 409);
  }
  await ensureScheduledZoomRegistration(cls.zoomMeetingId, cls.zoomMeetingUuid, cls.scheduledAt);
  const saved = await LiveClass.updateOne({
    _id: cls._id, status: 'scheduled', archivedAt: null, startedAt: null,
    scheduledAt: cls.scheduledAt, zoomMeetingId: cls.zoomMeetingId, zoomMeetingUuid: cls.zoomMeetingUuid,
  }, { $set: { zoomRegistrationEnabled: true } });
  if (!saved.matchedCount) throw new ZoomApiError('Class changed during registration. Reload and retry.', 409);
  cls.zoomRegistrationEnabled = true;
};

export const getStudentZoomLink = async (
  cls: ILiveClass, student: { _id: unknown; email?: string; name: string }
): Promise<string> => {
  // A student may arrive before the five-minute worker has upgraded an older class.
  if (!cls.zoomRegistrationEnabled && config.zoom.registrationEnabled && cls.status === 'scheduled' &&
      +cls.scheduledAt > Date.now() && cls.zoomStartUrl) {
    await prepareScheduledRegistration(cls);
    if (!cls.zoomRegistrationEnabled) {
      throw new ZoomApiError('Personal registration is not ready for this class. Please retry shortly.', 409);
    }
  }
  if (!cls.zoomRegistrationEnabled) return cls.meetingLink;
  if (!cls.zoomMeetingId) throw new ZoomApiError('Zoom student registration is unavailable for this class', 409);
  const key = { liveClass: cls._id, student: String(student._id), zoomMeetingId: cls.zoomMeetingId };
  const existing = await ZoomRegistration.findOne(key).select('+joinUrl');
  if (existing?.joinUrl) return existing.joinUrl;

  const email = normalizeZoomEmail(student.email);
  if (!email || await User.countDocuments({ role: 'student', email }) !== 1) {
    throw new ZoomApiError('A unique student email is required to join this Zoom meeting', 409);
  }
  if (!config.zoom.accountId || !config.zoom.clientId || !config.zoom.clientSecret) {
    throw new ZoomApiError('Zoom student registration is unavailable', 503);
  }

  const now = new Date();
  const registrationToken = randomUUID();
  try {
    await ZoomRegistration.updateOne({
      ...key,
      joinUrl: { $in: [null, ''] },
      $or: [{ registrationLeaseUntil: { $exists: false } }, { registrationLeaseUntil: { $lte: now } }],
    }, {
      $setOnInsert: { zoomRegistrantId: `pending:${registrationToken}` },
      $set: { registrationToken, registrationLeaseUntil: new Date(+now + 60_000) },
    }, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    const winner = await ZoomRegistration.findOne(key).select('+joinUrl');
    if (winner?.joinUrl) return winner.joinUrl;
    throw new ZoomApiError('Zoom registration is already in progress. Try joining again shortly.', 409);
  }

  try {
    const [firstName, ...remaining] = student.name.trim().split(/\s+/);
    const result = await registerZoomMeetingStudent({
      meetingId: key.zoomMeetingId, email, firstName, lastName: remaining.join(' ') || 'Student',
    });
    const saved = await ZoomRegistration.updateOne({ ...key, registrationToken }, {
      $set: { joinUrl: result.join_url, zoomRegistrantId: result.registrant_id },
      $unset: { registrationLeaseUntil: 1, registrationToken: 1 },
    });
    if (saved.modifiedCount !== 1) throw new ZoomApiError('Registration changed. Try joining again shortly.', 409);
    return result.join_url;
  } catch (error) {
    await ZoomRegistration.updateOne({ ...key, registrationToken }, {
      $unset: { registrationLeaseUntil: 1, registrationToken: 1 },
    });
    throw error;
  }
};
