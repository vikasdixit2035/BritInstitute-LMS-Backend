import cron from 'node-cron';
import { canSendSessionEmail } from '../services/resend.service';
import { processDueBookingEmails } from '../services/bookingEmail.service';

export const startBookingEmailJob = (): void => {
  if (!canSendSessionEmail()) {
    console.warn('Session emails disabled: production email transport is unavailable. Booking emails remain queued.');
    return;
  }
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await processDueBookingEmails();
    } catch {
      console.error('Session email job failed; pending deliveries will be retried.');
    } finally {
      running = false;
    }
  };
  cron.schedule('* * * * *', run);
  void run();
};
