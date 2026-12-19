// james11 retains other memberships for attendance and non-recording features.
const studentId = '6afdaeddaf46f0abc9563a7a';
const decemberBatchId = '6b004d85d10e8efb07733b6b';

export function recordingBatchLimit(userId: string) {
  return String(userId) === studentId ? decemberBatchId : undefined;
}
