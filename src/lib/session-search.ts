// Local keyword search + context packing for "Ask across saved sessions".
// Pure TypeScript over the session records already persisted in IndexedDB:
// no server-side index and no network needed for retrieval.

import type { TranscriptSessionRecord } from '@/types/session';

export interface SessionSearchHit {
  session: TranscriptSessionRecord;
  score: number;
  /** Best matching excerpt (or the opening summary/transcript when only the title matched). */
  snippet: string;
  matchedFields: Array<'title' | 'summary' | 'transcript' | 'translation'>;
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'was', 'were',
  'did', 'do', 'does', 'what', 'when', 'where', 'who', 'which', 'how', 'why', 'we', 'i', 'you',
  'they', 'he', 'she', 'it', 'me', 'my', 'our', 'about', 'tell', 'show', 'find', 'from', 'with',
  'that', 'this', 'these', 'those', 'at', 'as', 'by', 'be', 'been', 'have', 'has', 'had', 'can',
  'could', 'would', 'should', 'will', 'please', 'any', 'all', 'some', 'not', 'no', 'there', 'their',
  'them', 'us', 'am', 'if', 'but', 'so', 'than', 'then', 'into', 'over', 'up', 'out', 'just',
]);

/** Split a natural-language query into lower-case search terms (incl. CJK bigrams). */
export function tokenizeQuery(query: string): string[] {
  const raw = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms: string[] = [];
  const add = (term: string) => {
    if (term && !terms.includes(term)) terms.push(term);
  };
  for (const token of raw) {
    if (CJK_RE.test(token)) {
      add(token);
      if (token.length > 2) {
        for (let i = 0; i < token.length - 1; i++) add(token.slice(i, i + 2));
      }
    } else if (!STOP_WORDS.has(token) && token.length > 1) {
      add(token);
    }
  }
  if (terms.length === 0) {
    // Every word was a stop word ("what did we…"): keep the longer words so
    // retrieval still has something to look for.
    for (const token of raw) {
      if (token.length > 1) add(token);
    }
  }
  return terms;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = 0;
  while (count < 8) {
    const found = haystack.indexOf(needle, index);
    if (found < 0) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function makeSnippet(text: string, terms: string[], maxLength = 240): string {
  const clean = collapse(text);
  if (clean.length <= maxLength) return clean;
  const lower = clean.toLowerCase();
  let first = -1;
  for (const term of terms) {
    const index = lower.indexOf(term);
    if (index >= 0 && (first < 0 || index < first)) first = index;
  }
  if (first < 0) return `${clean.slice(0, maxLength).trimEnd()}…`;
  const start = Math.max(0, first - 70);
  const end = Math.min(clean.length, start + maxLength);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end).trim()}${end < clean.length ? '…' : ''}`;
}

const FIELD_WEIGHTS: Array<{ field: 'title' | 'summary' | 'transcript' | 'translation'; weight: number }> = [
  { field: 'title', weight: 6 },
  { field: 'summary', weight: 3 },
  { field: 'transcript', weight: 2 },
  { field: 'translation', weight: 1.5 },
];

export function searchSessions(
  sessions: TranscriptSessionRecord[],
  query: string,
  options: { limit?: number } = {},
): SessionSearchHit[] {
  const terms = tokenizeQuery(query);
  if (terms.length === 0) return [];
  const limit = options.limit ?? 5;
  const hits: SessionSearchHit[] = [];

  for (const session of sessions) {
    const fields: Record<(typeof FIELD_WEIGHTS)[number]['field'], string> = {
      title: session.title ?? '',
      summary: session.summary ?? '',
      transcript: session.transcript?.trim()
        ? session.transcript
        : (session.transcriptMessages ?? []).map((m) => m.text).join(' '),
      translation: session.translation ?? '',
    };
    const lower: Record<string, string> = {
      title: fields.title.toLowerCase(),
      summary: fields.summary.toLowerCase(),
      transcript: fields.transcript.toLowerCase(),
      translation: fields.translation.toLowerCase(),
    };

    let score = 0;
    let termsFound = 0;
    const matched = new Set<SessionSearchHit['matchedFields'][number]>();
    for (const term of terms) {
      let foundThisTerm = false;
      for (const { field, weight } of FIELD_WEIGHTS) {
        const occurrences = countOccurrences(lower[field], term);
        if (occurrences > 0) {
          score += weight + Math.min(occurrences - 1, 3) * 0.5;
          matched.add(field);
          foundThisTerm = true;
        }
      }
      if (foundThisTerm) termsFound += 1;
    }
    if (termsFound === 0) continue;
    // Sessions that cover every term rank above sessions that match only one.
    if (termsFound === terms.length) score += 4 * terms.length;
    else score += (termsFound / terms.length) * 4;

    const snippetSource =
      matched.has('summary') && fields.summary.trim()
        ? fields.summary
        : matched.has('transcript') && fields.transcript.trim()
          ? fields.transcript
          : matched.has('translation') && fields.translation.trim()
            ? fields.translation
            : fields.summary.trim() || fields.transcript.trim() || fields.title;
    hits.push({
      session,
      score,
      snippet: makeSnippet(snippetSource, terms),
      matchedFields: [...matched],
    });
  }

  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.session.updatedAt.localeCompare(a.session.updatedAt);
  });
  return hits.slice(0, limit);
}

function formatHitDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Pack ranked hits into a numbered context block for the chat model. */
export function buildSessionChatContext(hits: SessionSearchHit[], maxChars = 8000): string {
  const blocks: string[] = [];
  let used = 0;
  hits.forEach((hit, index) => {
    const session = hit.session;
    const transcript = session.transcript?.trim()
      ? session.transcript.trim()
      : (session.transcriptMessages ?? []).map((m) => m.text).join(' ').trim();
    const header = [
      `### [${index + 1}] ${session.title}`,
      `Date: ${formatHitDate(session.createdAt)}`,
      `Languages: ${session.sourceLanguage || '?'} → ${session.targetLanguage || '?'}`,
    ].join('\n');
    const sections: string[] = [header];
    if (session.summary.trim()) sections.push(`Summary:\n${session.summary.trim()}`);
    if (transcript) sections.push(`Transcript:\n${transcript}`);
    let block = sections.join('\n\n');
    const remaining = maxChars - used;
    if (remaining < 120) return;
    if (block.length > remaining) {
      block = `${block.slice(0, Math.max(0, remaining - 1)).trimEnd()}…`;
    }
    blocks.push(block);
    used += block.length + 2;
  });
  return blocks.join('\n\n');
}
