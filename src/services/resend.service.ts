import { isIP } from 'net';
import { config, LMS_EMAIL_ORIGIN } from '../config/env';

export const SESSION_EMAIL_ADDRESS = 'info@britinstitute.uk';
export const MAX_EMAIL_ATTEMPTS = 6;
export const EMAIL_RETRY_WINDOW = 23 * 60 * 60_000;
export const validRecipient = (value: string): boolean => /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(value);

export interface SessionEmailPayload {
  from: string;
  to: string[];
  reply_to: string;
  subject: string;
  text: string;
  html: string;
}

export class ResendEmailError extends Error {
  constructor(public readonly status: number, public readonly code: string, public readonly retryAfterSeconds = 60) {
    super(`Resend email request failed (${status}, ${code})`);
  }
}

class UnsafeEmailLinkError extends Error {}

const emailLinks = (content: string): URL[] =>
  (content.match(/https?:\/\/[^\s<>"']+/gi) || []).flatMap(link => {
    try {
      return [new URL(link.replace(/[.,;!?]+$/, ''))];
    } catch {
      return [];
    }
  });

const containsLoopbackUrl = (links: URL[]): boolean => links.some(link => {
  const host = link.hostname.replace(/\.$/, '').toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) ||
    host === '0.0.0.0' || host === '[::]' || host === '[::1]' || /^\[::ffff:7f/.test(host);
});

export const emailFailure = (error: unknown, attempts: number) => {
  if (error instanceof UnsafeEmailLinkError) {
    return { terminal: true, quota: false, delay: 0, reason: error.message };
  }
  const response = error instanceof ResendEmailError ? error : undefined;
  const retryable = !response || response.status >= 500 || response.status === 429 ||
    (response.status === 409 && response.code === 'concurrent_idempotent_requests');
  return {
    terminal: !retryable || attempts >= MAX_EMAIL_ATTEMPTS,
    quota: response?.status === 429 && /quota/.test(response.code),
    delay: Math.max(Math.min(60_000 * 2 ** (attempts - 1), 15 * 60_000), (response?.retryAfterSeconds || 0) * 1000),
    reason: response?.message || 'Provider outcome uncertain; reconcile before any manual resend',
  };
};

export const auditEmail = (event: {
  notificationId: string; type: string; trigger: string; status: string;
  initiatingUserId?: string; recipientAccountId?: string; recipients?: string[];
  attempts: number; providerId?: string; reason?: string;
}): void => {
  const { recipients, ...metadata } = event;
  console.info(JSON.stringify({
    event: 'lms-email', ...metadata, recipientCount: recipients?.length ?? 0,
    maskedRecipients: recipients?.map(email => validRecipient(email) ? email.replace(/^(.).*@(.).*$/, '$1***@$2***') : '***'),
    environment: config.nodeEnv, timestamp: new Date().toISOString(),
  }));
};

// Automated integration tests may inject a local HTTP provider. Never accept a
// network destination from environment variables or from an HTTP request.
let fixtureEndpoint: string | undefined;
export const setEmailFixtureEndpoint = (endpoint?: string): void => {
  if (config.nodeEnv !== 'test') throw new Error('Email fixture requires NODE_ENV=test');
  if (endpoint) {
    const url = new URL(endpoint);
    if (url.protocol !== 'http:' || isIP(url.hostname) !== 4 || !url.hostname.startsWith('127.') ||
        url.username || url.password) throw new Error('Email fixture must use loopback HTTP');
  }
  fixtureEndpoint = endpoint;
};

export const canSendSessionEmail = (): boolean => Boolean(config.resendApiKey &&
  (config.nodeEnv === 'production' || (config.nodeEnv === 'test' && fixtureEndpoint)));

const send = async (payload: SessionEmailPayload, idempotencyKey: string, apiKey: string): Promise<string> => {
  const response = await fetch(fixtureEndpoint || 'https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${fixtureEndpoint ? 'test-key-no-real-email' : apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  const body = await response.json().catch(() => ({})) as { id?: string; name?: string };
  if (!response.ok) {
    const code = typeof body?.name === 'string' && /^[a-z_]{1,64}$/.test(body.name) ? body.name : 'unknown_error';
    const retryAfter = Number(response.headers.get('retry-after'));
    throw new ResendEmailError(response.status, code, retryAfter > 0 && Number.isFinite(retryAfter) ? retryAfter : 60);
  }
  if (typeof body?.id !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(body.id)) {
    throw new Error('Resend returned no valid email ID');
  }
  return body.id;
};

export const sendSessionEmail = async (
  payload: SessionEmailPayload, idempotencyKey: string, audience: 'learner' | 'office' = 'office'
): Promise<string> => {
  if (!canSendSessionEmail()) throw new Error('LMS email transport is disabled');
  if (config.nodeEnv === 'production') {
    const textLinks = emailLinks(payload.text);
    const htmlLinks = emailLinks(payload.html);
    if (containsLoopbackUrl([...textLinks, ...htmlLinks])) {
      throw new UnsafeEmailLinkError('Production email contains a loopback URL; review the saved payload');
    }
    if (audience === 'learner' && ![textLinks, htmlLinks].every(links =>
      links.some(link => link.origin === LMS_EMAIL_ORIGIN && !link.username && !link.password)
    )) {
      throw new UnsafeEmailLinkError('Production learner email is missing the live LMS link; review the saved payload');
    }
  }
  return send(payload, idempotencyKey, config.resendApiKey);
};

export const isApprovedTestRecipient = (email: string): boolean =>
  validRecipient(email) && config.testEmailRecipients.includes(email);

export const canSendTestEmail = (): boolean => Boolean(config.liveTestEmailEnabled && config.testResendApiKey &&
  config.testResendApiKey !== config.resendApiKey &&
  (['production', 'development'].includes(config.nodeEnv) || (config.nodeEnv === 'test' && fixtureEndpoint)));

export const sendTestEmail = async (email: string, requestId: string): Promise<string> => {
  if (!canSendTestEmail() || !isApprovedTestRecipient(email)) {
    throw new Error('Test email delivery is disabled or recipient is not approved');
  }
  const text = 'This is a Brit Institute LMS email delivery test. No learner activity is associated with this message.';
  return send({
    from: `Brit Institute <${SESSION_EMAIL_ADDRESS}>`, to: [email], reply_to: SESSION_EMAIL_ADDRESS,
    subject: 'Brit Institute | LMS Test Email', text, html: `<p>${text}</p>`,
  }, `lms-test/${requestId}`, config.testResendApiKey);
};
