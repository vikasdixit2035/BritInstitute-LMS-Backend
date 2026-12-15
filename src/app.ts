import express, { Application, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { config, validateRuntimeConfig } from './config/env';
import { connectDB } from './config/db';
import authRoutes from './routes/auth.routes';
import adminRoutes from './routes/admin.routes';
import liveClassRoutes from './routes/liveClass.routes';
import recordedRoutes from './routes/recorded.routes';
import assignmentRoutes from './routes/assignment.routes';
import batchRoutes from './routes/batch.routes';
import bookingRoutes from './routes/booking.routes';
import curriculumRoutes from './routes/curriculum.routes';
import superAdminRoutes from './routes/superadmin.routes';
import zoomWebhookRoutes from './routes/zoomWebhook.routes';
import studentPortalRoutes from './routes/studentPortal.routes';
import foundationRoutes from './routes/foundation.routes';
import studyMaterialRoutes from './routes/studyMaterial.routes';
import projectRoutes from './routes/project.routes';
import placementDriveRoutes from './routes/placementDriveRoutes';
import chatbotRoutes from './routes/chatbot.routes';
import { startAttendanceJob } from './jobs/attendance.job';
import { startLearnerEngagementJob } from './jobs/learnerEngagement.job';
import { startBookingEmailJob } from './jobs/bookingEmail.job';
import { startClassFeedbackJob } from './jobs/classFeedback.job';
import classFeedbackRoutes from './routes/classFeedback.routes';
import studentSuccessRoutes from './routes/studentSuccess.routes';
import aiAssistantRoutes from './routes/aiAssistant.routes';
import operationsRoutes from './routes/operations.routes';

export const app: Application = express();

const allowedOrigins = Array.from(new Set([
  config.frontendUrl,
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
  'http://127.0.0.1:5175',
]));

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(helmet());
app.use(cors({
  origin: allowedOrigins,
  credentials: true,
}));
app.use('/api/zoom/webhook', express.raw({ type: 'application/json' }), zoomWebhookRoutes);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
if (config.nodeEnv === 'development') {
  app.use(morgan('dev'));
}

// ─── Health Check ─────────────────────────────────────────────────────────────
app.get('/', (_req: Request, res: Response) => {
  res.json({ status: 'ok', message: 'Brit Institute LMS API', version: '1.0.0' });
});

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/live-classes', liveClassRoutes);
app.use('/api/recorded', recordedRoutes);
app.use('/api/assignments', assignmentRoutes);
app.use('/api/admin/batches', batchRoutes);
app.use('/api/sessions', bookingRoutes);
app.use('/api/curriculums', curriculumRoutes);
app.use('/api/superadmin', superAdminRoutes);
app.use('/api/student-portal', studentPortalRoutes);
app.use('/api/foundation', foundationRoutes);
app.use('/api/study-materials', studyMaterialRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/placement-drive', placementDriveRoutes);
app.use('/api/chatbot', chatbotRoutes);
app.use('/api/class-feedback', classFeedbackRoutes);
app.use('/api/student-success', studentSuccessRoutes);
app.use('/api/ai-assistant', aiAssistantRoutes);
app.use('/api/operations', operationsRoutes);

// ─── 404 ──────────────────────────────────────────────────────────────────────
app.use((_req: Request, res: Response) => {
  res.status(404).json({ success: false, message: 'Route not found' });
});

// ─── Start ────────────────────────────────────────────────────────────────────
const start = async (): Promise<void> => {
  validateRuntimeConfig();
  await connectDB();
  startAttendanceJob();
  startLearnerEngagementJob();
  startBookingEmailJob();
  startClassFeedbackJob();
  app.listen(config.port, () => {
    console.log(`🚀 Server running on http://localhost:${config.port}`);
    console.log(`🌍 Environment: ${config.nodeEnv}`);
  });
};

if (require.main === module) {
  start().catch((err) => {
    console.error('❌ Failed to start server:', err);
    process.exit(1);
  });
}
