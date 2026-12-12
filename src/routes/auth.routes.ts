import { Router } from 'express';
import { changePassword, getMe, getSessionConfig, heartbeat, login, logoutSession } from '../controllers/auth.controller';
import { authorize, protect } from '../middleware/auth.middleware';
import { requestPasswordReset, resetPassword } from '../controllers/passwordReset.controller';

import { requestTestEmail } from '../controllers/testEmail.controller';

const router = Router();

router.post('/test-email', protect, authorize(['superadmin']), requestTestEmail);
router.get('/session-config', getSessionConfig);
router.post('/login', login);
router.post('/forgot-password', requestPasswordReset);
router.post('/reset-password', resetPassword);
router.get('/me', protect, getMe);
router.put('/password', protect, changePassword);
router.post('/heartbeat', protect, heartbeat);
router.post('/logout', protect, logoutSession);

export default router;
