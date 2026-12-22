import dotenv from 'dotenv';
dotenv.config();

export const LMS_EMAIL_ORIGIN = 'https://lms.britinstitute.uk';

const attendanceCutoff = process.env.ATTENDANCE_HISTORY_CUTOFF?.trim();
const attendanceCutoffTime = attendanceCutoff ? Date.parse(attendanceCutoff) : NaN;

export const config = {
  port: process.env.PORT || 5001,
  nodeEnv: process.env.NODE_ENV || 'development',
  mongoUri: process.env.MONGO_URI?.trim() || '',
  jwtSecret: process.env.JWT_SECRET?.trim() || '',
  batchArchivePin: process.env.BATCH_ARCHIVE_PIN?.trim() || '',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  inactivityTimeoutMinutes: Number(process.env.INACTIVITY_TIMEOUT_MINUTES || 30),
  engagementHolidays: (process.env.ENGAGEMENT_HOLIDAYS ?? '').split(',').map(value => value.trim())
    .filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value)),
  zoomMentoringAttendanceFrom: process.env.ZOOM_MENTORING_ATTENDANCE_FROM?.trim(),
  attendanceHistoryCutoff: Number.isFinite(attendanceCutoffTime) &&
    new Date(attendanceCutoffTime).toISOString() === attendanceCutoff ? attendanceCutoffTime : undefined,
  liveTestEmailEnabled: process.env.ENABLE_LIVE_TEST_EMAIL === 'true',
  testEmailRecipients: (process.env.TEST_EMAIL_RECIPIENTS || '').split(',')
    .map(email => email.trim().toLowerCase()).filter(Boolean),
  testResendApiKey: process.env.TEST_RESEND_API_KEY?.trim() || '',
  resendApiKey: process.env.RESEND_API_KEY?.trim() || '',
  zoom: {
    accountId: process.env.ZOOM_ACCOUNT_ID?.trim() || '',
    clientId: process.env.ZOOM_CLIENT_ID?.trim() || '',
    clientSecret: process.env.ZOOM_CLIENT_SECRET?.trim() || '',
    registrationEnabled: (process.env.ZOOM_STUDENT_REGISTRATION?.trim().toLowerCase() || 'true') === 'true',
    webhookSecretToken: process.env.ZOOM_WEBHOOK_SECRET_TOKEN?.trim() || '',
  },
};

export const hasZoomApiCredentials = (): boolean =>
  Boolean(config.zoom.accountId && config.zoom.clientId && config.zoom.clientSecret);

export const validateRuntimeConfig = (): void => {
  if (!config.mongoUri) throw new Error('MONGO_URI is required');
  if (config.jwtSecret.length < 32 || /^(.)\1+$/.test(config.jwtSecret)) {
    throw new Error('JWT_SECRET must contain at least 32 characters and be generated securely');
  }
  if (config.nodeEnv === 'production') {
    let frontend: URL | undefined;
    try { if (process.env.FRONTEND_URL) frontend = new URL(config.frontendUrl); } catch { /* handled below */ }
    if (!frontend || frontend.protocol !== 'https:' || frontend.username || frontend.password ||
        config.frontendUrl !== frontend.origin ||
        /^(?:localhost|.*\.localhost|127\..*|0\.0\.0\.0|\[::1\])$/i.test(frontend.hostname)) {
      throw new Error('Production requires FRONTEND_URL to be an explicit HTTPS origin without a trailing slash');
    }
  }
};
