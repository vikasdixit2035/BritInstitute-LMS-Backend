import { processClassFeedbackEmails } from '../services/classFeedbackEmail.service';
import cron from 'node-cron';
import { LiveClass } from '../models/LiveClass.model';
import { generateClassFeedback } from '../services/classFeedback.service';

let running = false;

export const startClassFeedbackJob = (): void => {
  cron.schedule('* * * * *', async () => {
    if (running) return;

    const enabledAt = new Date(
      process.env.CLASS_FEEDBACK_FROM || ''
    );

    if (!Number.isFinite(enabledAt.getTime())) return;

    running = true;

    try {
      const classes = await LiveClass.find({
        status: 'ended',
        startedAt: {
          $exists: true,
          $ne: null,
        },
        endedAt: {
          $gte: enabledAt,
          $lte: new Date(),
        },
      }).select('_id');

      for (const cls of classes) {
        try {
          await generateClassFeedback(String(cls._id));
        } catch (error) {
          console.error(
            `[Class Feedback] Failed for ${cls._id}`,
            error
          );
        }
      }
    } catch (error) {
      console.error('[Class Feedback] Job failed', error);
    } finally {
      try {
        await processClassFeedbackEmails();
      } catch (error) {
        console.error('[Class Feedback] Email job failed', error);
      }
      running = false;
    }
  });

  console.log('Class feedback job started');
};
