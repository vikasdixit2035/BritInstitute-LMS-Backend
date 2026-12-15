import { execFile } from 'child_process';
import { Knowledge } from '../models/AITutor.model';
import { TutorError } from './aiGroq';

// Apply the same screening to each complete field before any excerpt is shortened.
const privacyPatterns = [
  /@|\b(?:email|phone|mobile|passport|credit card|debit card|cvv|iban|otp|password|passcode)\b/i,
  /(?:\d[ .()-]?){9}|(?:https?:\/\/)\S+[?]|\b[a-f0-9]{24}\b/i,
  /(?:secret|token|api[_ -]?key)\s*[:=]|Bearer\s+|(?:sk-|gsk_|AKIA|eyJ)[\w.-]{8,}|BEGIN .*PRIVATE KEY/i,
  /\b(?:my|his|her|their|student['’]?s?|learner['’]?s?)\s+(?:(?:full|legal|first|last)\s+)?name\b|\b(?:full[ _-]?name|name(?=\s*[:=])|call me|i am named)\b/i,
  /\b(?:I'm|I’m|I am|This is)\s+\p{Lu}[\p{L}'’-]+\s+\p{Lu}[\p{L}'’-]+/u,
  /\b(?:my|home|postal|residential|mailing|permanent|current)\s+address\b|\baddress\s*[:=]|\b(?:reside|residing|live|living|located)\s+(?:at|in)\b/i,
  /\b\d{1,5}[a-z]?\s+(?:[\p{L}.'-]+\s+){1,5}(?:street|st|road|rd|lane|ln|ave|avenue|drive|dr|blvd|boulevard|close|way|nagar|marg)\b/iu,
  /\b(?:house|flat|apartment|plot|unit)\s*(?:no\.?|number|#)?\s*\d|\b[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}\b/i,
  /\b(?:student|learner|college|university|enrol[l]?ment|registration|admission|roll|matriculation)[\s_-]*(?:id|identifier|no\.?|number|code)\b|\b(?:STU|STD|BRIT|LMS)[-_/ ]?\d{3,}\b/i,
  /(?:मेरा (?:पूरा )?नाम|मेरा पता|छात्र आईडी|mera (?:poora )?(?:naam|pata)|mera ghar)/i,
];

const normalize = (v: string) =>
  v
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

export function sensitive(value: string, identifiers: string[] = []) {
  const text = normalize(value);
  const compact = (v: string) =>
    normalize(v)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '');
  const comparable = compact(text);
  return (
    privacyPatterns.some((pattern) => pattern.test(text)) ||
    identifiers.some((id) => {
      const key = compact(id);
      return key.length >= 3 && comparable.includes(key);
    })
  );
}
const terms = (value: string) =>
  [...new Set(value.toLowerCase().match(/[\p{L}\p{M}\d_]{2,}/gu) || [])].filter(
    (t) => !['the', 'is', 'of', 'an', 'and', 'how', 'what', 'to', 'in', 'explain'].includes(t),
  );

async function pdf(data: Buffer) {
  if (data.subarray(0, 5).toString() !== '%PDF-') throw new Error();
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      'pdftotext',
      ['-f', '1', '-l', '100', '-', '-'],
      { timeout: 8000, maxBuffer: 500000, env: { PATH: '/usr/bin:/bin' } },
      (err, text) => (err ? reject(err) : resolve(text)),
    );
    child.stdin?.on('error', () => {}).end(data);
  });
}
export async function indexDocument(
  scope: { batch?: string; course?: string },
  title: string,
  kind: string,
  data: string,
) {
  const doc = await Knowledge.create({ ...scope, title, kind, status: 'Indexing', enabled: false });
  try {
    const text = kind === 'PDF' ? await pdf(Buffer.from(data, 'base64')) : data;
    if (text.length > 500000 || !text.trim() || text.includes('\0')) throw new Error();
    const parts = text.match(/[^\n]{1,850}/gu) || [];
    if (parts.length > 4000) throw new Error();
    for (const part of parts) {
      const words = terms(part);
      if (words.length) doc.chunks.push({ text: part, terms: words });
    }
    if (!doc.chunks.length) throw new Error();
    doc.status = 'Indexed';
    await doc.save();
    if (!(await Knowledge.exists({ _id: doc.id, 'chunks.0.terms.0': { $exists: true } })))
      throw new Error();
  } catch {
    await Knowledge.updateOne(
      { _id: doc.id },
      { $set: { status: 'Failed', chunks: [], enabled: false } },
    );
    throw new TutorError(422, 'Indexing failed. Check file type, size and readable text.');
  }
}

export async function retrieve(batch: string, course: string, question: string) {
  const words = terms(question).slice(0, 40);
  return Knowledge.aggregate<{ title: string; text: string; share: boolean }>([
    {
      $match: {
        enabled: true,
        status: 'Indexed',
        $or: [{ batch }, { course }],
        'chunks.terms': { $in: words },
      },
    },
    { $unwind: '$chunks' },
    {
      $project: {
        title: 1,
        share: 1,
        text: '$chunks.text',
        score: { $size: { $setIntersection: ['$chunks.terms', words] } },
      },
    },
    { $match: { score: { $gt: 0 } } },
    { $sort: { score: -1 } },
    { $limit: 3 },
  ]);
}
