import { open } from 'node:fs/promises';
import type { IRecordedLecture } from '../models/RecordedLecture.model';
import { findLocalZoomRecording, isVideoStreamResponse } from './recordingPlayback.service';
import { fetchZoomRecordingFile } from './zoom.service';

type ReadBytes = (offset: number, length: number) => Promise<Buffer>;
const probeLimit = 64 * 1024;
const maxVideoUs = 86_400 * 1_000_000;

const boxHeader = (bytes: Buffer) => {
  if (bytes.length < 8) return null;
  const size32 = bytes.readUInt32BE(0);
  const type = bytes.toString('ascii', 4, 8);
  const header = size32 === 1 ? 16 : 8;
  if (bytes.length < header) return null;
  const size = size32 === 1 ? Number(bytes.readBigUInt64BE(8)) : size32;
  if (!Number.isSafeInteger(size) || size < header) return null;
  return { size, type, header };
};

const movieDurationUs = (header: Buffer): number | null => {
  const version = header[0];
  if (version !== 0 && version !== 1) return null;
  const offset = version === 1 ? 20 : 12;
  if (header.length < offset + (version === 1 ? 12 : 8)) return null;
  const scale = header.readUInt32BE(offset);
  const ticks = version === 1 ? header.readBigUInt64BE(offset + 4) : BigInt(header.readUInt32BE(offset + 4));
  if (!scale || !ticks) return null;
  const units = Number((ticks * 1_000_000n + BigInt(scale) / 2n) / BigInt(scale));
  return units > 0 && units <= maxVideoUs ? units : null;
};

// Bounded ISO BMFF metadata scan. Skip media payloads by box size, including tail moov files.
export const readMp4DurationUs = async (read: ReadBytes): Promise<number | null> => {
  let offset = 0;
  for (let top = 0; top < 12; top++) {
    const box = boxHeader(await read(offset, 16));
    if (!box || !Number.isSafeInteger(offset + box.size)) return null;
    const end = offset + box.size;
    if (box.type === 'moov') {
      let childOffset = offset + box.header;
      let duration: number | null = null;
      let hasTrack = false;
      for (let child = 0; child < 24 && childOffset + 8 <= end; child++) {
        const inner = boxHeader(await read(childOffset, Math.min(16, end - childOffset)));
        if (!inner || childOffset + inner.size > end) return null;
        if (inner.type === 'trak') hasTrack = true;
        if (inner.type === 'mvex') return null; // fragmented timelines require a different probe
        if (inner.type === 'mvhd') {
          duration = movieDurationUs(await read(childOffset + inner.header, Math.min(32, inner.size - inner.header)));
        }
        childOffset += inner.size;
      }
      return hasTrack && childOffset === end ? duration : null;
    }
    offset = end;
  }
  return null;
};

const httpReader = (fetchRange: (start: number, end: number) => Promise<Response>): ReadBytes => {
  let cachedStart = 0;
  let cached = Buffer.alloc(0);
  let requests = 0;
  return async (start, length) => {
    if (start < cachedStart || start + length > cachedStart + cached.length) {
      if (++requests > 12) return Buffer.alloc(0);
      const response = await fetchRange(start, start + probeLimit - 1);
      const range = response.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/i);
      if (!isVideoStreamResponse(response) ||
          (response.status === 206 ? Number(range?.[1]) !== start : response.status !== 200 || start !== 0)) {
        await response.body?.cancel();
        return Buffer.alloc(0);
      }
      const reader = response.body!.getReader();
      const parts: Buffer[] = [];
      let remaining: number = probeLimit;
      try {
        while (remaining > 0) {
          const result = await reader.read();
          if (result.done) break;
          const bytes = Buffer.from(result.value.subarray(0, remaining));
          parts.push(bytes);
          remaining -= bytes.length;
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      cachedStart = start;
      cached = Buffer.concat(parts);
    }
    if (start < cachedStart) return Buffer.alloc(0);
    return cached.subarray(start - cachedStart, start - cachedStart + length);
  };
};

const probeDuration = async (lecture: IRecordedLecture): Promise<number | null> => {
  const zoom = lecture.recordingSource === 'zoom';
  const file = zoom ? await findLocalZoomRecording(lecture.zoomRecordingFileId) : null;
  if (file) {
    const handle = await open(file, 'r');
    try {
      return await readMp4DurationUs(async (offset, length) => {
        const bytes = Buffer.alloc(length);
        const result = await handle.read(bytes, 0, length, offset);
        return bytes.subarray(0, result.bytesRead);
      });
    } finally {
      await handle.close();
    }
  }

  const url = zoom ? lecture.zoomDownloadUrl : lecture.videoUrl;
  if (!url || (!zoom && !/\.mp4(?:$|[?#])/i.test(url))) return null;
  const signal = AbortSignal.timeout(4500);
  return readMp4DurationUs(httpReader((start, end) => {
    const range = `bytes=${start}-${end}`;
    return zoom ? fetchZoomRecordingFile(url, range, signal) :
      fetch(url, { headers: { Range: range }, signal });
  }));
};

const cache = new Map<string, { expires: number; duration: Promise<number | null> }>();
export const getTrustedRecordingDurationUs = (lecture: IRecordedLecture, mediaVersion: string): Promise<number | null> => {
  const key = `${lecture._id}:${mediaVersion}`;
  const existing = cache.get(key);
  if (existing && existing.expires > Date.now()) return existing.duration;
  if (cache.size >= 200) cache.delete(cache.keys().next().value!);
  const entry = { expires: Date.now() + 30 * 60_000, duration: probeDuration(lecture).catch(() => null) };
  cache.set(key, entry);
  void entry.duration.then(duration => {
    if (!duration) entry.expires = Date.now() + 15_000;
  });
  return entry.duration;
};
