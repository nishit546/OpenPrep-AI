/**
 * Quizlet & Delimited Text Parser Service
 * Parses Quizlet exports (TSV, CSV, custom delimiters, JSON),
 * preserves UTF-8, LaTeX math markup ($...$, $$...$$), and cloze deletions.
 */

const DEFAULT_MAX_ROWS = 2000;
const MAX_FIELD_LENGTH = 5000;
const MAX_HINT_LENGTH = 1000;

/**
 * Detect delimiter used between terms and definitions in Quizlet export text.
 * Common Quizlet formats:
 * - Term [TAB] Definition
 * - Term [COMMA] Definition
 * - Custom delimiter (e.g. " - ", " : ", ";")
 *
 * @param {string} text
 * @returns {{ termSeparator: string, cardSeparator: string }}
 */
function detectDelimiters(text) {
  const sample = String(text || '').slice(0, 2000);
  const cardSeparator = '\n';

  const lines = sample.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    return { termSeparator: '\t', cardSeparator };
  }

  const tabCount = lines.filter((l) => l.includes('\t')).length;
  const commaCount = lines.filter((l) => l.includes(',')).length;
  const semicolonCount = lines.filter((l) => l.includes(';')).length;
  const dashCount = lines.filter((l) => l.includes(' - ') || l.includes(' — ')).length;

  if (tabCount >= lines.length * 0.5) {
    return { termSeparator: '\t', cardSeparator };
  }
  if (dashCount >= lines.length * 0.5) {
    return { termSeparator: sample.includes(' - ') ? ' - ' : ' — ', cardSeparator };
  }
  if (semicolonCount >= lines.length * 0.5) {
    return { termSeparator: ';', cardSeparator };
  }
  if (commaCount >= lines.length * 0.5) {
    return { termSeparator: ',', cardSeparator };
  }

  return { termSeparator: '\t', cardSeparator };
}

/**
 * Extract cloze deletions from text: {{c1::answer::hint}} or {{c1::answer}}
 *
 * @param {string} text
 * @returns {Array<{ index: number, answer: string, hint: string|null }>}
 */
function extractClozeDeletions(text) {
  if (!text || typeof text !== 'string') return [];
  const regex = /\{\{c(\d+)::(.*?)(?:::([^}]+))?\}\}/g;
  const results = [];
  let match;
  while ((match = regex.exec(text)) !== null) {
    results.push({
      index: parseInt(match[1], 10),
      answer: match[2].trim(),
      hint: match[3] ? match[3].trim() : null,
    });
  }
  return results;
}

function normalizeDifficulty(value) {
  if (typeof value !== 'string') return null;
  const lower = value.trim().toLowerCase();
  if (lower === 'easy') return 'Easy';
  if (lower === 'medium') return 'Medium';
  if (lower === 'hard') return 'Hard';
  return null;
}

function normalizeTags(rawTags, starred = false) {
  let tags = [];
  if (Array.isArray(rawTags)) {
    tags = rawTags
      .filter((t) => typeof t === 'string' || typeof t === 'number')
      .map((t) => String(t).trim())
      .filter(Boolean);
  } else if (typeof rawTags === 'string' && rawTags.trim()) {
    tags = rawTags
      .split(/[,\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
  }
  if (starred && !tags.includes('quizlet-starred')) {
    tags.push('quizlet-starred');
  }
  return Array.from(new Set(tags)).slice(0, 20).map((t) => t.slice(0, 100));
}

function parseQuizletCardFields(rawFront, rawBack) {
  let front = String(rawFront || '').trim();
  let back = String(rawBack || '').trim();
  let hint = null;
  const tags = [];

  if (back.includes('[starred]') || front.includes('[starred]')) {
    tags.push('quizlet-starred');
    front = front.replace(/\[starred\]/gi, '').trim();
    back = back.replace(/\[starred\]/gi, '').trim();
  }

  const hintMatch =
    front.match(/\((?:hint:\s*)([^)]+)\)/i) ||
    back.match(/\((?:hint:\s*|hint\s*=\s*)([^)]+)\)/i);
  if (hintMatch) {
    hint = hintMatch[1].trim();
    if (front.includes(hintMatch[0])) {
      front = front.replace(hintMatch[0], '').trim();
    } else {
      back = back.replace(hintMatch[0], '').trim();
    }
  } else {
    const trailingParen = back.match(/\s+\(([^)$]+)\)$/);
    if (trailingParen && !trailingParen[1].includes('$')) {
      hint = trailingParen[1].trim();
      back = back.substring(0, trailingParen.index).trim();
    }
  }

  const tagMatches = back.match(/#([\w-]+)/g);
  if (tagMatches) {
    tags.push(...tagMatches.map((t) => t.substring(1)));
    back = back.replace(/#([\w-]+)/g, '').trim();
  }

  return {
    front,
    back,
    hint: hint ? hint.slice(0, MAX_HINT_LENGTH) : null,
    tags: Array.from(new Set(tags)).slice(0, 20),
  };
}

/**
 * Parses Quizlet input with row locations and structured validation errors.
 *
 * @param {string|Buffer} input
 * @param {Object} [options]
 * @returns {{ cards: Array, errors: Array, totalInputRows: number, truncated: boolean }}
 */
function parseQuizletWithLocations(input, options = {}) {
  const maxRows = Number.isInteger(options.maxRows) && options.maxRows > 0
    ? options.maxRows
    : DEFAULT_MAX_ROWS;

  if (input === null || input === undefined) {
    return { cards: [], errors: [], totalInputRows: 0, truncated: false };
  }

  const text = (Buffer.isBuffer(input) ? input.toString('utf8') : String(input))
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  if (!text.trim()) {
    return { cards: [], errors: [], totalInputRows: 0, truncated: false };
  }

  // JSON format
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const items = Array.isArray(parsed)
        ? parsed
        : (parsed && (Array.isArray(parsed.cards) ? parsed.cards : Array.isArray(parsed.items) ? parsed.items : Array.isArray(parsed.data) ? parsed.data : null));

      if (!Array.isArray(items)) {
        return {
          cards: [],
          errors: [{
            row: 1,
            location: { row: 1, index: 0 },
            code: 'INVALID_SCHEMA',
            message: 'JSON input must be an array of cards or an object with cards/items/data array.',
          }],
          totalInputRows: 1,
          truncated: false,
        };
      }

      const cards = [];
      const errors = [];
      const totalInputRows = items.length;
      const truncated = totalInputRows > maxRows;
      const limit = Math.min(totalInputRows, maxRows);

      if (truncated) {
        errors.push({
          row: maxRows + 1,
          location: { row: maxRows + 1, index: maxRows },
          code: 'TOO_MANY_ROWS',
          message: `Input exceeds maximum of ${maxRows} rows; remaining rows were not processed.`,
        });
      }

      for (let i = 0; i < limit; i++) {
        const item = items[i];
        const row = i + 1;
        const location = { row, index: i };

        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          errors.push({
            row,
            location,
            code: 'INVALID_ROW_TYPE',
            message: 'Entry must be an object with front/term and back/definition fields.',
          });
          continue;
        }

        const rawFront = item.front ?? item.question ?? item.term ?? item.word;
        const rawBack = item.back ?? item.answer ?? item.definition ?? item.meaning;
        const front = typeof rawFront === 'string' ? rawFront.trim() : '';
        const back = typeof rawBack === 'string' ? rawBack.trim() : '';

        if (!front) {
          errors.push({
            row,
            location,
            code: 'MISSING_FRONT',
            message: 'Front/term is required.',
          });
          continue;
        }
        if (!back) {
          errors.push({
            row,
            location,
            code: 'MISSING_BACK',
            message: 'Back/definition is required.',
          });
          continue;
        }
        if (front.length > MAX_FIELD_LENGTH || back.length > MAX_FIELD_LENGTH) {
          errors.push({
            row,
            location,
            code: 'FIELD_TOO_LONG',
            message: `Front and back must be at most ${MAX_FIELD_LENGTH} characters.`,
          });
          continue;
        }

        const rawHint = item.hint ?? item.hints;
        const hint = typeof rawHint === 'string' && rawHint.trim()
          ? rawHint.trim().slice(0, MAX_HINT_LENGTH)
          : null;

        cards.push({
          rowNumber: row,
          location,
          front,
          back,
          hint,
          tags: normalizeTags(item.tags, Boolean(item.starred)),
          difficulty: normalizeDifficulty(item.difficulty),
        });
      }

      return { cards, errors, totalInputRows, truncated };
    } catch {
      // Fall through to delimited text parsing if JSON parsing fails
    }
  }

  const { termSeparator: detectedTermSep, cardSeparator: detectedCardSep } = detectDelimiters(text);
  const termSep = options.termSeparator || detectedTermSep;
  const cardSep = options.cardSeparator || detectedCardSep;

  const rawCards = text.split(cardSep);
  const cards = [];
  const errors = [];
  let nonEmptyRowCount = 0;
  let truncated = false;

  for (let i = 0; i < rawCards.length; i++) {
    const rawLine = rawCards[i];
    const trimmedLine = rawLine.trim();
    const lineNumber = i + 1;
    if (!trimmedLine || trimmedLine.startsWith('#')) continue;

    nonEmptyRowCount++;
    if (nonEmptyRowCount > maxRows) {
      if (!truncated) {
        truncated = true;
        errors.push({
          row: lineNumber,
          location: { row: nonEmptyRowCount, line: lineNumber },
          code: 'TOO_MANY_ROWS',
          message: `Input exceeds maximum of ${maxRows} rows; remaining rows were not processed.`,
        });
      }
      continue;
    }

    const location = { row: nonEmptyRowCount, line: lineNumber };
    const splitIdx = rawLine.indexOf(termSep);
    if (splitIdx === -1) {
      errors.push({
        row: nonEmptyRowCount,
        location,
        code: 'UNPARSEABLE_LINE',
        message: `Line ${lineNumber} does not contain the expected separator.`,
      });
      continue;
    }

    const rawFront = rawLine.substring(0, splitIdx);
    const rawBack = rawLine.substring(splitIdx + termSep.length);
    const parsed = parseQuizletCardFields(rawFront, rawBack);

    if (!parsed.front) {
      errors.push({
        row: nonEmptyRowCount,
        location,
        code: 'MISSING_FRONT',
        message: `Line ${lineNumber} is missing a front/term value.`,
      });
      continue;
    }
    if (!parsed.back) {
      errors.push({
        row: nonEmptyRowCount,
        location,
        code: 'MISSING_BACK',
        message: `Line ${lineNumber} is missing a back/definition value.`,
      });
      continue;
    }
    if (parsed.front.length > MAX_FIELD_LENGTH || parsed.back.length > MAX_FIELD_LENGTH) {
      errors.push({
        row: nonEmptyRowCount,
        location,
        code: 'FIELD_TOO_LONG',
        message: `Front and back must be at most ${MAX_FIELD_LENGTH} characters.`,
      });
      continue;
    }

    cards.push({
      rowNumber: nonEmptyRowCount,
      location,
      front: parsed.front,
      back: parsed.back,
      hint: parsed.hint,
      tags: parsed.tags,
      difficulty: null,
    });
  }

  return {
    cards,
    errors,
    totalInputRows: nonEmptyRowCount,
    truncated,
  };
}

/**
 * Parses raw Quizlet exported text or delimited string.
 *
 * @param {string|Buffer} input - Text content or buffer
 * @param {Object} [options]
 * @param {string} [options.termSeparator] - Custom delimiter between term and definition
 * @param {string} [options.cardSeparator] - Custom delimiter between cards
 * @returns {Array<{ front: string, back: string, hint: string|null, tags: string[] }>}
 */
function parseQuizletText(input, options = {}) {
  const { cards } = parseQuizletWithLocations(input, options);
  return cards.map(({ front, back, hint, tags }) => ({
    front,
    back,
    hint,
    tags,
  }));
}

/**
 * Formats flashcards as Quizlet compatible text export (TSV).
 *
 * @param {Array<{ front: string, back: string, tags?: string[] }>} cards
 * @param {Object} [options]
 * @param {string} [options.termSeparator] - default '\t'
 * @param {string} [options.cardSeparator] - default '\n'
 * @param {boolean} [options.includeTags] - whether to append tags as hashtags
 * @returns {string}
 */
function formatQuizletExport(cards, options = {}) {
  const termSep = options.termSeparator || '\t';
  const cardSep = options.cardSeparator || '\n';
  const includeTags = options.includeTags !== false;

  return cards
    .map((c) => {
      let back = c.back || '';
      if (includeTags && Array.isArray(c.tags) && c.tags.length > 0) {
        const hashtags = c.tags.map((t) => `#${t}`).join(' ');
        back = `${back} ${hashtags}`;
      }
      return `${(c.front || '').replace(/\r?\n/g, ' ')}${termSep}${back.replace(/\r?\n/g, ' ')}`;
    })
    .join(cardSep);
}

module.exports = {
  detectDelimiters,
  extractClozeDeletions,
  parseQuizletText,
  parseQuizletWithLocations,
  formatQuizletExport,
};
