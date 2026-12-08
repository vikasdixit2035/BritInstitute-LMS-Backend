import { recordingCoverage } from './recordingCoverage.service';
import { recordingMediaVersion } from './recordingProgress.service';
import { getAttendanceRevision } from './attendanceRevision.service';
import { Batch } from '../models/Batch.model';
import { RecordedLecture } from '../models/RecordedLecture.model';
import { loadStudentAttendance, publicAttendanceRow, summarizeAttendance } from './attendanceCalculation.service';

export const buildStudentAttendanceReport = async (studentId: string, batchId?: string) => {
  const attendanceRevision = await getAttendanceRevision(studentId);
  const data = await loadStudentAttendance(studentId);
  const scoped = batchId ? data.rows.filter(row => String(row.cls.batch) === batchId) : data.rows;
  const summary = batchId ? summarizeAttendance(scoped) : data.summary;
  const [batches, recordings] = await Promise.all([
    Batch.find({ _id: { $in: batchId ? [batchId] : data.batchIds } }).select('_id name').lean(),
    RecordedLecture.find(batchId ? { batch: batchId } : { $or: [
      { batch: { $in: [...data.currentIds] } },
      { liveClass: { $in: scoped.map(row => row.classId) } },
      { _id: { $in: data.historicalLectureIds } },
    ] }).select('_id title liveClass batch recordingStatus recordingSource videoUrl videoType zoomRecordingFileId mediaRevision archivedAt order').sort({ order: 1 }).lean(),
  ]);
  const progressByLecture = new Map(data.progressRecords.map(row => [String(row.lecture), row]));
  const batchNames = new Map(batches.map(batch => [String(batch._id), batch.name]));
  const recordingDetails = recordings.map(recording => {
    const progress = progressByLecture.get(String(recording._id));
    const available = recording.recordingStatus === 'available' && !recording.archivedAt;
    const status = progress?.isCompleted ? 'completed' : !available ? 'not_available' :
      (progress?.watchDuration ?? 0) > 0 || (progress?.lastPosition ?? 0) > 0 ? 'in_progress' : 'not_watched';
    return {
      lectureId: String(recording._id), classId: recording.liveClass ? String(recording.liveClass) : null,
      batchId: String(recording.batch), title: recording.title, status, available,
      recordingStatus: recording.recordingStatus, watchDuration: progress?.watchDuration ?? 0,
      verifiedWatchSeconds: progress?.verifiedWatchSeconds ?? 0,
      ...recordingCoverage(progress, recordingMediaVersion(recording)),
      lastPosition: progress?.lastPosition ?? 0, lastProgressUpdate: progress?.updatedAt ?? null,
    };
  });

  const recordingByClass = new Map<string, typeof recordingDetails[number]>();
  for (const recording of recordingDetails) {
    if (recording.classId && (!recordingByClass.has(recording.classId) || recording.status === 'completed')) {
      recordingByClass.set(recording.classId, recording);
    }
  }
  const classes = scoped.map(row => {
    const { cls, record } = row;
    const recording = recordingByClass.get(row.classId);
    return {
      ...publicAttendanceRow(row),
      batchName: batchNames.get(String(cls.batch)) || '',
      classNumber: cls.classNumber, topic: cls.topic, scheduledAt: cls.scheduledAt,
      scheduledDurationMinutes: cls.duration, classStatus: row.cancelled ? 'cancelled' : cls.status,
      isUpcoming: row.upcoming,
      attendance: {
        status: row.liveStatus,
        storedStatus: record?.status ?? null,
        source: record?.attendanceSource ?? null,
        markedAt: record?.markedAt ?? null,
        credit: row.liveStatus === 'present' ? 1 : 0,
        isManualOverride: row.manual,
        manualReason: record?.manualReason ?? null,
        manualMarkedAt: record?.manualMarkedAt ?? null,
        zoomSyncStatus: cls.zoomAttendanceSyncStatus ?? 'unknown',
      },
      live: { status: row.liveStatus, verifiedDurationSeconds: null, canEdit: row.completed },
      recording: recording ? {
        lectureId: recording.lectureId, title: recording.title, status: recording.recordingStatus,
        viewingStatus: row.recorded ? 'completed' : recording.status,
        reportedWatchSeconds: recording.watchDuration,
        verifiedWatchSeconds: recording.verifiedWatchSeconds,
        durationSeconds: recording.durationSeconds,
        uniqueWatchedSeconds: recording.uniqueWatchedSeconds,
        completionPercentage: recording.completionPercentage,
        historicalCompletion: recording.historicalCompletion,
        lastPositionSeconds: recording.lastPosition,
        isCompleted: recording.status === 'completed' || row.recorded,
        progressUpdatedAt: recording.lastProgressUpdate,
      } : null,
      overallCoverage: row.cancelled ? 'cancelled' : row.creditSource ? 'completed' :
        row.liveStatus === 'pending' || row.liveStatus === 'unresolved' ? 'pending' : 'incomplete',
    };
  });
  return {
    studentId, attendanceRevision, batches, scope: batchId ? 'batch' : 'current-and-historical-batches',
    summary: {
      ...summary,
      totalConductedClasses: summary.finishedClasses,
      totalRecordedLectures: recordingDetails.length,
      availableRecordedLectures: recordingDetails.filter(row => row.available).length,
      recordedCompleted: recordingDetails.filter(row => row.status === 'completed').length,
      recordedInProgress: recordingDetails.filter(row => row.status === 'in_progress').length,
      recordedNotWatched: recordingDetails.filter(row => row.status === 'not_watched').length,
      totalWatchSeconds: recordingDetails.reduce((sum, row) => sum + row.watchDuration, 0),
      totalUniqueWatchedSeconds: recordingDetails.reduce((sum, row) => sum + row.uniqueWatchedSeconds, 0),
      creditedClasses: summary.coveredClasses,
      liveCredits: summary.liveAttended,
      recordedCredits: summary.recordedOnlyClasses,
      legacyCredits: classes.filter(row => row.attendance.storedStatus === 'present' &&
        (row.attendance.source === 'legacy' || row.attendance.source === null)).length,
      absentClasses: summary.liveAbsent,
    },
    classes, recordings: recordingDetails,
  };
};
