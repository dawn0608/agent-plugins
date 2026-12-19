/**
 * Pure text cleaning and credential redaction for notification summaries.
 */

const ANSI_ESCAPE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const MAX_SUMMARY_CHARS = 140;

/** Strip ANSI, Markdown syntax, and common credentials; collapse whitespace and clamp length. */
export function plainText(raw, maxChars = MAX_SUMMARY_CHARS) {
  if (typeof raw !== 'string' || raw === '') return '';
  let text = raw.replace(ANSI_ESCAPE, '');
  // Strip Markdown syntax while keeping inline code (such as `__init__`) intact.
  text = text
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(^|\n)\s{0,3}(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+\.\s+)/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/(?<![\w`])__([^_\n]+)__(?![\w`])/g, '$1')
    .replace(/(?<![\w*`])\*([^*\n]+)\*(?![\w*`])/g, '$1')
    .replace(/`([^`]+)`/g, '$1');

  // Redact common API keys, bearer tokens, JWTs, and secret key-value pairs.
  text = text
    .replace(/\b(?:sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,})\b/g, '[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]')
    .replace(/\b(?:gh[psou]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[REDACTED]')
    .replace(
      /\b(api[_-]?key|apiKey|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret|password|passwd|token)\s*([:=])\s*(['"]?)([^\s'",;}{)\]]{6,})\3/gi,
      '$1$2[REDACTED]',
    );

  text = text.replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/** Extract readable assistant text from a DeepSeek Harness `assistant/message` event payload. */
export function extractAssistantText(data) {
  if (!data || typeof data !== 'object') return '';
  const content = data.content ?? data.message?.content ?? data.text;
  if (typeof content === 'string') return plainText(content);
  if (Array.isArray(content)) {
    const parts = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') {
        parts.push(part.text);
      }
    }
    return plainText(parts.join(' '));
  }
  return '';
}

/** Extract a concise redacted error description from a `turn/end` reason object. */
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
    let text = candidate.trim();
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const parsed = JSON.parse(text.slice(firstBrace, lastBrace + 1));
        const nested = parsed?.error?.message ?? parsed?.message ?? (typeof parsed?.error === 'string' ? parsed.error : undefined);
        if (typeof nested === 'string' && nested.trim() !== '') text = nested;
      } catch {
        // Keep original text when the embedded JSON is malformed.
      }
    }
    const cleaned = plainText(text);
    if (cleaned !== '') return cleaned;
  }
  return '';
}
