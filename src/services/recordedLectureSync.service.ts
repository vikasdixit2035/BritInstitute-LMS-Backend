import { NEW_ATTENDANCE_PERCENT } from './attendancePolicy';
import { matchZoomOccurrence, occurrenceMatchesClass } from './zoomOccurrence.service';
import { ILiveClass } from '../models/LiveClass.model';
import { RecordedLecture } from '../models/RecordedLecture.model';
import { LiveClass } from '../models/LiveClass.model';
import {
  getZoomMeetingRecordings,
  listZoomPastOccurrences,
  ZoomApiError,
  ZoomRecordingFile,
  ZoomRecordingsResponse,
} from './zoom.service';

const recordingPriority = (file: ZoomRecordingFile): number => {
  const type = String(file.recording_type || '').toLowerCase();
  const extension = String(file.file_extension || file.file_type || '').toLowerCase();

  if (extension === 'mp4' && type.includes('shared_screen_with_speaker_view')) return 0;
  if (extension === 'mp4' && type.includes('shared_screen')) return 1;
  if (extension === 'mp4' && type.includes('active_speaker')) return 2;
  if (extension === 'mp4' && type.includes('gallery_view')) return 3;
  if (extension === 'mp4') return 4;
  return 10;
};

const pickBestRecordingFile = (recording: ZoomRecordingsResponse): ZoomRecordingFile | null => {
  const files = (recording.recording_files || [])
    .filter((file) => {
      const status = String(file.status || 'completed').toLowerCase();
      const extension = String(file.file_extension || file.file_type || '').toLowerCase();
      return status === 'completed' && extension === 'mp4' && Boolean(file.download_url);
    })
    .sort((a, b) => recordingPriority(a) - recordingPriority(b));

  return files[0] || null;
};

export const syncRecordedLectureForLiveClass = async (liveClass: ILiveClass): Promise<void> => {
  const title = `${liveClass.classNumber} - ${liveClass.topic}`;
  const existing = await RecordedLecture.findOne({ liveClass: liveClass._id });

  if (existing?.archivedAt) return;

  if (existing?.recordingSource === 'manual') {
    existing.batch = liveClass.batch;
    existing.order = new Date(liveClass.scheduledAt).getTime();
    await existing.save();
    return;
  }

  if (existing?.recordingSource === 'zoom' && existing.recordingStatus === 'available' && existing.zoomDownloadUrl) {
    existing.batch = liveClass.batch;
    existing.title = title;
    existing.order = new Date(liveClass.scheduledAt).getTime();
    existing.uploadedBy = liveClass.createdBy;
    await existing.save();
    return;
  }

  await RecordedLecture.findOneAndUpdate(
    existing ? { _id: existing._id, updatedAt: existing.updatedAt, archivedAt: { $exists: false } }
      : { liveClass: liveClass._id, archivedAt: { $exists: false }, recordingSource: { $ne: 'manual' } },
    {
      ...(!existing ? { $setOnInsert: { attendanceThresholdPercent: NEW_ATTENDANCE_PERCENT } } : {}),
      batch: liveClass.batch,
      liveClass: liveClass._id,
      title,
      description: 'Zoom recording will be attached automatically after the session is completed and Zoom finishes processing.',
      videoUrl: liveClass.meetingLink,
      videoType: 'zoom',
      recordingSource: 'zoom',
      recordingStatus: 'pending',
      order: new Date(liveClass.scheduledAt).getTime(),
      uploadedBy: liveClass.createdBy,
    },
    { upsert: !existing, new: true, setDefaultsOnInsert: true }
  );
};

export const syncZoomRecordingForLiveClass = async (
  liveClass: ILiveClass,
  recordingPayload?: ZoomRecordingsResponse
): Promise<boolean> => {
  const existing = await RecordedLecture.findOne({ liveClass: liveClass._id });
  if (existing?.archivedAt || (existing?.recordingSource === 'manual' && existing.videoType !== 'zoom')) return false;

  let occurrenceUuid = liveClass.zoomMeetingUuid;
  let recording = recordingPayload;
  if (!recording && occurrenceUuid) {
    try {
      recording = await getZoomMeetingRecordings(occurrenceUuid);
    } catch (error) {
      if (!(error instanceof ZoomApiError) || error.status !== 404 || liveClass.zoomOccurrenceVerifiedAt) throw error;
    }
  }

  if (!recording && !liveClass.zoomOccurrenceVerifiedAt && liveClass.zoomMeetingId) {
    const occurrence = matchZoomOccurrence(liveClass, await listZoomPastOccurrences(liveClass.zoomMeetingId));
    if (occurrence) {
      const related = await LiveClass.find({ zoomMeetingId: liveClass.zoomMeetingId });
      const matching = related.filter(candidate => occurrenceMatchesClass(candidate, occurrence.start_time));
      if (matching.length === 1 && String(matching[0]._id) === String(liveClass._id)) {
        occurrenceUuid = occurrence.uuid;
        recording = await getZoomMeetingRecordings(occurrenceUuid);
      }
    }
  }

  if (!recording || !occurrenceUuid) return false;
  if (await LiveClass.exists({ _id: { $ne: liveClass._id }, zoomMeetingUuid: occurrenceUuid })) return false;
  if ((recording.uuid && recording.uuid !== occurrenceUuid) ||
      (recording.id && liveClass.zoomMeetingId && String(recording.id) !== liveClass.zoomMeetingId)) return false;

  // A manual replacement or archive that happened while Zoom was being queried takes priority.
  const writable = existing ? {
    _id: existing._id, updatedAt: existing.updatedAt, archivedAt: { $exists: false },
  } : { liveClass: liveClass._id, archivedAt: { $exists: false }, recordingSource: { $ne: 'manual' } };

  const bestFile = pickBestRecordingFile(recording);

  if (!bestFile && existing?.recordingStatus === 'available') return false;
  if (!bestFile) {
    await RecordedLecture.findOneAndUpdate(
      writable,
      {
        ...(!existing ? { $setOnInsert: { attendanceThresholdPercent: NEW_ATTENDANCE_PERCENT } } : {}),
        batch: liveClass.batch,
        liveClass: liveClass._id,
        title: `${liveClass.classNumber} - ${liveClass.topic}`,
        description: 'Zoom recording is still processing. The video will appear automatically when Zoom provides the MP4 file.',
        videoUrl: recording.share_url || liveClass.meetingLink,
        videoType: 'zoom',
        recordingSource: 'zoom',
        recordingStatus: 'pending',
        zoomRecordingMeetingId: String(recording.id || liveClass.zoomMeetingId || ''),
        zoomShareUrl: recording.share_url,
        zoomDownloadUrl: undefined,
        zoomPlayUrl: undefined,
        order: new Date(liveClass.scheduledAt).getTime(),
        uploadedBy: liveClass.createdBy,
      },
      { upsert: !existing, new: true, setDefaultsOnInsert: true }
    );
    return false;
  }

  const title = `${liveClass.classNumber} - ${liveClass.topic}`;
  const saved = await RecordedLecture.findOneAndUpdate(
    writable,
    {
      ...(!existing ? { $setOnInsert: { attendanceThresholdPercent: NEW_ATTENDANCE_PERCENT } } : {}),
      batch: liveClass.batch,
      liveClass: liveClass._id,
      title,
      description: 'Zoom cloud recording imported automatically for this scheduled live class.',
      videoUrl: bestFile.download_url || recording.share_url || liveClass.meetingLink,
      videoType: 'zoom',
      recordingSource: 'zoom',
      recordingStatus: 'available',
      zoomRecordingFileId: bestFile.id,
      zoomRecordingMeetingId: String(recording.id || liveClass.zoomMeetingId || ''),
      zoomDownloadUrl: bestFile.download_url,
      zoomPlayUrl: bestFile.play_url,
      zoomShareUrl: recording.share_url,
      recordingStartedAt: bestFile.recording_start ? new Date(bestFile.recording_start) : undefined,
      recordingCompletedAt: bestFile.recording_end ? new Date(bestFile.recording_end) : new Date(),
      order: new Date(liveClass.scheduledAt).getTime(),
      uploadedBy: liveClass.createdBy,
    },
    { upsert: !existing, new: true, setDefaultsOnInsert: true }
  );

  return Boolean(saved);
};

export const syncPendingZoomRecordings = async (): Promise<{ checked: number; imported: number }> => {
  const pendingLectures = await RecordedLecture.find({
    liveClass: { $exists: true },
    archivedAt: { $exists: false },
    $or: [
      { recordingSource: 'zoom', recordingStatus: 'pending' },
      { recordingStatus: { $exists: false } },
      { recordingSource: 'manual', videoType: 'zoom' },
      { recordingSource: 'zoom', recordingStatus: 'available', zoomDownloadUrl: { $exists: false } },
      { recordingSource: 'zoom', recordingStatus: 'available', zoomDownloadUrl: '' },
    ],
  }).select('liveClass');
  const liveClassIds = pendingLectures.map((lecture) => lecture.liveClass).filter(Boolean);
  if (liveClassIds.length === 0) return { checked: 0, imported: 0 };

  const liveClasses = await LiveClass.find({
    _id: { $in: liveClassIds },
    zoomMeetingId: { $exists: true, $ne: '' },
    status: 'ended',
  });

  let imported = 0;
  for (const liveClass of liveClasses) {
    try {
      const didImport = await syncZoomRecordingForLiveClass(liveClass);
      if (didImport) imported += 1;
    } catch (err) {
      if (err instanceof ZoomApiError && [404, 429].includes(err.status)) {
        console.warn(`Zoom recording sync skipped for live class ${liveClass._id}: ${err.message}`);
        continue;
      }
      console.warn(`Zoom recording sync failed for live class ${liveClass._id}:`, err);
    }
  }

  return { checked: liveClasses.length, imported };
};
