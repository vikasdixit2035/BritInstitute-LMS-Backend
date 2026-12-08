import { randomUUID } from 'crypto';
import { config } from '../config/env';
import { ClassFeedback } from '../models/ClassFeedback.model';
import { User } from '../models/User.model';
import { SessionEmailQuota } from '../models/SessionEmailQuota.model';
import {
  sendSessionEmail,
  SESSION_EMAIL_ADDRESS,
  ResendEmailError,
} from './resend.service';

const nextDay = (now: Date): Date =>
  new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1
  ));

const reserveQuota = async (
  key: string,
  now: Date
): Promise<boolean> => {
  const day = now.toISOString().slice(0, 10);

  try {
    await SessionEmailQuota.updateOne(
      { _id: day },
      {
        $setOnInsert: {
          keys: [],
          expiresAt: new Date(
            nextDay(now).getTime() + 172800000
          ),
        },
      },
      { upsert: true }
    );
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) {
      throw error;
    }
  }

  return Boolean(
    await SessionEmailQuota.findOneAndUpdate(
      {
        _id: day,
        $or: [
          { keys: key },
          { 'keys.99': { $exists: false } },
        ],
      },
      { $addToSet: { keys: key } }
    )
  );
};

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]!));

export const processClassFeedbackEmails =
  async (): Promise<void> => {

    if (!config.resendApiKey) return;

    const now = new Date();
    const enabledAt = new Date(
      process.env.CLASS_FEEDBACK_FROM || ''
    );

    if (!Number.isFinite(enabledAt.getTime())) return;

    const eligible = {
      createdAt: { $gte: enabledAt },
      submittedAt: { $exists: false },
      emailSentAt: { $exists: false },
      emailFailedAt: { $exists: false },
      $and: [
        {
          $or: [
            { emailNextAttemptAt: { $exists: false } },
            { emailNextAttemptAt: { $lte: now } },
          ],
        },
        {
          $or: [
            { emailLockedUntil: { $exists: false } },
            { emailLockedUntil: { $lte: now } },
          ],
        },
      ],
    };

    const pending = await ClassFeedback
      .find(eligible)
      .sort({ createdAt: 1 })
      .select('_id')
      .limit(20);

    for (const item of pending) {
      const token = randomUUID();

      const feedback = await ClassFeedback.findOneAndUpdate(
        { _id: item._id, ...eligible },
        {
          $set: {
            emailLockToken: token,
            emailLockedUntil: new Date(Date.now() + 120000),
          },
        },
        { new: true }
      );

      if (!feedback) continue;

      const filter = {
        _id: feedback._id,
        emailLockToken: token,
      };

      const update = async (
        fields: Record<string, unknown>
      ) => {
        await ClassFeedback.updateOne(filter, {
          $set: fields,
          $unset: {
            emailLockToken: 1,
            emailLockedUntil: 1,
          },
        });
      };

      try {
        if (
          feedback.emailFirstAttemptAt &&
          Date.now() -
            feedback.emailFirstAttemptAt.getTime() >=
            23 * 60 * 60 * 1000
        ) {
          await update({
            emailFailedAt: new Date(),
            emailLastError: 'Retry window expired',
          });
          continue;
        }

        const student = await User.findOne({
          _id: feedback.student,
          role: 'student',
          isActive: true,
        }).select('name email');

        const email = student?.email?.trim();

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          await update({
            emailNextAttemptAt: new Date(Date.now() + 3600000),
            emailLastError: 'Valid student email unavailable',
          });
          continue;
        }

        const key = `class-feedback/${feedback._id}`;

        if (!await reserveQuota(key, new Date())) {
          await update({
            emailNextAttemptAt: nextDay(new Date()),
            emailLastError: 'Daily email quota reached',
          });
          continue;
        }

        const stillPending = await ClassFeedback.exists({
          ...filter,
          submittedAt: { $exists: false },
        });

        if (!stillPending) {
          await update({});
          continue;
        }

        const lines = [
          `Hello ${student?.name || 'Learner'},`,
          'Your class has been completed.',
          `Class: ${feedback.classNumber || ''}`,
          `Topic: ${feedback.topic}`,
          'Please share your feedback about the class and your teacher.',
          'Your feedback helps us improve your learning experience.',
          `Login to your LMS: ${config.frontendUrl}`,
          'Regards,',
          'Brit Institute',
        ];

        await ClassFeedback.updateOne(filter, {
          $set: {
            emailFirstAttemptAt:
              feedback.emailFirstAttemptAt || new Date(),
          },
        });

        const providerId = await sendSessionEmail(
          {
            from: `Brit Institute <${SESSION_EMAIL_ADDRESS}>`,
            to: [email],
            reply_to: SESSION_EMAIL_ADDRESS,
            subject: 'Brit Institute | Class & Teacher Feedback',
            text: lines.join('\n\n'),
            html: lines
              .map(line => `<p>${escapeHtml(line)}</p>`)
              .join(''),
          },
          key
        );

        await update({
          emailSentAt: new Date(),
          emailProviderId: providerId,
          emailLastError: '',
        });

        console.log(
          `[Class Feedback] Email sent: ${feedback._id}`
        );

      } catch (error) {
        const delay = error instanceof ResendEmailError
          ? Math.max(error.retryAfterSeconds * 1000, 60000)
          : 300000;

        await update({
          emailNextAttemptAt: new Date(Date.now() + delay),
          emailLastError: 'Email delivery failed; retry queued',
        });

        console.error(
          `[Class Feedback] Email failed: ${feedback._id}`
        );
      }
    }
  };
