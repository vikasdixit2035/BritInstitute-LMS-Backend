import { randomUUID } from 'crypto';
import { buildBookingApprovalUrl } from './bookingApprovalLink';
import { Types } from 'mongoose';
import { Booking, BookingEmail, IBooking } from '../models/Booking.model';
import { User } from '../models/User.model';
import { SessionEmailQuota } from '../models/SessionEmailQuota.model';
import { config } from '../config/env';
import { ResendEmailError, sendSessionEmail, SESSION_EMAIL_ADDRESS, SessionEmailPayload } from './resend.service';

const TWO_HOURS = 2 * 60 * 60 * 1000;
const ACTIVE_STATUSES = ['pending', 'accepted'];


export const createBookingEmails = (
  sessionAt: Date,
  now = new Date(),
  remindersOnly = false
): BookingEmail[] =>
  (
    remindersOnly
      ? ['reminder'] as const
      : ['confirmation', 'reminder'] as const
  ).map(kind => ({
    _id: new Types.ObjectId(),
    kind,
    audience: 'office' as const,
    sessionAt,
    nextAttemptAt:
      kind === 'confirmation'
        ? now
        : new Date(
            Math.max(
              now.getTime(),
              sessionAt.getTime() - TWO_HOURS
            )
          ),
    state: 'pending' as const,
    attempts: 0,
    lockedUntil: new Date(0),
  }));

export const createLifecycleEmail = (
  kind: 'approval' | 'completion' | 'feedback' | 'feedbackSubmitted',
  sessionAt: Date
): BookingEmail => ({
  _id: new Types.ObjectId(),
  kind,
  audience: kind === 'completion' || kind === 'feedbackSubmitted'
    ? 'office'
    : 'learner',
  sessionAt,
  nextAttemptAt: new Date(),
  state: 'pending',
  attempts: 0,
  lockedUntil: new Date(0),
});



export const resetBookingReminders = (
  booking: IBooking
): void => {
  const [reminder] = createBookingEmails(
    booking.dateTime,
    new Date(),
    true
  );

  if (!booking.emailNotifications?.length) {
    booking.emailNotifications = [reminder];
    return;
  }

  let reminderFound = false;

  booking.emailNotifications.forEach((email, index) => {
    if (email.kind !== 'reminder') return;

    if (email.audience === 'office' && !reminderFound) {
      booking.set(
        `emailNotifications.${index}`,
        reminder
      );

      reminderFound = true;
    } else {
      booking.set(
        `emailNotifications.${index}.state`,
        'skipped'
      );
    }
  });

  if (!reminderFound) {
    booking.emailNotifications.push(reminder);
  }
};
// Replace the approval request whenever a booking returns to pending.
export const refreshBookingApprovalRequest = (booking: IBooking): void => {
  if (!booking.emailNotifications) booking.emailNotifications = [];
  booking.emailNotifications.forEach((email, index) => {
    if (email.kind === 'confirmation' && email.state === 'pending') {
      booking.set(`emailNotifications.${index}.state`, 'skipped');
    }
  });
  const [confirmation] = createBookingEmails(booking.dateTime);
  booking.emailNotifications.push(confirmation);
};

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]!));




const buildPayload = async (
  booking: IBooking,
  email: BookingEmail
): Promise<SessionEmailPayload | null> => {

  const [student, mentor, staff] = await Promise.all([
    User.findById(booking.student).select('name email'),

    User.findById(booking.mentor).select('name'),

    User.find({
      role: { $in: ['admin', 'superadmin'] },
      isActive: true,
    }).select('email'),
  ]);

  const learnerEmail = student?.email?.trim();

  const isValidEmail = (value?: string): value is string =>
    Boolean(
      value &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
    );

const staffEmails = [
  ...new Set([
    SESSION_EMAIL_ADDRESS,
    'manasvi@britinstitute.uk',
    ...staff
      .map(user => user.email?.trim().toLowerCase())
      .filter(isValidEmail),
  ]),
];
  const recipients =
    email.audience === 'learner'
      ? isValidEmail(learnerEmail)
        ? [learnerEmail]
        : []
      : staffEmails;

  if (!recipients.length) return null;

  const when = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(booking.dateTime);

  let subject = '';
  let introduction = '';

  switch (email.kind) {

    case 'confirmation':
      subject = 'New Mentoring Session Request';
      introduction =
        'A student has requested a one-to-one mentoring session. Please review the request in your LMS.';
      break;

    case 'approval':
      subject = 'Your Mentoring Session Has Been Approved';
      introduction =
        'Your mentoring session has been approved. Please join at the scheduled time.';
      break;

    case 'reminder':
      subject = 'Reminder: Upcoming Mentoring Session';
      introduction =
        'You have an upcoming one-to-one mentoring session. Please check the scheduled time below.';
      break;

    case 'completion':
      subject = 'Mentoring Session Completed';
      introduction =
        'The following mentoring session has been marked as completed in the LMS.';
      break;

    case 'feedbackSubmitted':
      subject = 'New Mentoring Session Feedback';
      introduction = 'A student has submitted feedback for a completed mentoring session.';
      break;

    case 'feedback':
      subject = 'Share Your Mentoring Session Feedback';
      introduction =
        'Please visit the Mentoring section of your LMS to share your session feedback.';
      break;
  }

  const lines = [
    email.audience === 'learner'
      ? `Hello ${student?.name || 'Learner'},`
      : 'Hello Brit Institute team,',

    introduction,

    `Student: ${student?.name || 'Learner'}`,

    ...(email.audience === 'office'
      ? [`Student email: ${learnerEmail || 'Not provided'}`]
      : []),

    `Mentor: ${mentor?.name || 'Assigned mentor'}`,

    `Topic: ${booking.topic}`,

    `Session date and time: ${when} (UK Time)`,

    `Duration: ${booking.duration} minutes`,

    ...(email.kind === 'feedbackSubmitted' && booking.feedback
      ? [
          `Rating: ${booking.feedback.rating}/5`,
          `Query resolved: ${booking.feedback.queryResolved}`,
          `Student feedback: ${booking.feedback.comment || 'No additional comments'}`,
        ]
      : []),

    `Status: ${
      booking.status === 'pending'
        ? 'Pending Approval'
        : booking.status === 'accepted'
          ? 'Approved'
          : booking.status === 'completed'
            ? 'Completed'
            : 'Cancelled'
    }`,

    `Booking reference: ${booking._id}`,

    ...(email.kind === 'approval' &&
        booking.status === 'accepted' &&
        /^https?:\/\//i.test(booking.meetingLink || '')
      ? [`Join session: ${booking.meetingLink}`]
      : []),

    'Please check your LMS for further details.',

    'Regards,',

    'Brit Institute',
  ];

  const approvalUrl = email.kind === 'confirmation' && email.audience === 'office'
    ? buildBookingApprovalUrl(booking, String(email._id))
    : undefined;

  const emailLines = approvalUrl
    ? lines.map(line => line === introduction
      ? 'A student has requested a one-to-one mentoring session. Use the button below to review and accept it.'
      : line)
    : lines;

  return {
    from: `Brit Institute <${SESSION_EMAIL_ADDRESS}>`,

    to: recipients,

    reply_to: SESSION_EMAIL_ADDRESS,

    subject: `Brit Institute | ${subject}`,

    text: emailLines.join('\n\n') + (approvalUrl ? `\n\nAccept Session: ${approvalUrl}` : ''),

    html: emailLines
      .map(line => `<p>${escapeHtml(line)}</p>`)
      .join('\n') + (approvalUrl
        ? `<p><a href="${escapeHtml(approvalUrl)}" style="display:inline-block;background:#173b75;color:#ffffff;padding:14px 24px;border-radius:6px;text-decoration:none;font-weight:bold;">Accept Session</a></p><p>This link expires at the scheduled start time. Do not forward it.</p>`
        : ''),
  };
};

const nextUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));

const reserveDailySlot = async (key: string, now: Date): Promise<boolean> => {
  const day = now.toISOString().slice(0, 10);
  try {
    await SessionEmailQuota.updateOne({ _id: day }, {
      $setOnInsert: { keys: [], expiresAt: new Date(nextUtcDay(now).getTime() + 2 * 24 * 60 * 60 * 1000) },
    }, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
  }
  return !!await SessionEmailQuota.findOneAndUpdate({
    _id: day,
    $or: [{ keys: key }, { 'keys.99': { $exists: false } }],
  }, { $addToSet: { keys: key } });
};


const getEmailBookingFilter = (
  email: BookingEmail,
  now: Date
): Record<string, unknown> => {
  switch (email.kind) {

    // Post-session emails
    case 'completion':
    case 'feedback':
    case 'feedbackSubmitted':
      return {
        status: 'completed',
      };

    // Pre-session emails
    case 'approval':
    case 'reminder':
      return {
        status: 'accepted',
        dateTime: {
          $gt: now,
          $eq: email.sessionAt,
        },
      };

    // New booking notification
    case 'confirmation':
      return {
        status: { $in: ACTIVE_STATUSES },
        dateTime: {
          $gt: now,
          $eq: email.sessionAt,
        },
      };
  }

  return {
    _id: { $exists: false },
  };
};


export const processBookingEmails = async (bookingId: string, now = new Date()): Promise<void> => {
  if (!config.resendApiKey) return;
  const booking = await Booking.findById(bookingId).select('+emailNotifications');
 if (!booking || booking.status === 'cancelled') return;
  for (const candidate of booking.emailNotifications || []) {
    if (
  candidate.audience === 'learner' &&
  ['confirmation', 'reminder'].includes(candidate.kind)
) {
  continue;
}

const eligibilityFilter = getEmailBookingFilter(
  candidate,
  now
);
    if (candidate.state !== 'pending' || candidate.nextAttemptAt > now || candidate.lockedUntil > now) continue;
    const token = randomUUID();
    const claimed = await Booking.findOneAndUpdate({
      _id: bookingId,
...eligibilityFilter,
      emailNotifications: { $elemMatch: {
        _id: candidate._id, state: 'pending', nextAttemptAt: { $lte: now }, lockedUntil: { $lte: now },
      } },
    }, {
      $set: { 'emailNotifications.$.lockToken': token, 'emailNotifications.$.lockedUntil': new Date(now.getTime() + 60_000) },
      $inc: { 'emailNotifications.$.attempts': 1 },
    }, { new: true }).select('+emailNotifications');
    const email = claimed?.emailNotifications?.find(item => item._id.equals(candidate._id));
    if (!claimed || !email) continue;
    const filter = { _id: bookingId, emailNotifications: { $elemMatch: { _id: email._id, lockToken: token } } };
    const update = (fields: Record<string, unknown>) => Booking.updateOne(filter, { $set: Object.fromEntries(
      Object.entries({ lockedUntil: new Date(0), ...fields }).map(([key, value]) => [`emailNotifications.$.${key}`, value])
    ) });
    try {
      if (email.kind === 'reminder' && email.sessionAt.getTime() !== claimed.dateTime.getTime()) {
        await update({ state: 'skipped', lastError: 'Session schedule changed' });
        continue;
      }
      if (email.firstAttemptAt && now.getTime() - email.firstAttemptAt.getTime() >= 23 * 60 * 60 * 1000) {
        await update({ state: 'failed', lastError: 'Retry window expired; check Resend delivery history before retrying manually' });
        console.error(`Session email ${email._id}: retry window expired`);
        continue;
      }
      const payload = email.payload || await buildPayload(claimed, email);
      if (!payload) {
        await update({ nextAttemptAt: new Date(now.getTime() + 15 * 60_000), lastError: 'Learner profile needs a valid email address' });
        console.warn(`Session email ${email._id}: learner profile needs a valid email address`);
        continue;
      }
      const key = `session/${bookingId}/${email._id}`;
      if (!await reserveDailySlot(key, now)) {
        await update({ nextAttemptAt: nextUtcDay(now), lastError: '100-email daily safety limit reached' });
        console.warn('Session emails: 100-email daily safety limit reached');
        continue;
      }
      await Booking.updateOne(filter, { $set: {
        'emailNotifications.$.payload': payload,
        'emailNotifications.$.firstAttemptAt': email.firstAttemptAt || now,
      } });
 
      const stillActive = await Booking.exists({
  ...filter,
  ...getEmailBookingFilter(email, new Date()),
});
      if (!stillActive) {
        await update({ state: 'skipped', lastError: 'Booking status or schedule changed' });
        continue;
      }
      const providerId = await sendSessionEmail(payload, key);
      await update({ state: 'sent', providerId, sentAt: now, lastError: '' });
    } catch (error) {
      const delay = error instanceof ResendEmailError && /quota/.test(error.code)
        ? nextUtcDay(now).getTime() - now.getTime()
        : Math.max(Math.min(60_000 * 2 ** Math.min(email.attempts - 1, 4), 15 * 60_000),
          error instanceof ResendEmailError ? error.retryAfterSeconds * 1000 : 0);
      const message = error instanceof ResendEmailError ? error.message : 'Email delivery failed; retry queued';
      await update({ nextAttemptAt: new Date(now.getTime() + delay), lastError: message });
      console.error(`Session email ${email._id}: ${message}`);
    }
  }
};


export const processDueBookingEmails = async (
  now = new Date()
): Promise<void> => {

  if (!config.resendApiKey) return;

  await Booking.updateMany(
    {
      status: 'cancelled',
      'emailNotifications.state': 'pending',
    },
    {
      $set: {
        'emailNotifications.$[email].state': 'skipped',
      },
    },
    {
      arrayFilters: [
        { 'email.state': 'pending' },
      ],
    }
  );

  await Booking.updateMany(
    {
      emailNotifications: {
        $elemMatch: {
          audience: 'learner',
          kind: { $in: ['confirmation', 'reminder'] },
          state: 'pending',
        },
      },
    },
    {
      $set: {
        'emailNotifications.$[email].state': 'skipped',
      },
    },
    {
      arrayFilters: [
        {
          'email.audience': 'learner',
          'email.kind': {
            $in: ['confirmation', 'reminder'],
          },
          'email.state': 'pending',
        },
      ],
    }
  );

  await Booking.updateMany(
    {
      $or: [
        { dateTime: { $lte: now } },
        { status: 'completed' },
      ],
      'emailNotifications.state': 'pending',
    },
    {
      $set: {
        'emailNotifications.$[email].state': 'skipped',
      },
    },
    {
      arrayFilters: [
        {
          'email.state': 'pending',
          'email.kind': {
            $in: [
              'confirmation',
              'reminder',
              'approval',
            ],
          },
        },
      ],
    }
  );

  const due = await Booking.find({
    $or: [
      {
        status: 'pending',
        dateTime: { $gt: now },
        emailNotifications: {
          $elemMatch: {
            kind: 'confirmation',
            audience: 'office',
            state: 'pending',
            nextAttemptAt: { $lte: now },
            lockedUntil: { $lte: now },
          },
        },
      },
      {
        status: 'accepted',
        dateTime: { $gt: now },
        emailNotifications: {
          $elemMatch: {
            kind: {
              $in: [
                'confirmation',
                'reminder',
                'approval',
              ],
            },
            state: 'pending',
            nextAttemptAt: { $lte: now },
            lockedUntil: { $lte: now },
          },
        },
      },
      {
        status: 'completed',
        emailNotifications: {
          $elemMatch: {
            kind: {
              $in: ['completion', 'feedback', 'feedbackSubmitted'],
            },
            state: 'pending',
            nextAttemptAt: { $lte: now },
            lockedUntil: { $lte: now },
          },
        },
      },
    ],
  })
    .select('_id')
    .sort({ 'emailNotifications.nextAttemptAt': 1 })
    .limit(100);

  for (const booking of due) {
    await processBookingEmails(
      String(booking._id),
      now
    );
  }
};


export const dispatchBookingEmails = (bookingId: string): void => {
  void processBookingEmails(bookingId).catch(() => console.error(`Session email worker failed for booking ${bookingId}; retry queued`));
};