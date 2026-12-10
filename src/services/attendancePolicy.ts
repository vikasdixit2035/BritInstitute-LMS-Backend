export const NEW_ATTENDANCE_PERCENT = 30;

export const meetsAttendanceThreshold = (observed: number, duration: number, percent: number) =>
  Number.isFinite(observed) && Number.isFinite(duration) && observed > 0 && duration > 0 &&
  observed * 100 >= duration * percent;
