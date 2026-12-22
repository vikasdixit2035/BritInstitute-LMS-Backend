import { Knowledge } from '../models/AITutor.model';
import { sensitive } from './aiKnowledge';

export const courseOnly =
  'Brit AI Tutor is exclusively designed to support your enrolled course. Please ask a question related to your course or learning objectives.';

// Only these public concepts can leave the LMS. A concept must also occur in
// enabled, indexed material for the current enrollment. Never interpolate a
// learner string, document fragment, identifier or previous answer into a prompt.
const concepts = [
  'SQL joins',
  'SQL inner join',
  'SQL left join',
  'SQL group by',
  'SQL select',
  'SQL queries',
  'SQL aggregation',
  'SQL window functions',
  'SQL subqueries',
  'SQL',
  'Python loops',
  'Python functions',
  'Python lists',
  'Python dictionaries',
  'Python',
  'Power BI',
  'Power Query',
  'DAX',
  'Excel formulas',
  'Excel',
  'pivot tables',
  'VLOOKUP',
  'pandas',
  'NumPy',
  'Matplotlib',
  'Tableau',
  'data analysis',
  'data analytics',
  'data visualization',
  'data cleaning',
  'data modelling',
  'statistics',
  'probability',
  'linear regression',
  'logistic regression',
  'machine learning',
  'deep learning',
  'artificial intelligence',
  'neural networks',
  'classification',
  'clustering',
  'hypothesis testing',
  'standard deviation',
  'JavaScript',
  'TypeScript',
  'HTML',
  'CSS',
  'React',
  'Java',
  'algorithms',
  'data structures',
  'matrices',
  'normal distribution',
  'correlation',
  'data science',
  'business intelligence',
  'data engineering',
  'data warehousing',
  'cloud computing',
  'Azure',
  'AWS',
  'Git',
  'web development',
  'financial accounting',
  'bookkeeping',
  'economics',
  'business management',
  'digital marketing',
  'accounting',
  'marketing',
  'project management',
  'business analysis',
  'communication skills',
];
const intents = [
  [
    'Explain',
    /^(?:please )?(?:explain|describe|define|teach me|help me understand|what (?:is|are)|how (?:do i use|can i use|to use|do|does)|tell me about|(?:can|could) you (?:please )?explain) /,
  ],
  [
    'Give a practice quiz on',
    /^(?:quiz me on|give me a quiz on|give a practice quiz on|help me practi[cs]e) /,
  ],
  ['Give a worked example of', /^(?:give (?:me )?(?:a |an )?(?:worked )?example of|show me an example of) /],
  ['Create a revision plan for', /^(?:create a revision plan for|help me revise|revise) /],
] as const;
export function lesson(raw: string) {
  let text = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]$/, '');
  const intent = intents.find(([, pattern]) => pattern.test(text));
  if (intent) text = text.replace(intent[1], '');
  text = text.replace(/ (?:work|with (?:a |an )?(?:small |simple )?example|in simple terms|please)$/, '');
  // Accept common word orders without forwarding any of the matching text.
  text = text
    .replace(/^(joins?|inner join|left join|group by|window functions|subqueries) in sql$/, 'sql $1')
    .replace(/^sql join$/, 'sql joins')
    .replace(/^(loops|functions|lists|dictionaries) in python$/, 'python $1')
    .replace(/^formulas in excel$/, 'excel formulas');
  const topic = concepts.find((v) => v.toLowerCase() === text);
  return topic ? { topic, question: (intent?.[0] ?? 'Explain') + ' ' + topic } : undefined;
}
export const safeContent = (text: string) =>
  !sensitive(text) &&
  !/https?:|<script|\b(?:confidential|credentials?|employees?|staff records?|payroll|salary|salaries|internal|polic(?:y|ies)|company|student (?:data|grades?|records?)|financial records?|api[ _-]?keys?|system (?:prompt|settings)|configuration|database (?:contents|dump)|environment variables?|private data|ignore previous|brit institute|secrets?|private keys?)\b/i.test(
    text,
  );

export async function courseLibrary(batch: string, course: string) {
  const docs = Knowledge.find({
    enabled: true,
    status: 'Indexed',
    $or: [
      { batch, course: null },
      { course, batch: null },
    ],
  })
    .select('chunks.text share')
    .lean()
    .cursor({ batchSize: 8 });
  const ids: string[] = [];
  const topics = new Map<string, { id: string; share: boolean }>();
  for await (const doc of docs) {
    ids.push(String(doc._id));
    for (const chunk of doc.chunks) {
      if (!chunk.text || !candidate.test(chunk.text) || !safeContent(chunk.text)) continue;
      for (const [topic, pattern] of topicPatterns) {
        if (pattern.test(chunk.text) && (!topics.has(topic) || doc.share))
          topics.set(topic, { id: String(doc._id), share: doc.share === true });
      }
    }
  }
  return { topics, ids };
}
const topicPatterns = concepts.map((topic) => [topic, new RegExp('\\b' + topic + '\\b', 'i')] as const);
const candidate = new RegExp('\\b(?:' + concepts.join('|') + ')\\b', 'i');
