import type { ILectureProgress } from '../models/LectureProgress.model';

export const CONTENT_UNITS_PER_SECOND = 1_000_000;
export type WatchedRange = [number, number];
type StoredCoverage = Pick<ILectureProgress, 'coverageMediaVersion' | 'coverageDurationUs' |
  'watchedRanges' | 'coveredContentUs' | 'isCompleted'>;

export const mergeWatchedRanges = (ranges: number[][], durationUs: number): WatchedRange[] => {
  const bounded = ranges
    .filter(([start, end]) => Number.isSafeInteger(start) && Number.isSafeInteger(end))
    .map(([start, end]): WatchedRange => [Math.max(0, start), Math.min(durationUs, end)])
    .filter(([start, end]) => end > start)
    .sort(([a], [b]) => a - b);
  const merged: WatchedRange[] = [];
  for (const [start, end] of bounded) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
};

export const recordingCoverage = (
  previous: StoredCoverage | null | undefined,
  mediaVersion: string,
  durationUs?: number | null,
  attendanceThresholdPercent?: number,
) => {
  const sameMedia = previous?.coverageMediaVersion === mediaVersion;
  const duration = durationUs === undefined ? (sameMedia ? previous?.coverageDurationUs : undefined) : durationUs;
  const compatible = sameMedia && duration && duration === previous?.coverageDurationUs;
  const ranges = compatible ? previous?.watchedRanges ?? [] : [];
  const covered = compatible ? previous?.coveredContentUs ?? 0 : 0;
  let nextMissingUs = 0;
  for (const [start, end] of ranges) {
    if (start > nextMissingUs) break;
    nextMissingUs = Math.max(end, nextMissingUs);
  }
  const completed = Boolean(duration && nextMissingUs >= duration && covered === duration);
  return {
    coveragePolicy: attendanceThresholdPercent ? 'verified_percentage' as const : 'full_video' as const,
    durationSeconds: duration ? duration / CONTENT_UNITS_PER_SECOND : null,
    uniqueWatchedSeconds: covered / CONTENT_UNITS_PER_SECOND,
    completionPercentage: duration ? completed ? 100 : Math.min(99.99, Math.floor(covered / duration * 10_000) / 100) : null,
    fullVideoCompleted: completed,
    historicalCompletion: previous?.isCompleted === true && !completed,
    nextUnwatchedSeconds: completed ? null : nextMissingUs / CONTENT_UNITS_PER_SECOND,
  };
};
