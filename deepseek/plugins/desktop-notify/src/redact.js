/**
 * Pure text cleaning, credential redaction, and error mapping aligned with
 * Antigravity CLI and Claude Code desktop-notify plugins.
 */

const ANSI_ESCAPE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const MAX_SUMMARY_CHARS = 240;

export const KNOWN_ERRORS = Object.assign(Object.create(null), {
  'too many requests': '请求频率超限',
  'rate limit reached': '请求频率超限',
  'resource exhausted': '资源配额已耗尽',
  resource_exhausted: '资源配额已耗尽',
  unauthorized: '身份验证失败',
  forbidden: '访问被拒绝',
  'internal server error': '服务端内部错误',
  'service unavailable': '服务暂时不可用',
  'bad gateway': '网关错误',
  'gateway timeout': '网关超时',
  overloaded: '服务过载',
});

/** Strip ANSI, Markdown syntax, and common credentials; collapse whitespace and clamp length. */
export function plainText(raw, maxChars = MAX_SUMMARY_CHARS) {
  if (typeof raw !== 'string' || raw === '') return '';
  let text = raw.replace(ANSI_ESCAPE, '');
  // Strip Markdown syntax while keeping inline code (such as `__init__`) intact.
  text = text
    .replace(/^[ \t]*(?:```|~~~)[^\n]*$/gm, '')
    .replace(/!?\[([^\]\n]+)\]\((?:<[^>]*>|[^)\n]+)\)/g, '$1')
    .replace(/^ {0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '$1')
    .replace(/(?<![\w`])__(\S(?:.*?\S)?)__(?![\w`])/g, '$1')
    .replace(/(?<![\w*`])\*([^*\n]+)\*(?![\w*`])/g, '$1')
    .replace(/(`+)(.+?)\1/g, '$2');

  // Redact common API keys, bearer tokens, JWTs, query tokens, and secret key-value pairs.
  text = text
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{12,}/g, '[已隐藏]')
    .replace(/\bAIza[0-9A-Za-z_-]{35}/g, '[已隐藏]')
    .replace(/\bAKIA[0-9A-Z]{16}/g, '[已隐藏]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[已隐藏]')
    .replace(/\b(Bearer)\s+[\w.+/=-]{12,}/gi, '$1 [已隐藏]')
    .replace(
      /([?&](?:access_token|api[_-]?key|token|signature|x-amz-signature)=)[^&#\s]+/gi,
      '$1[已隐藏]',
    )
    .replace(
      /(["']?(?:x-api-key|api[_-]?key|apiKey|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret)["']?\s*[:=]\s*["']?)[^"'\s&,;}。；，！？]+/gi,
      '$1[已隐藏]',
    )
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}

/** Extract readable text from an `assistant/message` or `user/message` event payload. */
export function extractMessageText(data, maxChars = MAX_SUMMARY_CHARS) {
  if (!data || typeof data !== 'object') return '';
  const content = data.content ?? data.message?.content ?? data.text;
  if (typeof content === 'string') return plainText(content, maxChars);
  if (Array.isArray(content)) {
    const parts = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') {
        parts.push(part.text);
      }
    }
    return plainText(parts.join(' '), maxChars);
  }
  return '';
}

export const extractAssistantText = extractMessageText;

/** Extract question count and first redacted question prompt. */
export function extractQuestionSummary(questions) {
  const list = Array.isArray(questions) ? questions : [];
  const count = Math.max(1, list.length);
  for (const item of list) {
    const raw = item?.question ?? item?.prompt ?? item?.title ?? item?.header;
    if (typeof raw === 'string' && raw.trim() !== '') {
      const cleaned = plainText(raw, 200);
      if (cleaned !== '') return { count, first: cleaned };
    }
  }
  return { count, first: '' };
}

/** Extract and normalize a concise redacted error summary matching Antigravity & Claude Code. */
export function extractErrorSummary(reason) {
  if (!reason || typeof reason !== 'object') return '';
  const candidates = [
    reason.message,
    reason.error && typeof reason.error === 'string' ? reason.error : undefined,
    reason.error && typeof reason.error === 'object' ? reason.error.message : undefined,
    reason.detail,
    reason.code,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate.trim() === '') continue;
    let text = candidate.trim().replace(/^API Error\s*:\s*/i, '');
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const parsed = JSON.parse(text.slice(firstBrace, lastBrace + 1));
        const nested = parsed?.error?.message ?? parsed?.message ?? (typeof parsed?.error === 'string' ? parsed.error : undefined);
        if (typeof nested === 'string' && nested.trim() !== '') {
          text = [text.slice(0, firstBrace).trim().replace(/[\s:·-]+$/, ''), nested]
            .filter(Boolean)
            .join(' · ');
        }
      } catch {
        // Keep original text when embedded JSON is malformed.
      }
    }
    const cleaned = plainText(text, MAX_SUMMARY_CHARS);
    if (cleaned === '') continue;
    const match = cleaned.match(/^(?:(?:HTTP\s+)?([45]\d\d)\s*[:·-]?\s*)?(.+?)\.?$/i);
    const key = match?.[2]?.toLowerCase();
    if (key && Object.hasOwn(KNOWN_ERRORS, key)) {
      return `${match[1] ? `HTTP ${match[1]} · ` : ''}${KNOWN_ERRORS[key]}`;
    }
    return cleaned;
  }
  return '';
}
