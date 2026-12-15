const GROQ_URL =
  'https://api.groq.com/openai/v1/chat/completions';

const MODEL = 'openai/gpt-oss-20b';

export async function askBritTutor(
  question: string,
  apiKey: string
): Promise<string> {

  const input = question.trim();

  if (!apiKey.trim()) {
    throw new Error('AI API key is missing');
  }

  if (!input || input.length > 2000) {
    throw new Error('Invalid question length');
  }

  const controller = new AbortController();

  const timer = setTimeout(
    () => controller.abort(),
    30000
  );

  try {
    const response = await fetch(GROQ_URL, {
      method: 'POST',

      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },

      body: JSON.stringify({
        model: MODEL,

        messages: [
          {
            role: 'system',
            content: `
You are Brit AI Tutor, the academic
learning assistant for Brit Institute.

Help learners with Data Analytics,
Python, SQL, Excel, Power BI,
Statistics and Generative AI.

Explain concepts in simple language.
Provide practical examples.
Guide learners step by step.
Support English and Hindi.
Do not invent course records.
Do not claim access to LMS data.
Acknowledge uncertainty.
Never request passwords or API keys.
          `.trim()
          },
          {
            role: 'user',
            content: input
          }
        ],

        max_completion_tokens: 1024
      }),

      signal: controller.signal
    });

    if (response.status === 429) {
      throw new Error(
        'Free AI usage limit reached'
      );
    }

    if (!response.ok) {
      throw new Error(
        `AI provider returned HTTP ${response.status}`
      );
    }

    const data = await response.json() as {
      choices?: {
        message?: {
          content?: string
        }
      }[]
    };

    const answer =
      data.choices?.[0]?.message?.content?.trim();

    if (!answer) {
      throw new Error('No AI response received');
    }

    return answer;

  } finally {
    clearTimeout(timer);
  }
}
