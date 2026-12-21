
import cron from 'node-cron';
import { refreshLearnersEngagement } from '../services/learnerEngagement.service';

import { config, hasZoomApiCredentials } from '../config/env';
import { prepareScheduledRegistration } from '../services/zoomRegistration.service';
import { LiveClass } from '../models/LiveClass.model';

import {
  autoMarkAbsent,
} from '../controllers/liveClass.controller';

import {
  syncPendingZoomRecordings,
} from '../services/recordedLectureSync.service';

import {
  syncPendingZoomAttendance,
} from '../services/zoomAttendanceSync.service';

let running = false;

export const startAttendanceJob = (): void => {

  cron.schedule('*/5 * * * *', async () => {

    if (running) return;

    running = true;

    try {

      const now = Date.now();

      const classes = await LiveClass.find({
        status: 'scheduled',
        archivedAt: { $exists: false },
      }).select('_id scheduledAt duration');

      for (const cls of classes) {

        const scheduledEnd =
          cls.scheduledAt.getTime() +
          cls.duration * 60 * 1000;

        if (now <= scheduledEnd) continue;

        try {

          await autoMarkAbsent(String(cls._id));

        } catch (error) {

          console.error(
            `Attendance expiry failed for ${cls._id}`,
            error
          );

        }
      }

      if (!hasZoomApiCredentials()) return;

      // Automatic Zoom attendance recovery
      try {

        const result =
          await syncPendingZoomAttendance();

        if (result.verifiedStudents?.length) await refreshLearnersEngagement(result.verifiedStudents);

        if (result.checked > 0) {

          console.log(
            `Zoom attendance checked: ${result.checked}, ` +
            `completed: ${result.completed}`
          );

        }

      } catch (error) {

        console.error(
          'Zoom attendance sync failed',
          error
        );

      }

      // Use the existing worker, never a learner request, to upgrade managed future meetings.
      if (config.zoom.registrationEnabled) {
        const upcoming = await LiveClass.find({
          status: 'scheduled', archivedAt: null, startedAt: null, scheduledAt: { $gt: new Date() },
          zoomRegistrationEnabled: { $ne: true }, zoomStartUrl: { $type: 'string' },
          zoomMeetingId: { $type: 'string' }, zoomMeetingUuid: { $type: 'string' },
          $or: [{ zoomRegistrationAttempts: null }, { zoomRegistrationAttempts: { $lt: 3 } }],
        }).sort({ scheduledAt: 1 }).limit(5).exec().catch(() => {
          console.error('[Zoom Attendance] Unable to inspect upcoming registration settings');
          return [];
        });
        for (const cls of upcoming) {
          try {
            const claim = await LiveClass.updateOne({ _id: cls._id, updatedAt: cls.updatedAt,
              status: 'scheduled', zoomRegistrationEnabled: { $ne: true } }, { $inc: { zoomRegistrationAttempts: 1 } });
            if (claim.modifiedCount) await prepareScheduledRegistration(cls);
          } catch {
            console.error('[Zoom Attendance] Upcoming class registration could not be verified', String(cls._id));
          }
        }
      }

      // Existing Zoom recording sync
      try {

        const result =
          await syncPendingZoomRecordings();

        if (result.checked > 0) {

          console.log(
            `Zoom recordings checked: ${result.checked}, ` +
            `imported: ${result.imported}`
          );

        }

      } catch (error) {

        console.error(
          'Zoom recording sync failed',
          error
        );

      }

    } finally {

      running = false;

    }

  });

  console.log('Attendance job started');
};
