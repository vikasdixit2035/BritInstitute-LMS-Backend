import { createHmac } from 'crypto';
import { config } from '../config/env';
import { TestEmail } from '../models/TestEmail.model';
import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { User } from '../models/User.model';
import { auditEmail, canSendTestEmail, emailFailure, isApprovedTestRecipient, sendTestEmail } from '../services/resend.service';

export async function requestTestEmail(req: AuthRequest, res: Response) {
  const { recipient, requestId } = req.body ?? {};
  const email = typeof recipient === 'string' ? recipient.trim().toLowerCase() : '';
  if (typeof requestId !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(requestId) ||
      !isApprovedTestRecipient(email)) {
    return res.status(400).json({ success: false, message: 'An approved test recipient and UUID request ID are required.' });
  }
  const event = {
    notificationId: requestId.toLowerCase(), type: 'test', trigger: 'superadmin-test-email',
    initiatingUserId: req.user!.id, recipients: [email], attempts: 0,
  };
  if (!canSendTestEmail()) {
    return res.status(503).json({ success: false, message: 'Test email delivery is disabled.' });
  }
  const recipientDigest = createHmac('sha256', config.jwtSecret).update(email).digest('hex');
  try {
    const accounts = await User.find({ email }).collation({ locale: 'en', strength: 2 }).select('_id role');
    const learner = accounts.find(account => account.role === 'student');
    if (learner) {
      auditEmail({ ...event, recipientAccountId: learner.id, status: 'blocked', reason: 'Recipient belongs to a learner account' });
      return res.status(400).json({ success: false, message: 'Recipient is not eligible for test email.' });
    }
    const deliveryEvent = { ...event, recipientAccountId: accounts[0]?.id, attempts: 1 };
    try {
      await TestEmail.create({
        _id: event.notificationId, initiatingUserId: event.initiatingUserId, recipientDigest, status: 'claimed',
      });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const prior = await TestEmail.findOne({
        _id: event.notificationId, initiatingUserId: event.initiatingUserId, recipientDigest,
      });
      if (prior?.status === 'accepted') return res.json({ success: true, providerId: prior.providerId });
      return res.status(409).json({ success: false, message: 'This request ID is already in use. Check its delivery status.' });
    }
    let providerId: string;
    try {
      providerId = await sendTestEmail(email, event.notificationId);
    } catch (error) {
      const reason = emailFailure(error, 1).reason;
      auditEmail({ ...deliveryEvent, status: 'unconfirmed', reason });
      await TestEmail.updateOne({ _id: event.notificationId }, { status: 'unconfirmed', reason });
      return res.status(503).json({ success: false, message: 'Test email delivery could not be confirmed.' });
    }
    auditEmail({ ...deliveryEvent, status: 'accepted', providerId });
    await TestEmail.updateOne({ _id: event.notificationId }, { status: 'accepted', providerId });
    return res.json({ success: true, providerId });
  } catch {
    auditEmail({ ...event, status: 'unconfirmed', reason: 'Test email database operation failed' });
    return res.status(503).json({ success: false, message: 'Test email delivery could not be confirmed.' });
  }
}
