import { Router, Response } from 'express';
import { AuthRequest, protect, authorize } from '../middleware/auth.middleware';
import { superAdminOnly } from '../middleware/admin.middleware';
import { Batch } from '../models/Batch.model';
import { User } from '../models/User.model';
import { Conversation, Knowledge, Settings, Usage } from '../models/AITutor.model';
import { configuration, groq, model, modes, prompt, TutorError, resetSeconds } from '../services/aiGroq';
import { budget, reserve, settle } from '../services/aiQuota';
import { indexDocument, sensitive } from '../services/aiKnowledge';
import { sources, importApproved } from '../services/approvedKnowledge';

import { UserSession } from '../models/UserSession.model';
import { Course } from '../models/Course.model';
import { config } from '../config/env';
import { courseLibrary, lesson, safeContent, courseOnly } from '../services/aiCourseGuard';

const router = Router();
const day = 86400000;
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{24}$/.test(v);
function check(ok: unknown, status = 400, message = 'Invalid tutor request.'): asserts ok {
  if (!ok) throw new TutorError(status, message);
}
function handle(fn: (req: AuthRequest, res: Response) => Promise<unknown>) {
  return async (req: AuthRequest, res: Response) => {
    try {
      check(id(req.user?.id), 403);
      if (req.method !== 'GET' && req.method !== 'DELETE')
        check(req.body && typeof req.body === 'object' && !Array.isArray(req.body));
      const result = await fn(req, res);
      if (!res.destroyed) res.set('Cache-Control', 'no-store').json(result);
    } catch (e) {
      const error = e instanceof TutorError ? e : new TutorError(503, 'Tutor temporarily unavailable.');
      if (!res.destroyed)
        res.status(error.status === 401 ? 503 : error.status).json({ message: error.message });
    }
  };
}
const defaults = {
  enabled: false,
  global: 80,
  student: 5,
  output: 1024,
  modes: Object.keys(modes),
  batches: [] as string[],
  learners: [] as string[],
  blocked: [] as string[],
};
async function settings() {
  const saved = await Settings.findById('settings').lean();
  return {
    ...defaults,
    ...saved,
    global: saved?.global ?? 80,
    student: saved?.student ?? 5,
    output: saved?.output ?? 1024,
  };
}
async function audit(actor: string, action: string, changes: object) {
  await Settings.updateOne(
    { _id: 'settings' },
    {
      ...(action === 'Settings' ? { $set: changes } : { $setOnInsert: defaults }),
      $push: { audit: { $each: [{ actor, action, time: new Date(), changes }], $slice: -100 } },
    },
    { upsert: true },
  );
}
router.use(protect);
router.use(async (req: AuthRequest, res, next) => {
  const user = req.user!;
  const timeout = config.inactivityTimeoutMinutes > 0 ? config.inactivityTimeoutMinutes : 30;
  try {
    if (
      !id(user.sessionId) ||
      !(await UserSession.exists({
        _id: user.sessionId,
        user: user.id,
        role: user.role,
        status: 'active',
        lastActiveAt: { $gt: new Date(Date.now() - timeout * 60000) },
      }))
    ) {
      res.status(401).json({ message: 'Session expired. Please sign in again.' });
      return;
    }
    next();
  } catch {
    res.status(503).json({ message: 'Unable to verify your session.' });
  }
});
router.use('/admin', superAdminOnly);
router.get(
  '/admin/sources/:batch',
  handle(async (req) => {
    check(id(req.params.batch));
    return sources(req.params.batch);
  }),
);
router.post(
  '/admin/sources/:batch',
  handle(async (req) => {
    const { source, kind, approved } = req.body;
    const { batch } = req.params;
    check(
      id(batch) && id(source) && approved === true && ['Curriculum', 'Material', 'Transcript'].includes(kind),
    );
    await audit(req.user!.id, 'Approved source import', { batch, source, kind });
    await importApproved(batch, source, kind);
    return { ok: true };
  }),
);
router.get(
  '/admin',
  handle(async () => {
    const s = await settings();
    const b = await budget('', s);
    const { enabled, verified, configured } = configuration();
    const [batches, students, docs, analytics, votes] = await Promise.all([
      Batch.find({ isActive: true, archivedAt: null }).select('name course').lean(),
      User.find({ role: 'student', isActive: true }).select('name').lean(),
      Knowledge.find().select('-chunks').sort({ createdAt: -1 }).lean(),
      Usage.aggregate([
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  total: { $sum: 1 },
                  tokens: { $sum: '$tokens' },
                  active: { $addToSet: '$learner' },
                },
              },
            ],
            today: [
              { $match: { createdAt: { $gte: new Date(new Date().setUTCHours(0, 0, 0, 0)) } } },
              { $count: 'count' },
            ],
            month: [
              {
                $match: {
                  createdAt: {
                    $gte: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)),
                  },
                },
              },
              { $count: 'count' },
            ],
            ...Object.fromEntries(
              ['topic', 'batch', 'learner', 'status'].map((k) => [k, [{ $sortByCount: '$' + k }]]),
            ),
            recent: [
              { $sort: { createdAt: -1 } },
              { $limit: 1 },
              { $project: { hints: 1, status: 1, createdAt: 1 } },
            ],
            errors: [
              { $match: { status: 'Failed' } },
              { $sort: { createdAt: -1 } },
              { $limit: 10 },
              { $project: { errorCode: 1, createdAt: 1 } },
            ],
          },
        },
      ]),
      Conversation.aggregate([
        { $unwind: '$turns' },
        { $match: { 'turns.feedback': { $type: 'bool' } } },
        { $sortByCount: '$turns.feedback' },
      ]),
    ]);
    return {
      settings: s,
      model,
      available: Object.keys(modes),
      enabled,
      verified,
      configured,
      batches,
      students,
      docs,
      stats: analytics[0],
      votes,
      quota: {
        remaining: Math.max(0, s.global - b.entries.length),
        tokens: b.tokens,
        minute: b.requests,
        pause: b.pause,
      },
    };
  }),
);
router.put(
  '/admin',
  handle(async (req) => {
    const { enabled, global, student, output, modes: selected, batches, learners, blocked } = req.body;
    check(
      typeof enabled === 'boolean' &&
        [global, student, output].every(Number.isInteger) &&
        global >= 1 &&
        global <= 80 &&
        student >= 1 &&
        student <= global &&
        output >= 128 &&
        output <= 1024,
    );
    check(
      Array.isArray(selected) &&
        selected.length <= 10 &&
        selected.every((v) => typeof v === 'string' && Object.keys(modes).includes(v)),
    );
    check([batches, learners, blocked].every((a) => Array.isArray(a) && a.length <= 5000 && a.every(id)));
    await audit(req.user!.id, 'Settings', {
      enabled,
      global,
      student,
      output,
      modes: selected,
      batches,
      learners,
      blocked,
    });
    return { ok: true };
  }),
);
router.post(
  '/admin/docs',
  handle(async (req) => {
    const { batch, course, title, kind, data } = req.body;
    check(
      ((id(batch) && !course) || (id(course) && !batch)) &&
        typeof title === 'string' &&
        title.trim() &&
        title.length <= 120 &&
        ['PDF', 'Notes', 'Curriculum', 'Assignment', 'Transcript', 'Material'].includes(kind) &&
        typeof data === 'string' &&
        data.length > 0 &&
        data.length <= 4000000,
    );
    const scope = batch ? { batch } : { course };
    check(await Batch.exists({ isActive: true, archivedAt: null, ...(batch ? { _id: batch } : { course }) }));
    await audit(req.user!.id, 'Upload', { title, ...scope });
    await indexDocument(scope, title, kind, data);
    return { ok: true };
  }),
);
router.put(
  '/admin/docs/:id',
  handle(async (req) => {
    const { enabled, share } = req.body;
    check(id(req.params.id) && typeof enabled === 'boolean' && typeof share === 'boolean');
    await audit(req.user!.id, 'Document permissions', { id: req.params.id, enabled, share });
    check(
      (await Knowledge.updateOne({ _id: req.params.id, status: 'Indexed' }, { $set: { enabled, share } }))
        .matchedCount,
      404,
    );
    return { ok: true };
  }),
);
router.delete(
  '/admin/docs/:id',
  handle(async (req) => {
    check(id(req.params.id));
    await audit(req.user!.id, 'Remove document', { id: req.params.id });
    await Knowledge.deleteOne({ _id: req.params.id });
    return { ok: true };
  }),
);

router.use(authorize(['student']));
async function access(owner: string) {
  const s = await settings();
  const batches = await Batch.find({ students: owner, isActive: true, archivedAt: null })
    .select('name course')
    .lean();
  const allowed = batches.filter(
    (b) =>
      !s.blocked.includes(owner) &&
      (s.learners.includes(owner) ||
        (!s.learners.length && !s.batches.length) ||
        s.batches.includes(String(b._id))),
  );
  const courses = await Course.find({ _id: { $in: allowed.map((b) => b.course) } })
    .select('title')
    .lean();
  const groups = await Promise.all(
    allowed
      .filter((b) => courses.some((c) => c._id.equals(b.course)))
      .map(async (b) => ({
        ...b,
        courseTitle: courses.find((c) => c._id.equals(b.course))!.title,
        library: await courseLibrary(String(b._id), String(b.course)),
      })),
  );
  return { s, allowed: groups, enabled: s.enabled && configuration().enabled && groups.length > 0 };
}
// Legacy chats lack evidence of which approved documents were used. Never
// expose them automatically after a course reassignment or material revocation.
function historyScope(groups: Awaited<ReturnType<typeof access>>['allowed']) {
  return groups.length
    ? {
        $or: groups.map((group) => ({
          batch: String(group._id),
          course: String(group.course),
          'approvedDocuments.0': { $exists: true },
          approvedDocuments: { $not: { $elemMatch: { $nin: group.library.ids } } },
        })),
      }
    : { _id: { $in: [] } };
}
router.get(
  '/',
  handle(async (req) => {
    const owner = req.user!.id;
    const { s, allowed, enabled } = await access(owner);
    const b = await budget(owner, s);
    const history = await Conversation.find({
      owner,
      ...historyScope(allowed),
      expiresAt: { $gt: new Date() },
    })
      .select('title batch updatedAt')
      .sort({ updatedAt: -1 })
      .lean();
    return {
      enabled,
      batches: allowed.map(({ library, ...batch }) => ({ ...batch, topics: [...library.topics.keys()] })),
      modes: s.modes.filter((mode) => Object.keys(modes).includes(mode)),
      remaining: b.pause > b.now || b.tokens >= 190000 ? 0 : b.remaining,
      history,
    };
  }),
);
async function conversation(owner: string, key: string) {
  check(id(key));
  const { allowed } = await access(owner);
  const doc = await Conversation.findOne({
    _id: key,
    owner,
    ...historyScope(allowed),
    expiresAt: { $gt: new Date() },
  });
  check(doc, 404, 'Conversation unavailable.');
  return doc;
}
function publicChat(doc: Awaited<ReturnType<typeof conversation>>) {
  return { _id: doc._id, batch: doc.batch, title: doc.title, turns: doc.turns };
}
router.get(
  '/chat/:id',
  handle(async (req) => publicChat(await conversation(req.user!.id, req.params.id))),
);
router.delete(
  '/chat/:id',
  handle(async (req) => {
    check(id(req.params.id));
    await conversation(req.user!.id, req.params.id);
    await Conversation.deleteOne({ _id: req.params.id, owner: req.user!.id });
    return { ok: true };
  }),
);
router.put(
  '/chat/:id',
  handle(async (req) => {
    const doc = await conversation(req.user!.id, req.params.id);
    const { turn, feedback } = req.body;
    check(id(turn) && typeof feedback === 'boolean' && doc.turns.id(turn));
    await Conversation.updateOne(
      { _id: doc._id, owner: req.user!.id, 'turns._id': turn },
      { $set: { 'turns.$.feedback': feedback } },
    );
    return { ok: true };
  }),
);

router.post(
  '/ask',
  handle(async (req, res) => {
    const learner = req.user!.id;
    const {
      batch,
      mode,
      question,
      chat,
      requestId,
      consent,
      includeContext = false,
      includeSources = false,
    } = req.body;
    check(
      consent === true &&
        typeof includeContext === 'boolean' &&
        typeof includeSources === 'boolean' &&
        id(batch) &&
        (chat === undefined || id(chat)) &&
        typeof mode === 'string' &&
        typeof requestId === 'string' &&
        /^[a-f0-9-]{36}$/.test(requestId) &&
        typeof question === 'string' &&
        question.trim() &&
        question.length <= 3000,
    );
    const { s, allowed, enabled } = await access(learner);
    const profile = await User.findById(learner).select('name username').lean();
    check(profile, 403);
    const identifiers = [profile.name, profile.username, learner, batch, chat].filter(
      (v): v is string => typeof v === 'string' && !!v,
    );
    const privateText = (text: string) => sensitive(text, identifiers);
    check(
      !privateText(question),
      400,
      'Remove names, addresses, IDs, contact or payment details and secrets before sending.',
    );
    const group = allowed.find((v) => String(v._id) === batch);
    check(group, 403, 'Batch unavailable.');
    check(
      enabled && Object.keys(modes).includes(mode) && s.modes.includes(mode),
      403,
      'Tutor or mode disabled.',
    );
    const request = lesson(question);
    const source = request && group.library.topics.get(request.topic);
    check(request && source, 400, courseOnly);
    const doc = chat
      ? await conversation(learner, chat)
      : new Conversation({ owner: learner, batch, course: String(group.course), title: request.question });
    check(doc.batch === batch && doc.turns.length < 30, 400, 'Please start a new conversation.');
    const previous = doc.turns[doc.turns.length - 1];
    const prior = includeContext && previous && !previous.sources.length && lesson(previous.question || '');
    const context = prior && prior.topic === request.topic ? prior.question : '';
    const cite = includeSources && source.share;
    const messages = prompt(mode, request.question, context, cite ? request.topic : '', request.topic);
    const estimate = Buffer.byteLength(JSON.stringify(messages)) + s.output + 256;
    check(estimate <= 7600, 400, 'Please shorten your question or start a new chat.');
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const key = learner + ':' + requestId;
    await reserve(learner, key, estimate, s);
    let tokens: number | null = null,
      retry = 0;
    const topic =
      question
        .match(
          /\b(python|sql|excel|power bi|dax|numpy|pandas|statistics|machine learning|ai|data visualization|power query)\b/i,
        )?.[0]
        .toLowerCase() || 'Other';
    const usage = new Usage({
      learner,
      batch,
      mode,
      topic,
      status: 'Pending',
      expiresAt: new Date(Date.now() + 365 * day),
    });
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      await usage.save();
      check(!res.destroyed, 408);
      const result = await groq(messages, controller.signal, s.output);
      tokens = result.tokens;
      usage.tokens = tokens;
      usage.hints = result.hints;
      if (result.hints.requests === '0') retry = resetSeconds(result.hints.resetRequests) || 86400;
      if (result.hints.tokens === '0') retry = Math.max(retry, resetSeconds(result.hints.resetTokens) || 60);
      check(!controller.signal.aborted, 408);
      check(
        safeContent(result.answer) &&
          !privateText(result.answer) &&
          result.answer.toLowerCase().includes(request.topic.toLowerCase()),
        502,
        'The answer could not be verified for this course. Please try again.',
      );
      const current = await access(learner);
      const enrolled = current.allowed.find(
        (v) => String(v._id) === batch && String(v.course) === doc.course,
      );
      check(
        current.enabled &&
          current.s.modes.includes(mode) &&
          enrolled &&
          enrolled.library.topics.get(request.topic)?.id === source.id &&
          doc.approvedDocuments.every((key) => enrolled.library.ids.includes(key)),
        403,
        'Course access changed.',
      );
      if (!doc.approvedDocuments.includes(source.id)) doc.approvedDocuments.push(source.id);
      doc.turns.push({
        question: request.question,
        mode,
        answer: result.answer,
        sources: cite ? [request.topic] : [],
      });
      doc.expiresAt = new Date(Date.now() + 30 * day);
      await doc.save();
      usage.status = 'Success';
      return { chat: publicChat(doc), local: [{ title: request.topic, text: 'Approved course topic' }] };
    } catch (e) {
      const error =
        e instanceof TutorError
          ? e
          : new TutorError(controller.signal.aborted ? 408 : 503, 'Question interrupted. Please try later.');
      usage.status = 'Failed';
      usage.errorCode = error.status;
      retry = Math.max(retry, error.retry);
      throw error;
    } finally {
      clearTimeout(timer);
      await settle(key, tokens, retry);
      await usage.save();
    }
  }),
);
export default router;
