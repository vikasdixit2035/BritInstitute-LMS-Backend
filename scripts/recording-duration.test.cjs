const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readMp4DurationUs, getTrustedRecordingDurationUs } = require('../dist/services/recordingDuration.service');
const box = (type, payload) => {
  const out = Buffer.alloc(8);
  out.writeUInt32BE(payload.length + out.length);
  out.write(type, 4);
  return Buffer.concat([out, payload]);
};
const movie = (ticks, version = 0, fragmented = false) => {
  const header = Buffer.alloc(version ? 32 : 20);
  header[0] = version;
  header.writeUInt32BE(1000, version ? 20 : 12);
  if (version) header.writeBigUInt64BE(BigInt(ticks), 24);
  else header.writeUInt32BE(ticks, 16);
  return box('moov', Buffer.concat([box('mvhd', header), box('trak', Buffer.alloc(0)),
    ...(fragmented ? [box('mvex', Buffer.alloc(0))] : [])]));
};
const readBuffer = bytes => (offset, length) => Promise.resolve(bytes.subarray(offset, offset + length));

test('server reads exact MP4 header duration for standard and large-duration headers', async () => {
  assert.equal(await readMp4DurationUs(readBuffer(movie(20_015))), 20_015_000);
  assert.equal(await readMp4DurationUs(readBuffer(movie(120_320, 1))), 120_320_000);
  assert.equal(await readMp4DurationUs(readBuffer(movie(120_320, 1, true))), null);
  assert.equal(await readMp4DurationUs(readBuffer(Buffer.from('not a video'))), null);
});

test('the bounded HTTP reader can probe a tail movie box without downloading the media', async t => {
  const bytes = Buffer.concat([box('mdat', Buffer.alloc(180_000)), movie(20_000)]);
  const requests = [];
  t.mock.method(global, 'fetch', async (_url, opts) => {
    const [, first, last] = opts.headers.Range.match(/^bytes=(\d+)-(\d+)$/);
    const start = Number(first);
    const end = Math.min(Number(last), bytes.length - 1);
    requests.push([start, end]);
    return new Response(bytes.subarray(start, end + 1), { status: 206, headers: {
      'Content-Range': `bytes ${start}-${end}/${bytes.length}`, 'Content-Type': 'video/mp4',
    } });
  });
  assert.equal(await getTrustedRecordingDurationUs({ _id: 'tail-fixture', videoUrl: 'https://example.test/video.mp4' }, 'tail'), 20_000_000);
  assert.equal(requests.length, 2);
  assert.ok(requests[1][0] >= 180_000);
});
