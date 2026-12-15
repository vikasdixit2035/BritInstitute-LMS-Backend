import { Ledger } from '../models/AITutor.model';
import { TutorError, exhausted } from './aiGroq';

const day = 86400000;
export async function budget(learner: string, limits: { global: number; student: number }) {
  const now = Date.now();
  const ledger = await Ledger.findById('groq').lean();
  const entries = (ledger?.entries || []).filter((e) => e.time! > now - day);
  const own = entries.filter((e) => e.learner === learner);
  const minute = entries.filter((e) => e.time! > now - 60000);
  const sum = (rows: typeof entries) => rows.reduce((n, e) => n + e.tokens!, 0);
  return {
    entries,
    now,
    revision: ledger?.revision,
    pause: ledger?.pause || 0,
    remaining: Math.max(0, Math.min(limits.global - entries.length, limits.student - own.length)),
    requests: minute.length,
    tokens: sum(entries),
    minuteTokens: sum(minute),
  };
}

export async function reserve(
  learner: string,
  id: string,
  tokens: number,
  limits: { global: number; student: number },
) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const b = await budget(learner, limits);
    if (
      b.entries.some(
        (e) => e.id === id || (e.learner === learner && e.active && e.time! > b.now - 60000),
      )
    )
      throw new TutorError(409, 'Duplicate or pending question.');
    if (!b.remaining || b.tokens + tokens > 190000 || b.pause > b.now)
      throw new TutorError(429, exhausted);
    if (b.requests >= 9 || b.minuteTokens + tokens > 7600)
      throw new TutorError(429, 'Please wait a minute before asking again.');
    const entries = [...b.entries, { id, learner, time: b.now, tokens, active: true }];
    if (b.revision === undefined) {
      try {
        await Ledger.create({ _id: 'groq', revision: 1, entries });
        return;
      } catch (e: any) {
        if (e.code !== 11000) throw e;
      }
    } else if (
      (
        await Ledger.updateOne(
          { _id: 'groq', revision: b.revision },
          { $set: { entries }, $inc: { revision: 1 } },
        )
      ).modifiedCount
    )
      return;
  }
  throw new TutorError(429, 'Tutor is busy. Please try later.');
}

export async function settle(id: string, tokens: number | null, retry: number) {
  await Ledger.updateOne(
    { _id: 'groq', 'entries.id': id },
    {
      $inc: { revision: 1 },
      $set: {
        'entries.$.active': false,
        ...(tokens && tokens > 0 ? { 'entries.$.tokens': tokens } : {}),
      },
      ...(retry > 0 ? { $max: { pause: Date.now() + retry * 1000 } } : {}),
    },
  );
}
