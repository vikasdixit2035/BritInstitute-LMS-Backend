'use strict';

const { config, hasZoomApiCredentials, validateRuntimeConfig } = require('../dist/config/env');

try {
  if (config.nodeEnv !== 'production') throw new Error('Run with NODE_ENV=production.');
  validateRuntimeConfig();
  if (!hasZoomApiCredentials() || !config.zoom.webhookSecretToken) {
    throw new Error('Production Zoom API and webhook configuration is required');
  }
  if (!/^mongodb(?:\+srv)?:\/\//i.test(config.mongoUri)) throw new Error('MONGO_URI must use a MongoDB connection scheme.');
  if (!/^mongodb(?:\+srv)?:\/\/[^/?]+\/[^?\/]+/i.test(config.mongoUri)) {
    throw new Error('MONGO_URI must identify the approved database explicitly.');
  }
  if (config.zoomMentoringAttendanceFrom && (
    !Number.isFinite(Date.parse(config.zoomMentoringAttendanceFrom)) ||
    new Date(config.zoomMentoringAttendanceFrom).toISOString() !== config.zoomMentoringAttendanceFrom
  )) throw new Error('ZOOM_MENTORING_ATTENDANCE_FROM must be an exact ISO UTC timestamp.');
  console.log(JSON.stringify({
    requiredConfigurationValid: true,
    outboundEmailConfigured: Boolean(config.resendApiKey),
    batchArchivePinConfigured: Boolean(config.batchArchivePin),
    zoomStudentRegistrationEnabled: config.zoom.registrationEnabled,
    automaticMentoringAttendanceEnabled: Boolean(config.zoomMentoringAttendanceFrom),
    attendanceHistoryCutoffEnabled: config.attendanceHistoryCutoff !== undefined,
    customRecordingDirectoryConfigured: Boolean(process.env.RECORDING_MEDIA_DIR?.trim()),
  }, null, 2));
} catch (error) {
  // Validator errors contain variable names and requirements only.
  console.error(error.message);
  process.exitCode = 1;
}
