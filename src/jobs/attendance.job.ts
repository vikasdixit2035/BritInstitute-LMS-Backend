
import cron from 'node-cron';
import { refreshLearnersEngagement } from '../services/learnerEngagement.service';

import { hasZoomApiCredentials } from '../config/env';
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
