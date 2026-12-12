import { Request, Response } from 'express';
import { BookingApprovalClaims, latestConfirmationId, verifyBookingApprovalToken } from '../services/bookingApprovalLink';
import { AuthRequest } from '../middleware/auth.middleware';
import { Booking } from '../models/Booking.model';
import { User } from '../models/User.model';
import { createZoomMeeting, deleteZoomMeeting, updateZoomMeeting, ZoomApiError } from '../services/zoom.service';
import { formatUkTime, getUkDateBounds, parseUkDate, parseUkDateTime } from '../utils/ukTime';
import {
  createBookingEmails,
  dispatchBookingEmails,
  resetBookingReminders,
  refreshBookingApprovalRequest,
  createLifecycleEmail,
  isTestBooking,
} from '../services/bookingEmail.service';


// const BOOKING_SLOT_STATUSES = ['pending', 'accepted'] as const;
// const DEFAULT_SLOT_MINUTES = 30;
// const SLOT_START_HOUR = 10;
// const SLOT_END_HOUR = 19;
const BOOKING_SLOT_STATUSES = ['pending', 'accepted'] as const;

const DAILY_COUNT_STATUSES = [
  'pending',
  'accepted',
  'completed',
] as const;

const DEFAULT_SLOT_MINUTES = 30;
const MAX_DAILY_BOOKINGS = 2;

const AVAILABLE_SLOT_TIMES = [
  "15:00",
  "15:30",
  "16:00",
  "16:30",
  "17:00",
  "17:30",
  "18:00",
  "18:30",
  "19:00",
  "19:30",
  "20:00",
  "20:30",
];

const ALLOWED_BOOKING_DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
];


type BlockingBooking = {
  _id: unknown;
  dateTime: Date;
  duration?: number;
};

const sendBookingError = (
  res: Response,
  err: unknown,
  fallback: string
): void => {
  if ((err as { code?: number })?.code === 11000) {
    res.status(409).json({
      success: false,
      message: 'This slot is already booked or unavailable. Please select another slot.',
    });
    return;
  }

  if (err instanceof ZoomApiError) {
    res.status(502).json({
      success: false,
      message: err.message,
    });
    return;
  }

  res.status(500).json({
    success: false,
    message: fallback,
  });
};

const getErrorMessage = (err: unknown, fallback: string): string => {
  if (err instanceof Error) return err.message;
  return fallback;
};

const populateBooking = (id: string) =>
  Booking.findById(id)
    .populate('student', 'name username')
    .populate('mentor', 'name username');

const parseDuration = (value: unknown, fallback = DEFAULT_SLOT_MINUTES): number => {
  const duration = Number(value);
  if (!Number.isFinite(duration)) return fallback;
  return Math.max(Math.round(duration), 15);
};

const parseSessionStartTime = (value: unknown): Date | null => {
  const startTime = parseUkDateTime(value);
  if (!startTime) return null;
  startTime.setSeconds(0, 0);
  return startTime;
};

const getBookingEndTime = (booking: BlockingBooking): Date =>
  new Date(booking.dateTime.getTime() + parseDuration(booking.duration) * 60 * 1000);

const getDateBounds = getUkDateBounds;
const getUkWeekday = (date: Date): string => {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'long',
  }).format(date);
};

const getUkSlotTime = (date: Date): string => {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
};

const isAllowedBookingDay = (date: Date): boolean => {
  return ALLOWED_BOOKING_DAYS.includes(getUkWeekday(date));
};

const isAllowedBookingSlot = (date: Date): boolean => {
  return AVAILABLE_SLOT_TIMES.includes(
    getUkSlotTime(date)
  );
};

const getDailyBookingCount = async (
  mentorId: string,
  date: Date,
  excludeBookingId?: string
): Promise<number> => {
  const { dayStart, dayEnd } = getDateBounds(date);

  const query: Record<string, unknown> = {
    mentor: mentorId,
    status: { $in: DAILY_COUNT_STATUSES },
    dateTime: {
      $gte: dayStart,
      $lt: dayEnd,
    },
  };

  if (excludeBookingId) {
    query._id = { $ne: excludeBookingId };
  }

  return Booking.countDocuments(query);
};

const parseAvailabilityDate = (value: unknown): { date: Date; key: string } | null => {
  const key = String(value || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;

  const [, y, m, d] = match;
  const date = parseUkDate(`${y}-${m}-${d}`);
  if (!date) return null;

  return { date, key };
};

const findMentorSlotConflict = async (
  mentor: string,
  startTime: Date,
  duration: number,
  excludeBookingId?: string
) => {
  const requestedEnd = new Date(startTime.getTime() + duration * 60 * 1000);
  const { dayStart, dayEnd } = getDateBounds(startTime);
  const query: Record<string, unknown> = {
    mentor,
    status: { $in: BOOKING_SLOT_STATUSES },
    dateTime: { $gte: dayStart, $lt: dayEnd },
  };

  if (excludeBookingId) {
    query._id = { $ne: excludeBookingId };
  }

  const bookings = await Booking.find(query).select('dateTime duration status');
  return bookings.find((booking) => booking.dateTime < requestedEnd && getBookingEndTime(booking) > startTime) || null;
};

const sendSlotConflict = (res: Response): void => {
  res.status(409).json({
    success: false,
    message: 'This slot is already booked for this mentor. Please choose another available time.',
  });
};

const clearZoomDetails = async (booking: { zoomMeetingId?: string; zoomStartUrl?: string; meetingLink?: string; _id: unknown }) => {
  if (!booking.zoomMeetingId) return;

  try {
    await deleteZoomMeeting(booking.zoomMeetingId);
  } catch (err) {
    console.warn(`Zoom cleanup failed for booking ${booking._id}: ${getErrorMessage(err, 'The Zoom meeting could not be deleted.')}`);
  }

  booking.zoomMeetingId = undefined;
  booking.zoomStartUrl = undefined;
  booking.meetingLink = undefined;
};

// Fetch available mentors (admins)
export const getMentors = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const mentors = await User.find({ role: 'teacher', isActive: true }).select('name username');
    res.json({ success: true, mentors });
  } catch (err) {
    sendBookingError(res, err, 'Unable to load mentors. Please try again.');
  }
};



export const getMentorAvailability = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const { mentorId } = req.params;
    const parsedDate = parseAvailabilityDate(req.query.date);

    if (!parsedDate) {
      res.status(400).json({
        success: false,
        message: 'A valid date is required in YYYY-MM-DD format',
      });
      return;
    }

    const mentorExists = await User.findOne({
      _id: mentorId,
      role: { $in: ['teacher', 'admin', 'superadmin'] },
      isActive: true,
    });

    if (!mentorExists) {
      res.status(404).json({
        success: false,
        message: 'Teacher or admin not found',
      });
      return;
    }

    if (!isAllowedBookingDay(parsedDate.date)) {
      res.json({
        success: true,
        date: parsedDate.key,
        slotDuration: DEFAULT_SLOT_MINUTES,
        bookingClosed: true,
        message: 'Sessions are available Monday to Thursday only.',
        slots: [],
      });
      return;
    }

    const { dayStart, dayEnd } = getDateBounds(parsedDate.date);

    const bookings = await Booking.find({
      mentor: mentorId,
      status: { $in: DAILY_COUNT_STATUSES },
      dateTime: {
        $gte: dayStart,
        $lt: dayEnd,
      },
    }).select('dateTime duration status');

    const bookedCount = bookings.length;
    const dailyLimitReached =
      bookedCount >= MAX_DAILY_BOOKINGS;

    const now = new Date();

    const slots = AVAILABLE_SLOT_TIMES.map((time) => {
      const slotStart = parseUkDateTime(
        `${parsedDate.key}T${time}`
      )!;

      const slotEnd = new Date(
        slotStart.getTime() +
          DEFAULT_SLOT_MINUTES * 60 * 1000
      );

      const booking = bookings.find(
        (item) =>
          item.dateTime < slotEnd &&
          getBookingEndTime(item) > slotStart
      );

      const status = booking
        ? 'booked'
        : slotStart <= now
        ? 'past'
        : dailyLimitReached
        ? 'unavailable'
        : 'available';

      return {
        dateTime: slotStart.toISOString(),
        endTime: slotEnd.toISOString(),
        label: formatUkTime(slotStart),
        endLabel: formatUkTime(slotEnd),
        status,
        available: status === 'available',
        bookingId: booking
          ? String(booking._id)
          : undefined,
        reason: booking
          ? 'Already booked'
          : status === 'past'
          ? 'Time slot has passed'
          : dailyLimitReached
          ? 'Daily booking limit reached'
          : undefined,
      };
    });

    res.json({
      success: true,
      date: parsedDate.key,
      slotDuration: DEFAULT_SLOT_MINUTES,
      dailyLimit: MAX_DAILY_BOOKINGS,
      bookedCount,
      remainingBookings: Math.max(
        0,
        MAX_DAILY_BOOKINGS - bookedCount
      ),
      dailyLimitReached,
      slots,
    });

  } catch (err) {
    sendBookingError(
      res,
      err,
      'Unable to load mentor availability. Please try again.'
    );
  }
};



// Student creates a booking request

export const createBooking = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const { mentor, topic, dateTime, testMode } = req.body;
    if (testMode !== undefined && (typeof testMode !== 'boolean' || req.user!.role !== 'superadmin')) {
      res.status(403).json({ success: false, message: 'Only Super Admins can set booking test mode' });
      return;
    }

    const duration = DEFAULT_SLOT_MINUTES;
    const student = req.user!.id;

    if (!mentor || !String(topic || '').trim() || !dateTime) {
      res.status(400).json({
        success: false,
        message: 'Mentor, topic and date-time are required',
      });
      return;
    }

    const startTime = parseSessionStartTime(dateTime);

    if (!startTime) {
      res.status(400).json({
        success: false,
        message: 'Invalid session date-time',
      });
      return;
    }

    if (startTime <= new Date()) {
      res.status(400).json({
        success: false,
        message: 'Please choose a future time slot',
      });
      return;
    }

    // Monday to Thursday only
    if (!isAllowedBookingDay(startTime)) {
      res.status(400).json({
        success: false,
        message: 'Sessions can only be booked Monday to Thursday.',
      });
      return;
    }

    // Only predefined UK time slots
    if (!isAllowedBookingSlot(startTime)) {
      res.status(400).json({
        success: false,
        message: 'Please select a valid mentoring slot.',
      });
      return;
    }

    const mentorExists = await User.findOne({
      _id: mentor,
      role: {
        $in: ['teacher', 'admin', 'superadmin'],
      },
      isActive: true,
    });

    if (!mentorExists) {
      res.status(404).json({
        success: false,
        message: 'Teacher or admin not found',
      });
      return;
    }

    // Maximum two bookings per mentor per day
    const dailyBookingCount = await getDailyBookingCount(
      String(mentor),
      startTime
    );

    if (dailyBookingCount >= MAX_DAILY_BOOKINGS) {
      res.status(409).json({
        success: false,
        message: 'Daily booking limit reached. Please select another day.',
      });
      return;
    }

    // Check occupied slot
    const conflict = await findMentorSlotConflict(
      String(mentor),
      startTime,
      duration
    );

    if (conflict) {
      sendSlotConflict(res);
      return;
    }

    // Create pending booking
    const testBooking = isTestBooking({ testMode, topic: String(topic).trim() });
    const booking = await Booking.create({
      testMode: testBooking,
      student,
      mentor,
      topic: String(topic).trim(),
      dateTime: startTime,
      duration,
      status: 'pending',
      emailNotifications: testBooking ? [] :
        createBookingEmails(startTime, new Date(), false, { initiatingUserId: student, trigger: 'booking-created' }),
    });

    // Existing email notification system
    dispatchBookingEmails(String(booking._id));

    const populatedBooking = await populateBooking(
      String(booking._id)
    );

    res.status(201).json({
      success: true,
      booking: populatedBooking,
    });

  } catch (err) {
    sendBookingError(
      res,
      err,
      'Unable to create appointment. Please try again.'
    );
  }
};


// Fetch bookings for the logged-in student
export const getMyBookings = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const student = req.user!.id;
    const bookings = await Booking.find({ student })
      .select('-zoomStartUrl')
      .populate('mentor', 'name username')
      .sort({ dateTime: 1 });
    
    res.json({ success: true, bookings });
  } catch (err) {
    sendBookingError(res, err, 'Unable to load appointments. Please try again.');
  }
};

// Cancel a booking
export const cancelBooking = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const student = req.user!.id;

    const booking = await Booking.findOne({ _id: id, student });
    if (!booking) {
      res.status(404).json({ success: false, message: 'Booking not found' });
      return;
    }

    if (booking.status === 'completed') {
      res.status(400).json({ success: false, message: 'Cannot cancel a completed session' });
      return;
    }

    let warning: string | undefined;
    if (booking.zoomMeetingId) {
      try {
        await deleteZoomMeeting(booking.zoomMeetingId);
        booking.zoomMeetingId = undefined;
        booking.zoomStartUrl = undefined;
        booking.meetingLink = undefined;
      } catch (err) {
        warning = getErrorMessage(err, 'The Zoom meeting could not be deleted.');
        console.warn(`Zoom cleanup failed for booking ${booking._id}: ${warning}`);
      }
    }

    booking.status = 'cancelled';
    await booking.save();

    res.json({ success: true, message: warning ? 'Booking cancelled. Zoom cleanup needs attention.' : 'Booking cancelled successfully', warning });
  } catch (err) {
    sendBookingError(res, err, 'Unable to cancel appointment. Please try again.');
  }
};

// Reschedule a student booking and free the old slot
export const rescheduleBooking = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const student = req.user!.id;

    const booking = await Booking.findOne({ _id: id, student }).select('+emailNotifications');
    if (!booking) {
      res.status(404).json({ success: false, message: 'Booking not found' });
      return;
    }

    if (booking.status === 'completed' || booking.status === 'cancelled') {
      res.status(400).json({ success: false, message: 'Only pending or accepted sessions can be rescheduled' });
      return;
    }

    const mentor = String(req.body.mentor || booking.mentor);
    const topic = String(req.body.topic || booking.topic).trim();
    const startTime = req.body.dateTime !== undefined ? parseSessionStartTime(req.body.dateTime) : booking.dateTime;
    // const duration = parseDuration(req.body.duration, booking.duration || DEFAULT_SLOT_MINUTES);
    const duration = DEFAULT_SLOT_MINUTES;

    if (!mentor || !topic || !startTime) {
      res.status(400).json({ success: false, message: 'Mentor, topic and date-time are required' });
      return;
    }

    if (startTime < new Date()) {
      res.status(400).json({ success: false, message: 'Please choose a future time slot' });
      return;
    }

    const mentorExists = await User.findOne({ _id: mentor, role: { $in: ['teacher', 'admin', 'superadmin'] }, isActive: true });
    if (!mentorExists) {
      res.status(404).json({ success: false, message: 'Teacher or admin not found' });
      return;
    }
if (!isAllowedBookingDay(startTime)) {
  res.status(400).json({
    success: false,
    message: 'Sessions can only be booked Monday to Thursday.',
  });
  return;
}

if (!isAllowedBookingSlot(startTime)) {
  res.status(400).json({
    success: false,
    message: 'Please select a valid mentoring slot.',
  });
  return;
}

const dailyBookingCount = await getDailyBookingCount(
  mentor,
  startTime,
  String(booking._id)
);

if (dailyBookingCount >= MAX_DAILY_BOOKINGS) {
  res.status(409).json({
    success: false,
    message: 'Daily booking limit reached. Please select another day.',
  });
  return;
}
    const conflict = await findMentorSlotConflict(mentor, startTime, duration, String(booking._id));
    if (conflict) {
      sendSlotConflict(res);
      return;
    }

    if (booking.zoomMeetingId) {
      await clearZoomDetails(booking);
    }

    const scheduleChanged = booking.dateTime.getTime() !== startTime.getTime();
    booking.mentor = mentorExists._id;
    if (isTestBooking(booking) || isTestBooking({ topic })) booking.testMode = true;
    booking.topic = topic;
    booking.dateTime = startTime;
    booking.duration = duration;
    booking.status = 'pending';
    const emailSource = { initiatingUserId: req.user!.id, trigger: 'learner-reschedule' };
    refreshBookingApprovalRequest(booking, emailSource);
    if (scheduleChanged) resetBookingReminders(booking, emailSource);
    await booking.save();

    dispatchBookingEmails(String(booking._id));
    const populatedBooking = await populateBooking(String(booking._id));
    res.json({
      success: true,
      message: 'Session rescheduled. It will be reviewed again before the meeting link is issued.',
      booking: populatedBooking,
    });
  } catch (err) {
    sendBookingError(res, err, 'Unable to reschedule appointment. Please try again.');
  }
};

// ─── Admin Controller Actions ────────────────────────────────────────────────

// Fetch all bookings (for admin view)
export const adminGetBookings = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const bookings = await Booking.find()
      .populate('student', 'name username')
      .populate('mentor', 'name username')
      .sort({ dateTime: -1 });
    
    res.json({ success: true, bookings });
  } catch (err) {
    sendBookingError(res, err, 'Unable to load appointments. Please try again.');
  }
};

// Update booking status and Zoom meeting details (admin/teacher)
const updateBooking = async (
  req: Request, res: Response, emailApproval?: BookingApprovalClaims
): Promise<void> => {
  let createdZoomMeetingId: string | undefined;
  try {
    const id = emailApproval ? emailApproval.id : req.params.id;
    const body = emailApproval ? { status: 'accepted' } : req.body;
    const { status, meetingLink } = body;

    const booking = await Booking.findById(id).select('+emailNotifications');
    if (!booking) {
      res.status(404).json({ success: false, message: 'Booking not found' });
      return;
    }

    if (emailApproval) {
      if (latestConfirmationId(booking) !== emailApproval.emailId ||
          booking.dateTime.getTime() !== emailApproval.exp ||
          booking.dateTime <= new Date()) {
        approvalPage(res, 409, 'This approval link is no longer valid. Please use the latest email.');
        return;
      }
      if (booking.status === 'accepted') {
        approvalPage(res, 200, 'Session already accepted.');
        return;
      }
      if (booking.status !== 'pending') {
        approvalPage(res, 409, 'This session is no longer pending.');
        return;
      }
    }

    const requestDetailsChanged =
      (body.topic !== undefined && String(body.topic || '').trim() !== booking.topic) ||
      (body.mentor !== undefined && String(body.mentor) !== String(booking.mentor)) ||
      (body.duration !== undefined && parseDuration(body.duration) !== booking.duration);

    const nextTopic = body.topic !== undefined ? String(body.topic || '').trim() : booking.topic;
    const nextStartTime = body.dateTime !== undefined ? parseSessionStartTime(body.dateTime) : booking.dateTime;
    const nextDuration = body.duration !== undefined ? parseDuration(body.duration, booking.duration || DEFAULT_SLOT_MINUTES) : booking.duration || DEFAULT_SLOT_MINUTES;
    const nextStatus = status || booking.status;
    const nextMentor = String(body.mentor || booking.mentor);

    if (body.topic !== undefined) {
      if (!nextTopic) {
        res.status(400).json({ success: false, message: 'Topic is required' });
        return;
      }
    }

    if (!nextStartTime) {
      res.status(400).json({ success: false, message: 'Invalid session date-time' });
      return;
    }

    if (status && !['pending', 'accepted', 'completed', 'cancelled'].includes(status)) {
      res.status(400).json({ success: false, message: 'Invalid booking status' });
      return;
    }

    // if (BOOKING_SLOT_STATUSES.includes(nextStatus)) {
    //   const conflict = await findMentorSlotConflict(nextMentor, nextStartTime, nextDuration, String(booking._id));
    //   if (conflict) {
    //     sendSlotConflict(res);
    //     return;
    //   }
    // }

if (BOOKING_SLOT_STATUSES.includes(nextStatus)) {
  const bookingScheduleChanged =
    booking.dateTime.getTime() !== nextStartTime.getTime() ||
    String(booking.mentor) !== nextMentor ||
    booking.duration !== nextDuration;

  if (bookingScheduleChanged || booking.status === 'cancelled') {
    if (!isAllowedBookingDay(nextStartTime)) {
      res.status(400).json({
        success: false,
        message: 'Sessions can only be booked Monday to Thursday.',
      });
      return;
    }

    if (!isAllowedBookingSlot(nextStartTime)) {
      res.status(400).json({
        success: false,
        message: 'Please select a valid mentoring slot.',
      });
      return;
    }

    if (nextDuration !== DEFAULT_SLOT_MINUTES) {
      res.status(400).json({
        success: false,
        message: 'Session duration must be 30 minutes.',
      });
      return;
    }

    const dailyBookingCount = await getDailyBookingCount(
      nextMentor,
      nextStartTime,
      String(booking._id)
    );

    if (dailyBookingCount >= MAX_DAILY_BOOKINGS) {
      res.status(409).json({
        success: false,
        message: 'Daily booking limit reached.',
      });
      return;
    }
  }

  const conflict = await findMentorSlotConflict(
    nextMentor,
    nextStartTime,
    nextDuration,
    String(booking._id)
  );

  if (conflict) {
    sendSlotConflict(res);
    return;
  }
}

    if (body.mentor !== undefined) {
      const mentorExists = await User.findOne({ _id: nextMentor, role: { $in: ['teacher', 'admin', 'superadmin'] }, isActive: true });
      if (!mentorExists) {
        res.status(404).json({ success: false, message: 'Teacher or admin not found' });
        return;
      }
      booking.mentor = mentorExists._id;
    }

    const scheduleChanged = booking.dateTime.getTime() !== nextStartTime.getTime();
    if (isTestBooking(booking) || isTestBooking({ topic: nextTopic })) booking.testMode = true;
    booking.topic = nextTopic;
    booking.dateTime = nextStartTime;
    booking.duration = nextDuration;

    if (nextStatus !== 'completed' && nextStatus !== 'cancelled' && booking.dateTime < new Date()) {
      res.status(400).json({ success: false, message: 'Please choose a future time slot' });
      return;
    }

    if (meetingLink !== undefined) {
      booking.meetingLink = String(meetingLink).trim() || undefined;
    }

    if (status === 'cancelled' && booking.zoomMeetingId) {
      await clearZoomDetails(booking);
    }

    if (status === 'accepted') {
      if (booking.zoomMeetingId) {
        await updateZoomMeeting(booking.zoomMeetingId, {
          topic: `1:1 Session - ${booking.topic}`,
          startTime: booking.dateTime,
          duration: booking.duration || 30,
        });
      } else if (!booking.meetingLink) {
        const zoomMeeting = await createZoomMeeting({
          topic: `1:1 Session - ${booking.topic}`,
          startTime: booking.dateTime,
          duration: booking.duration || 30,
        });
        createdZoomMeetingId = String(zoomMeeting.id);
        booking.meetingLink = zoomMeeting.join_url;
        booking.zoomMeetingId = String(zoomMeeting.id);
        booking.zoomStartUrl = zoomMeeting.start_url;
      }
    } else if (!status && booking.status === 'accepted' && booking.zoomMeetingId) {
      await updateZoomMeeting(booking.zoomMeetingId, {
        topic: `1:1 Session - ${booking.topic}`,
        startTime: booking.dateTime,
        duration: booking.duration || 30,
      });
    }

   
const previousStatus = booking.status;
const emailSource = emailApproval ? { trigger: 'signed-email-approval' } :
  { trigger: 'staff-booking-update', initiatingUserId: (req as AuthRequest).user?.id };

if (status) booking.status = status;

// Queue approval email for the student.
if (
  !isTestBooking(booking) &&
  previousStatus !== 'accepted' &&
  booking.status === 'accepted'
) {
  if (!booking.emailNotifications) {
    booking.emailNotifications = [];
  }

  booking.emailNotifications.push(
    createLifecycleEmail(
      'approval',
      booking.dateTime,
      emailSource
    )
  );
}

// Queue completion and feedback emails.
if (
  !isTestBooking(booking) &&
  previousStatus !== 'completed' &&
  booking.status === 'completed'
) {
  if (!booking.emailNotifications) {
    booking.emailNotifications = [];
  }

  booking.emailNotifications.push(
    createLifecycleEmail(
      'completion',
      booking.dateTime,
      emailSource
    ),
    createLifecycleEmail(
      'feedback',
      booking.dateTime,
      emailSource
    )
  );
}


    if (booking.status === 'pending' &&
      (previousStatus !== 'pending' || scheduleChanged || requestDetailsChanged)) {
      refreshBookingApprovalRequest(booking, emailSource);
    }
    if (scheduleChanged) resetBookingReminders(booking, emailSource);
    await booking.save();
    createdZoomMeetingId = undefined;
    dispatchBookingEmails(String(booking._id));
    if (emailApproval) {
      approvalPage(res, 200, 'Session accepted successfully. The student confirmation email has been queued.');
      return;
    }
    const populatedBooking = await populateBooking(String(booking._id));
    res.json({ success: true, booking: populatedBooking });
  } catch (err) {
    if (err instanceof Error && err.name === 'VersionError') {
      if (createdZoomMeetingId) {
        try { await deleteZoomMeeting(createdZoomMeetingId); }
        catch { console.error('Concurrent approval: unused Zoom meeting cleanup failed', createdZoomMeetingId); }
      }
      if (emailApproval) {
        approvalPage(res, 409, 'The booking changed while being approved. Reopen the latest email and try again.');
      } else {
        res.status(409).json({ success: false, message: 'The booking changed. Refresh and try again.' });
      }
      return;
    }
    if (emailApproval) {
      approvalPage(res, 500, 'Unable to accept this session. Check its status in the LMS before trying again.');
      return;
    }
    sendBookingError(res, err, 'Unable to update appointment. Please try again.');
  }
};

// GET never approves a booking: email link scanners may automatically visit it.
const approvalPage = (res: Response, status: number, message: string, token?: string): void => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  // The optional token is included only after verification of its URL-safe alphabet.
  res.status(status).type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Brit Institute | Session approval</title></head>
<body><main><h1>Brit Institute</h1><h2>Mentoring Session</h2><p>${message}</p>
${token ? `<form method="post" action="?"><input type="hidden" name="token" value="${token}"><button type="submit">Confirm &amp; Accept Session</button></form>` : ''}
</main></body></html>`);
};

export const showBookingEmailApproval = (req: Request, res: Response): void => {
  const token = req.query.token;
  if (typeof token !== 'string' || !verifyBookingApprovalToken(token)) {
    approvalPage(res, 400, 'Invalid or expired approval link.');
    return;
  }
  approvalPage(res, 200, 'Confirm that you want to accept this mentoring session.', token);
};

export const acceptBookingFromEmail = async (req: Request, res: Response): Promise<void> => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const claims = verifyBookingApprovalToken(req.body?.token);
  if (!claims) {
    approvalPage(res, 400, 'Invalid or expired approval link.');
    return;
  }
  await updateBooking(req, res, claims);
};

export const adminUpdateBooking = (req: AuthRequest, res: Response): Promise<void> =>
  updateBooking(req, res);


export const submitBookingFeedback = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const { id } = req.params;
    const student = req.user!.id;

    const {
      rating,
      queryResolved,
      comment,
    } = req.body;

    const numericRating = Number(rating);

    // Validate rating
    if (
      !Number.isInteger(numericRating) ||
      numericRating < 1 ||
      numericRating > 5
    ) {
      res.status(400).json({
        success: false,
        message: 'Please select a rating between 1 and 5.',
      });
      return;
    }

    // Validate query resolution
    if (
      !['yes', 'partially', 'no'].includes(queryResolved)
    ) {
      res.status(400).json({
        success: false,
        message: 'Please select whether your query was resolved.',
      });
      return;
    }

    // Validate feedback comment
    if (
      comment !== undefined &&
      typeof comment !== 'string'
    ) {
      res.status(400).json({
        success: false,
        message: 'Invalid feedback comment.',
      });
      return;
    }

    const feedbackComment = (comment || '').trim();

    if (feedbackComment.length > 2000) {
      res.status(400).json({
        success: false,
        message: 'Feedback cannot exceed 2000 characters.',
      });
      return;
    }

    // Find student's booking
    const booking = await Booking.findOne({
      _id: id,
      student,
    });

    if (!booking) {
      res.status(404).json({
        success: false,
        message: 'Booking not found.',
      });
      return;
    }

    // Feedback allowed only for completed sessions
    if (booking.status !== 'completed') {
      res.status(400).json({
        success: false,
        message: 'Feedback can only be submitted after session completion.',
      });
      return;
    }

    // Prevent duplicate feedback
    if (booking.feedback) {
      res.status(409).json({
        success: false,
        message: 'Feedback has already been submitted.',
      });
      return;
    }

    // Save feedback and queue staff email atomically
    const updatedBooking = await Booking.findOneAndUpdate(
      {
        _id: id,
        student,
        status: 'completed',
        feedback: { $exists: false },
      },
      {
        $set: {
          feedback: {
            rating: numericRating,
            queryResolved,
            comment: feedbackComment,
            submittedAt: new Date(),
          },
        },

        ...(!isTestBooking(booking) && {
          $push: {
            emailNotifications: createLifecycleEmail(
              'feedbackSubmitted', booking.dateTime, { trigger: 'mentoring-feedback-submitted', initiatingUserId: student }
            ),
          },
        }),
      },
      {
        new: true,
        runValidators: true,
      }
    ).select('-zoomStartUrl');

    if (!updatedBooking) {
      res.status(409).json({
        success: false,
        message: 'Feedback has already been submitted or booking status has changed.',
      });
      return;
    }

    // Send feedback notification to Admin and Super Admin
    dispatchBookingEmails(
      String(updatedBooking._id)
    );

    // Return successful response
    res.status(200).json({
      success: true,
      message: 'Thank you! Your feedback has been submitted successfully.',
      feedback: updatedBooking.feedback,
    });

  } catch (error) {
    console.error('Booking feedback error:', error);

    res.status(500).json({
      success: false,
      message: 'Unable to submit feedback. Please try again.',
    });
  }
};