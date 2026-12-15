import { parseUkDate, getUkDateBounds } from '../utils/ukTime';
import { Router, Response } from 'express';
import { AuthRequest, authorize, protect } from '../middleware/auth.middleware';
import { superAdminOnly } from '../middleware/admin.middleware';
import { User } from '../models/User.model';
import { Batch } from '../models/Batch.model';
import { BatchEnrollment } from '../models/BatchEnrollment.model';
import { LiveClass } from '../models/LiveClass.model';
import { Booking } from '../models/Booking.model';
import { RecordedLecture } from '../models/RecordedLecture.model';
import { Assignment } from '../models/Assignment.model';
import { AssignmentSubmission } from '../models/AssignmentSubmission.model';
import { Attendance } from '../models/Attendance.model';
import { inactiveReasons, LearnerEngagement } from '../models/LearnerEngagement.model';
import { ClassFeedback } from '../models/ClassFeedback.model';
import { Usage, Settings } from '../models/AITutor.model';
import { loadStudentAttendance, summarizeAttendance } from '../services/attendanceCalculation.service';

const router = Router();
router.use(protect, authorize(['admin', 'superadmin']));
function read(handler: (req: AuthRequest) => Promise<unknown>) {
  return async (req: AuthRequest, res: Response) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      res.json(await handler(req));
    } catch {
      res.status(503).json({ message: 'Unable to load operational records.' });
    }
  };
}
const paths = {
  classes: '/admin/live-classes',
  sessions: '/admin/appointments',
  recordings: '/admin/recorded',
  students: '/admin/users',
  batches: '/admin/batches',
  engagement: '/superadmin/inactive-learners',
  feedback: '/superadmin/class-feedback',
  automation: '/superadmin/automation',
  ai: '/superadmin/ai',
};
type Path = keyof typeof paths;
type EventRow = {
  id: string;
  title: string;
  detail: string;
  at?: Date | null;
  href: string;
  category: Path;
  severity: 'Info' | 'Action' | 'Warning';
};
const event = (
  category: Path,
  key: unknown,
  title: string,
  detail: string,
  at?: Date | null,
  severity: EventRow['severity'] = 'Info',
): EventRow => ({
  category,
  id: category + '-' + key + '-' + (at?.getTime() ?? 0),
  title,
  detail,
  at,
  href: paths[category],
  severity,
});
const byRecent = (a: EventRow, b: EventRow) => (b.at?.getTime() || 0) - (a.at?.getTime() || 0);
const upcoming = () => ({ scheduledAt: { $gte: new Date() }, status: 'scheduled', archivedAt: null });
const pending = { status: 'pending' };
const inactive = { inactiveReason: { $in: inactiveReasons } };
async function schedule(limit: number) {
  const [classes, appointments] = await Promise.all([
    LiveClass.find(upcoming())
      .select('topic batch instructor scheduledAt status')
      .populate<{ batch: { name: string }; instructor: { name: string } }>(
        ['batch', 'instructor'].map((path) => ({ path, select: 'name' })),
      )
      .sort({ scheduledAt: 1 })
      .limit(limit)
      .lean(),
    Booking.find({ dateTime: { $gte: new Date() }, status: { $in: ['pending', 'accepted'] } })
      .select('topic student mentor dateTime status')
      .populate<{ student: { name: string }; mentor: { name: string } }>(
        ['student', 'mentor'].map((path) => ({ path, select: 'name' })),
      )
      .sort({ dateTime: 1 })
      .limit(limit)
      .lean(),
  ]);
  return {
    classes: classes.map((c) =>
      event(
        'classes',
        c._id,
        c.topic,
        [c.batch?.name, c.instructor?.name, c.status].filter(Boolean).join(' · '),
        c.scheduledAt,
      ),
    ),
    appointments: appointments.map((b) =>
      event(
        'sessions',
        b._id,
        b.topic,
        [b.student?.name, b.mentor?.name, b.status].filter(Boolean).join(' · '),
        b.dateTime,
        b.status === 'pending' ? 'Action' : 'Info',
      ),
    ),
  };
}
router.get(
  '/overview',
  read(async (req) => {
    const privileged = req.user?.role === 'superadmin';
    const [
      calendar,
      batches,
      classes,
      lectures,
      sessions,
      approvals,
      assignments,
      submissions,
      admissions,
      transfers,
      recent,
      changes,
      audit,
      failures,
      present,
      absent,
    ] = await Promise.all([
      schedule(5),
      Batch.countDocuments({ isActive: true, archivedAt: null }),
      LiveClass.countDocuments(upcoming()),
      RecordedLecture.countDocuments({ archivedAt: null }),
      Booking.countDocuments(),
      Booking.countDocuments(pending),
      Assignment.countDocuments(),
      AssignmentSubmission.countDocuments(),
      User.find({ role: 'student' }).select('name createdAt').sort({ createdAt: -1 }).limit(6).lean(),
      BatchEnrollment.find({ transferFrom: { $ne: null } })
        .select('student transferFromName batch joinedAt')
        .populate<{ student: { name: string }; batch: { name: string } }>([
          { path: 'student', select: 'name' },
          { path: 'batch', select: 'name' },
        ])
        .sort({ joinedAt: -1 })
        .limit(6)
        .lean(),
      LiveClass.find({ archivedAt: null })
        .select('topic status updatedAt')
        .sort({ updatedAt: -1 })
        .limit(6)
        .lean(),
      Booking.find().select('topic status updatedAt').sort({ updatedAt: -1 }).limit(6).lean(),
      privileged ? Settings.findById('settings').select('audit.action audit.time').lean() : null,
      LiveClass.countDocuments({ archivedAt: null, zoomAttendanceSyncStatus: 'failed' }),
      Attendance.countDocuments({ status: 'present' }),
      Attendance.countDocuments({ status: 'absent' }),
    ]);
    const activities = [
      ...admissions.map((v) => event('students', v._id, 'Learner admitted', v.name, v.createdAt)),
      ...transfers.map((v) =>
        event(
          'batches',
          v._id,
          v.student?.name || 'Batch transfer',
          (v.transferFromName || 'Previous batch') + ' → ' + (v.batch?.name || 'Unavailable'),
          v.joinedAt,
        ),
      ),
      ...recent.map((v) =>
        event('classes', v._id, 'Class updated', v.topic + ' · ' + v.status, v.updatedAt),
      ),
      ...changes.map((v) =>
        event('sessions', v._id, 'Appointment updated', v.topic + ' · ' + v.status, v.updatedAt),
      ),
      ...(audit?.audit || []).map((v) =>
        event('ai', v._id, 'AI administration', v.action || 'Action', v.time),
      ),
    ]
      .sort(byRecent)
      .slice(0, 12);
    return {
      ...calendar,
      activities,
      metrics: {
        'Active batches': batches,
        'Upcoming classes': classes,
        'Recorded lectures': lectures,
        'Mentoring appointments': sessions,
        'Pending approvals': approvals,
        Assignments: assignments,
        Submissions: submissions,
        'Zoom sync failures': failures,
        'Present records': present,
        'Absent records': absent,
      },
    };
  }),
);

const safeReason = (reason?: string | null) => {
  if (!reason) return 'Not recorded';
  // Provider messages can contain recipient addresses, meeting links and credentials.
  return /quota|limit|429/i.test(reason)
    ? 'Rate or quota limit'
    : /timeout|network|connect/i.test(reason)
      ? 'Network or timeout'
      : /unauthori|authenticat|401|403/i.test(reason)
        ? 'Provider authorization'
        : /invalid|validation/i.test(reason)
          ? 'Invalid provider input'
          : 'Failure recorded · details withheld';
};
const emailRows = [
  { $unwind: '$emailNotifications' },
  {
    $project: {
      student: 1,
      topic: 1,
      updatedAt: 1,
      kind: '$emailNotifications.kind',
      state: '$emailNotifications.state',
      audience: '$emailNotifications.audience',
      id: '$emailNotifications._id',
      error: '$emailNotifications.lastError',
      sentAt: '$emailNotifications.sentAt',
      sessionAt: '$emailNotifications.sessionAt',
    },
  },
];
router.get(
  '/automation',
  superAdminOnly,
  read(async () => {
    const [
      emails,
      duplicates,
      zoom,
      problems,
      absences,
      recordings,
      latest,
      engagement,
      feedback,
      feedbackErrors,
    ] = await Promise.all([
      Booking.aggregate([
        ...emailRows,
        {
          $facet: {
            counts: [{ $group: { _id: { category: '$kind', state: '$state' }, count: { $sum: 1 } } }],
            rows: [
              { $sort: { updatedAt: -1 } },
              { $limit: 100 },
              {
                $lookup: {
                  from: User.collection.name,
                  localField: 'student',
                  foreignField: '_id',
                  as: 'learner',
                  pipeline: [{ $project: { name: 1 } }],
                },
              },
              {
                $project: {
                  _id: 0,
                  kind: 1,
                  state: 1,
                  audience: 1,
                  sentAt: 1,
                  sessionAt: 1,
                  error: 1,
                  recipient: {
                    $cond: [{ $eq: ['$audience', 'office'] }, 'Office', { $first: '$learner.name' }],
                  },
                },
              },
            ],
          },
        },
      ]),
      Booking.aggregate([
        ...emailRows,
        { $match: { state: 'sent' } },
        {
          $group: {
            _id: { booking: '$_id', kind: '$kind', audience: '$audience', session: '$sessionAt' },
            n: { $sum: 1 },
          },
        },
        { $match: { n: { $gt: 1 } } },
        { $count: 'total' },
      ]),
      LiveClass.aggregate([
        { $match: { archivedAt: null, zoomAttendanceSyncStatus: { $exists: true } } },
        { $sortByCount: '$zoomAttendanceSyncStatus' },
      ]),
      LiveClass.find({ archivedAt: null, zoomAttendanceSyncStatus: { $in: ['failed', 'review'] } })
        .select('topic zoomAttendanceSyncStatus zoomAttendanceLastAttemptAt zoomAttendanceFailure')
        .sort({ zoomAttendanceLastAttemptAt: -1 })
        .limit(50)
        .lean(),
      Attendance.countDocuments({ status: 'absent', zoomVerifiedAbsentAt: { $ne: null } }),
      RecordedLecture.aggregate([
        { $match: { archivedAt: null, recordingSource: 'zoom' } },
        { $sortByCount: '$recordingStatus' },
      ]),
      LearnerEngagement.findOne().sort({ evaluatedAt: -1 }).select('evaluatedAt').lean(),
      LearnerEngagement.aggregate([{ $sortByCount: '$status' }]),
      ClassFeedback.aggregate([
        {
          $group: {
            _id: null,
            pendingForms: { $sum: { $cond: ['$submittedAt', 0, 1] } },
            submittedForms: { $sum: { $cond: ['$submittedAt', 1, 0] } },
            sent: { $sum: { $cond: ['$emailSentAt', 1, 0] } },
            failed: { $sum: { $cond: ['$emailFailedAt', 1, 0] } },
            queued: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      '$emailNextAttemptAt',
                      { $not: ['$emailSentAt'] },
                      { $not: ['$emailFailedAt'] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]),
      ClassFeedback.find({ emailFailedAt: { $ne: null } })
        .select('topic emailLastError emailFailedAt')
        .sort({ emailFailedAt: -1 })
        .limit(20)
        .lean(),
    ]);
    const next = new Date();
    next.setUTCMinutes(10, 0, 0);
    if (next.getTime() <= Date.now()) next.setUTCHours(next.getUTCHours() + 1);
    return {
      emailCounts: emails[0].counts,
      emails: emails[0].rows.map((r: { error?: string }) => ({ ...r, error: safeReason(r.error) })),
      duplicates: duplicates[0]?.total || 0,
      zoom,
      absences,
      recordings,
      latest: latest?.evaluatedAt,
      next,
      engagement,
      feedback: feedback[0] || { pendingForms: 0, submittedForms: 0, sent: 0, failed: 0, queued: 0 },
      feedbackErrors: feedbackErrors.map((v) =>
        event('feedback', v._id, v.topic, safeReason(v.emailLastError), v.emailFailedAt, 'Warning'),
      ),
      problems: problems.map((c) =>
        event(
          'classes',
          c._id,
          c.topic,
          c.zoomAttendanceSyncStatus + ' · ' + safeReason(c.zoomAttendanceFailure),
          c.zoomAttendanceLastAttemptAt,
          'Warning',
        ),
      ),
    };
  }),
);

router.get(
  '/notifications',
  read(async (req) => {
    const superuser = req.user!.role === 'superadmin';
    const [calendar, approvals, available, errors, learners, forms, emails, late] = await Promise.all([
      schedule(100),
      Booking.find(pending).select('topic dateTime').sort({ dateTime: 1 }).limit(100).lean(),
      RecordedLecture.find({ recordingStatus: 'available', archivedAt: null })
        .select('title recordingCompletedAt createdAt')
        .sort({ createdAt: -1 })
        .limit(40)
        .lean(),
      LiveClass.find({ archivedAt: null, zoomAttendanceSyncStatus: 'failed' })
        .select('topic zoomAttendanceLastAttemptAt')
        .sort({ updatedAt: -1 })
        .limit(100)
        .lean(),
      superuser
        ? LearnerEngagement.find(inactive).select('name status inactiveSince').limit(100).lean()
        : [],
      superuser
        ? ClassFeedback.find({ submittedAt: { $exists: false } })
            .select('topic createdAt')
            .sort({ createdAt: -1 })
            .limit(100)
            .lean()
        : [],
      superuser
        ? Booking.aggregate([
            ...emailRows,
            { $match: { state: 'failed' } },
            { $sort: { updatedAt: -1 } },
            { $limit: 100 },
          ])
        : [],
      superuser
        ? ClassFeedback.find({ emailFailedAt: { $ne: null } })
            .select('topic emailFailedAt')
            .limit(100)
            .lean()
        : [],
    ]);
    const rows = [
      ...calendar.classes,
      ...approvals.map((v) =>
        event('sessions', v._id, 'Approval pending', v.topic, v.dateTime, 'Action'),
      ),
      ...available.map((v) =>
        event(
          'recordings',
          v._id,
          'Recording available',
          v.title,
          v.recordingCompletedAt || v.createdAt,
        ),
      ),
      ...errors.map((v) =>
        event(
          'classes',
          'sync' + v._id,
          'Zoom attendance failed',
          v.topic,
          v.zoomAttendanceLastAttemptAt,
          'Warning',
        ),
      ),
      ...learners.map((v) =>
        event('engagement', v._id, v.name || 'Learner', v.status, v.inactiveSince, 'Action'),
      ),
      ...forms.map((v) =>
        event('feedback', v._id, 'Class feedback pending', v.topic, v.createdAt, 'Action'),
      ),
      ...emails.map((v) =>
        event('automation', v.id, 'Email failed', v.kind + ' · ' + v.audience, v.updatedAt, 'Warning'),
      ),
      ...late.map((v) =>
        event('automation', v._id, 'Feedback email failed', v.topic, v.emailFailedAt, 'Warning'),
      ),
    ];
    return [...new Map(rows.map((r) => [r.id, r])).values()].sort(byRecent);
  }),
);

router.get(
  '/filters',
  read(async () => {
    const batches = await Batch.find({ archivedAt: null })
      .select('name course')
      .populate<{ course: { title: string; _id: unknown } }>('course', 'title')
      .sort({ name: 1 })
      .lean();
    return batches.map((b) => ({
      id: String(b._id),
      name: b.name,
      programme: b.course?.title || 'Unassigned',
      course: String(b.course?._id || ''),
    }));
  }),
);

export default router;
