import cron from 'node-cron';
import { evaluateLearnerEngagement } from '../services/learnerEngagement.service';
import { reconcileMentoringAttendance } from '../services/mentoringAttendance.service';

export function startLearnerEngagementJob() {
  const evaluate = () => {
    void reconcileMentoringAttendance().catch(() => console.error('Mentoring attendance reconciliation failed'))
      .then(() => evaluateLearnerEngagement()).catch(() => console.error('Learner engagement evaluation failed'));
  };
  cron.schedule('10 * * * *', evaluate, { timezone: 'Europe/London' });
  evaluate();
}
