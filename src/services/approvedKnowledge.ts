import { Batch } from '../models/Batch.model';
import { FoundationResource } from '../models/FoundationResource.model';
import { Curriculum } from '../models/Curriculum.model';
import { StudyMaterial } from '../models/StudyMaterial.model';
import { TutorError } from './aiGroq';
import { indexDocument } from './aiKnowledge';

async function scope(batch: string) {
  const group = await Batch.findOne({ _id: batch, isActive: true, archivedAt: null })
    .select('course')
    .lean();
  if (!group) throw new TutorError(404, 'Batch unavailable.');
  return { isArchived: { $ne: true }, course: group.course, $or: [{ batch }, { batch: null }] };
}
export async function sources(
  batch: string,
): Promise<Array<{ _id: unknown; title: string; kind: string }>> {
  const filter = await scope(batch);
  const [plans, notes, lectures] = await Promise.all([
    Curriculum.find(filter).select('title').lean(),
    StudyMaterial.find({ batch, description: { $nin: ['', null] } })
      .select('title')
      .lean(),
    FoundationResource.find({ 'zoomTranscript.0': { $exists: true } })
      .select('title')
      .lean(),
  ]);
  return [
    ...plans.map((v) => ({ ...v, kind: 'Curriculum' })),
    ...notes.map((v) => ({ ...v, kind: 'Material' })),
    ...lectures.map((v) => ({ ...v, kind: 'Transcript' })),
  ];
}
export async function importApproved(batch: string, source: string, kind: string) {
  const filter = await scope(batch);
  let title = '',
    text = '';
  if (kind === 'Curriculum') {
    const plan = await Curriculum.findOne({ ...filter, _id: source })
      .select('title modules.title modules.topics.title')
      .lean();
    if (plan) {
      title = plan.title;
      text = plan.modules.flatMap((m) => m.topics.map((t) => m.title + ' · ' + t.title)).join('\n');
    }
  } else if (kind === 'Material') {
    const note = await StudyMaterial.findOne({ _id: source, batch }).select('title description').lean();
    if (note) {
      title = note.title;
      text = note.description;
    }
  } else if (kind === 'Transcript') {
    const resource = await FoundationResource.findById(source)
      .select('title zoomTranscript.start zoomTranscript.text')
      .lean();
    if (resource) {
      title = resource.title;
      text = (resource.zoomTranscript || [])
        .filter((c) => c.text?.trim())
        .map(
          (c) =>
            (Number.isFinite(c.start) && c.start >= 0 ? '[' + c.start + 's] ' : '') +
            c.text.replace(/\s+/g, ' '),
        )
        .join('\n');
    }
  }
  if (!title || !text.trim()) throw new TutorError(404, 'No readable source in this scope.');
  await indexDocument({ batch }, title.slice(0, 120), kind, text);
}
