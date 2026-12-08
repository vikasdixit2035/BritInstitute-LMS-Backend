import crypto from 'crypto';
import { Request, Response } from 'express';

import { config } from '../config/env';

import { LiveClass } from '../models/LiveClass.model';
import { Booking } from '../models/Booking.model';

import {
  syncZoomRecordingForLiveClass,
} from '../services/recordedLectureSync.service';

import {
  ZoomRecordingsResponse,
} from '../services/zoom.service';

import {
  createLifecycleEmail,
  dispatchBookingEmails,
} from '../services/bookingEmail.service';

import {
  generateClassFeedback,
} from '../services/classFeedback.service';

interface ZoomWebhookBody {
  event?: string;

  payload?: {
    plainToken?: string;
    object?: ZoomRecordingsResponse;
  };
}

// Get raw request body
const getRawBody = (req: Request): Buffer => {
  if (Buffer.isBuffer(req.body)) {
    return req.body;
  }

  return Buffer.from(
    JSON.stringify(req.body || {})
  );
};

// Parse Zoom webhook body
const getBody = (
  req: Request
): ZoomWebhookBody => {
  const rawBody = getRawBody(req);

  return JSON.parse(
    rawBody.toString('utf8')
  ) as ZoomWebhookBody;
};

// Create Zoom signature
const createZoomSignature = (
  message: string
): string => {
  return crypto
    .createHmac(
      'sha256',
      config.zoom.webhookSecretToken
    )
    .update(message)
    .digest('hex');
};

// Verify Zoom webhook security
const verifyZoomWebhook = (
  req: Request
): boolean => {

  if (!config.zoom.webhookSecretToken) {
    return false;
  }

  const timestamp = String(
    req.headers['x-zm-request-timestamp'] || ''
  );

  const signature = String(
    req.headers['x-zm-signature'] || ''
  );

  if (!timestamp || !signature) {
    return false;
  }

  const ageSeconds = Math.abs(
    Date.now() / 1000 - Number(timestamp)
  );

  if (
    !Number.isFinite(ageSeconds) ||
    ageSeconds > 300
  ) {
    return false;
  }

  const message =
    `v0:${timestamp}:` +
    getRawBody(req).toString('utf8');

  const expected =
    `v0=${createZoomSignature(message)}`;

  const expectedBuffer = Buffer.from(expected);
  const signatureBuffer = Buffer.from(signature);

  if (
    expectedBuffer.length !==
    signatureBuffer.length
  ) {
    return false;
  }

  return crypto.timingSafeEqual(
    expectedBuffer,
    signatureBuffer
  );
};

// Main Zoom webhook controller
export const handleZoomWebhook = async (
  req: Request,
  res: Response
): Promise<void> => {

  try {

    const body = getBody(req);

    // =====================================
    // 1. Zoom endpoint validation
    // =====================================

    if (
      body.event === 'endpoint.url_validation'
    ) {

      const plainToken =
        body.payload?.plainToken || '';

      if (
        !plainToken ||
        !config.zoom.webhookSecretToken
      ) {
        res.status(400).json({
          success: false,
          message: 'Invalid validation request',
        });

        return;
      }

      const encryptedToken =
        createZoomSignature(plainToken);

      res.json({
        plainToken,
        encryptedToken,
      });

      return;
    }

    // =====================================
    // 2. Verify webhook signature
    // =====================================

    if (!verifyZoomWebhook(req)) {

      res.status(401).json({
        success: false,
        message: 'Invalid Zoom webhook signature',
      });

      return;
    }

    // =====================================
    // 3. Zoom meeting ended
    // =====================================

    if (body.event === 'meeting.ended') {

      const meeting = body.payload?.object;

      const meetingId = meeting?.id
        ? String(meeting.id)
        : '';

      const meetingUuid = meeting?.uuid
        ? String(meeting.uuid)
        : '';

      // -----------------------------------
      // Existing mentoring completion
      // -----------------------------------

      if (meetingId) {

        const booking = await Booking.findOne({
          zoomMeetingId: meetingId,
          status: 'accepted',
        });

        if (booking) {

          const updatedBooking =
            await Booking.findOneAndUpdate(
              {
                _id: booking._id,
                status: 'accepted',
                zoomMeetingId: meetingId,
              },
              {
                $set: {
                  status: 'completed',
                },

                $push: {
                  emailNotifications: {
                    $each: [
                      createLifecycleEmail(
                        'completion',
                        booking.dateTime
                      ),

                      createLifecycleEmail(
                        'feedback',
                        booking.dateTime
                      ),
                    ],
                  },
                },
              },
              {
                new: true,
              }
            );

          if (updatedBooking) {

            void Promise.resolve()
              .then(() =>
                dispatchBookingEmails(
                  String(updatedBooking._id)
                )
              )
              .catch((error) => {
                console.error(
                  '[Mentoring] Email dispatch failed:',
                  error
                );
              });

            console.log(
              `[Mentoring] Session completed: ${updatedBooking._id}`
            );
          }
        }
      }

      // -----------------------------------
      // NEW: Class and Teacher Feedback
      // -----------------------------------

      if (meetingId && meetingUuid) {
        const now = new Date();

        const candidates = await LiveClass.find({
          zoomMeetingId: meetingId,
          status: 'live',
          scheduledAt: { $lte: now },
          startedAt: { $exists: true, $ne: null },
          $or: [
            { zoomMeetingUuid: meetingUuid },
            { zoomMeetingUuid: { $exists: false } },
            { zoomMeetingUuid: null },
            { zoomMeetingUuid: '' },
          ],
        }).limit(2);

        if (candidates.length === 1) {
          const cls = candidates[0];

          await LiveClass.updateOne(
            {
              _id: cls._id,
              status: 'live',
              zoomMeetingId: meetingId,
              startedAt: cls.startedAt,
              $or: [
                { zoomMeetingUuid: meetingUuid },
                { zoomMeetingUuid: { $exists: false } },
                { zoomMeetingUuid: null },
                { zoomMeetingUuid: '' },
              ],
            },
            {
              $set: {
                status: 'ended',
                endedAt: now,
                zoomMeetingUuid: meetingUuid,
                zoomAttendanceSyncStatus: 'pending',
              },
            },
            { runValidators: true }
          );

          console.log(
            `[Zoom] Class completion processed: ${cls.classNumber}`
          );
        } else if (candidates.length > 1) {
          console.warn(
            `[Zoom] Ambiguous class match: ${meetingId}`
          );
        }

        const completedClass = await LiveClass.findOne({
          zoomMeetingId: meetingId,
          zoomMeetingUuid: meetingUuid,
          status: 'ended',
          startedAt: { $exists: true, $ne: null },
          endedAt: { $lte: now },
        });

        if (completedClass) {
          void generateClassFeedback(
            String(completedClass._id)
          ).catch(error => {
            console.error(
              '[Class Feedback] Generation failed:',
              error
            );
          });
        }
      }
    }

    // =====================================
    // 4. Zoom recording completed
    // =====================================

    if (body.event === 'recording.completed') {

      const recording = body.payload?.object;

      const meetingId = recording?.id
        ? String(recording.id)
        : '';

      const meetingUuid = recording?.uuid
        ? String(recording.uuid)
        : '';

      // Prevent empty MongoDB $or query
      if (
        recording &&
        (meetingId || meetingUuid)
      ) {

        const liveClass =
          await LiveClass.findOne({
            $or: [
              ...(meetingId
                ? [
                    {
                      zoomMeetingId: meetingId,
                    },
                  ]
                : []),

              ...(meetingUuid
                ? [
                    {
                      zoomMeetingUuid: meetingUuid,
                    },
                  ]
                : []),
            ],
          });

        if (liveClass) {

          await syncZoomRecordingForLiveClass(
            liveClass,
            recording
          );

        }
      }
    }

    // =====================================
    // 5. Successful webhook response
    // =====================================

    res.json({
      success: true,
    });

  } catch (err) {

    console.error(
      'Zoom webhook error:',
      err
    );

    res.status(400).json({
      success: false,
      message: 'Unable to process Zoom webhook',
    });
  }
};