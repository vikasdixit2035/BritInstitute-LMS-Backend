import { createHmac, timingSafeEqual } from 'crypto';
import type { IBooking } from '../models/Booking.model';

export interface BookingApprovalClaims {
  id: string;
  emailId: string;
  exp: number;
}

const secret = (): string => {
  const value = process.env.BOOKING_APPROVAL_SECRET || '';
  if (!/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error('BOOKING_APPROVAL_SECRET must contain 64 hexadecimal characters');
  }
  return value;
};

const sign = (body: string): string =>
  createHmac('sha256', Buffer.from(secret(), 'hex'))
    .update(body).digest('base64url');

export const latestConfirmationId = (booking: IBooking): string | undefined => {
  const emails = booking.emailNotifications || [];
  for (let i = emails.length - 1; i >= 0; i--) {
    if (emails[i].kind === 'confirmation' && emails[i].audience === 'office') {
      return String(emails[i]._id);
    }
  }
  return undefined;
};

export const buildBookingApprovalUrl = (
  booking: IBooking, emailId: string
): string | undefined => {
  if (!process.env.BOOKING_APPROVAL_URL || !process.env.BOOKING_APPROVAL_SECRET) {
    return undefined;
  }
  if (booking.status !== 'pending' || latestConfirmationId(booking) !== emailId) {
    return undefined;
  }
  const url = new URL(process.env.BOOKING_APPROVAL_URL);
  if (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error('BOOKING_APPROVAL_URL must use HTTPS outside localhost');
  }
  const body = Buffer.from(JSON.stringify({
    id: String(booking._id), emailId, exp: booking.dateTime.getTime(),
  })).toString('base64url');
  url.searchParams.set('token', `${body}.${sign(body)}`);
  return url.toString();
};

export const verifyBookingApprovalToken = (token: unknown): BookingApprovalClaims | null => {
  if (typeof token !== 'string' || token.length > 1024 ||
      !/^[\w-]+\.[\w-]+$/.test(token)) return null;
  try {
    const [body, signature] = token.split('.');
    const expected = Buffer.from(sign(body));
    const received = Buffer.from(signature);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!/^[a-f0-9]{24}$/i.test(claims.id) || !/^[a-f0-9]{24}$/i.test(claims.emailId) ||
        !Number.isSafeInteger(claims.exp) || claims.exp <= Date.now()) return null;
    return claims as BookingApprovalClaims;
  } catch { return null; }
};
