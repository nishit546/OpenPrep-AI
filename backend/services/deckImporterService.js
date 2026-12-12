/**
 * @fileoverview Service for parsing, validating, planning, and atomically committing
 * flashcard imports across CSV, JSON, and Quizlet formats.
 */

const crypto = require('crypto');
const { parseQuizletWithLocations, extractClozeDeletions } = require('./quizletImportService');
const deckVersionService = require('./deckVersionService');

const PLAN_VERSION = '1.0';
const MAX_IMPORT_ROWS = 2000;
const MAX_FIELD_LENGTH = 5000;
const MAX_HINT_LENGTH = 1000;
const MAX_TAGS_PER_CARD = 20;
const MAX_TAG_LENGTH = 100;
const VALID_CONFLICT_ACTIONS = new Set(['skip', 'replace', 'keep_both']);
const VALID_DUPLICATE_ACTIONS = new Set(['skip', 'keep_both']);

class ImportPlanError extends Error {
  constructor(message, statusCode = 400, code = 'IMPORT_PLAN_ERROR', details = null) {
    super(message);
    this.name = 'ImportPlanError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function normalizeComparisonText(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ');
}

function normalizeDifficulty(value, fallback = null) {
  if (typeof value !== 'string') return fallback;
  const lower = value.trim().toLowerCase();
  if (lower === 'easy') return 'Easy';
  if (lower === 'medium') return 'Medium';
  if (lower === 'hard') return 'Hard';
  return fallback;
}

function normalizeTags(rawTags, { starred = false, defaultTags = [] } = {}) {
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
  } else if (defaultTags.length > 0) {
    tags = [...defaultTags];
  }

  if (starred && !tags.includes('quizlet-starred')) {
    tags.push('quizlet-starred');
  }

  return Array.from(new Set(tags))
    .slice(0, MAX_TAGS_PER_CARD)
    .map((t) => t.slice(0, MAX_TAG_LENGTH));
}

function computeDeckRevision(deck, existingCards = []) {
  const revNum = deck && Number.isInteger(deck.revision) ? deck.revision : 1;
  const hash = deckVersionService.generateDeckHash(existingCards);
  return `v${revNum}:${hash}`;
}

function computePlanHash({ format, deckId, items = [] }) {
  const canonical = items.map((item) => ({
    rowNumber: item.rowNumber,
    front: item.card.front,
    back: item.card.back,
    hint: item.card.hint || null,
    tags: item.card.tags || [],
    difficulty: item.card.difficulty || null,
  }));
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ format, deckId: deckId || null, items: canonical }))
    .digest('hex');
}

/**
 * RFC 4180 compliant CSV parser that preserves quoted multiline fields and tracks
 * 1-based line ranges for every record.
 */
function parseCSVWithLocations(input, options = {}) {
  const maxRows =
    Number.isInteger(options.maxRows) && options.maxRows > 0
      ? options.maxRows
      : MAX_IMPORT_ROWS;
  const delimiter = options.delimiter || ',';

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

  const rawRecords = [];
  let fields = [];
  let currentField = '';
  let inQuotes = false;
  let currentLine = 1;
  let recordStartLine = 1;
  let atLineStart = true;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    // Skip leading # metadata lines when not inside quotes
    if (!inQuotes && atLineStart && fields.length === 0 && currentField === '' && ch === '#') {
      const nextNewline = text.indexOf('\n', i);
      if (nextNewline === -1) {
        i = text.length;
        break;
      }
      i = nextNewline;
      currentLine++;
      recordStartLine = currentLine;
      atLineStart = true;
      continue;
    }

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') currentLine++;
        currentField += ch;
      }
      atLineStart = false;
      continue;
    }

    if (ch === '"' && currentField === '') {
      inQuotes = true;
      atLineStart = false;
      continue;
    }

    if (ch === delimiter) {
      fields.push(currentField);
      currentField = '';
      atLineStart = false;
      continue;
    }

    if (ch === '\n') {
      fields.push(currentField);
      const hasContent = fields.some((f) => f.trim().length > 0);
      if (hasContent) {
        rawRecords.push({
          fields,
          lineStart: recordStartLine,
          lineEnd: currentLine,
        });
      }
      fields = [];
      currentField = '';
      currentLine++;
      recordStartLine = currentLine;
      atLineStart = true;
      continue;
    }

    currentField += ch;
    atLineStart = false;
  }

  if (inQuotes) {
    return {
      cards: [],
      errors: [
        {
          row: rawRecords.length + 1,
          location: { row: rawRecords.length + 1, lineStart: recordStartLine, lineEnd: currentLine },
          code: 'MALFORMED_CSV',
          message: `Unclosed quoted field starting at line ${recordStartLine}.`,
        },
      ],
      totalInputRows: rawRecords.length + 1,
      truncated: false,
    };
  }

  if (fields.length > 0 || currentField.length > 0) {
    fields.push(currentField);
    const hasContent = fields.some((f) => f.trim().length > 0);
    if (hasContent) {
      rawRecords.push({
        fields,
        lineStart: recordStartLine,
        lineEnd: currentLine,
      });
    }
  }

  if (rawRecords.length === 0) {
    return { cards: [], errors: [], totalInputRows: 0, truncated: false };
  }

  // Detect header row
  const firstRowLower = rawRecords[0].fields.map((f) => f.trim().toLowerCase());
  const frontHeaderNames = ['front', 'question', 'term', 'word', 'prompt'];
  const backHeaderNames = ['back', 'answer', 'definition', 'meaning', 'response'];
  const tagHeaderNames = ['tags', 'tag', 'deck'];
  const hintHeaderNames = ['hint', 'hints'];
  const difficultyHeaderNames = ['difficulty'];

  const findHeaderIndex = (candidates) =>
    firstRowLower.findIndex((h) => candidates.some((c) => h === c || h.includes(c)));

  const hasHeader =
    findHeaderIndex(frontHeaderNames) !== -1 && findHeaderIndex(backHeaderNames) !== -1;

  const frontIdx = hasHeader ? findHeaderIndex(frontHeaderNames) : 0;
  const backIdx = hasHeader ? findHeaderIndex(backHeaderNames) : 1;
  const tagIdx = hasHeader ? findHeaderIndex(tagHeaderNames) : 2;
  const hintIdx = hasHeader ? findHeaderIndex(hintHeaderNames) : 3;
  const difficultyIdx = hasHeader ? findHeaderIndex(difficultyHeaderNames) : -1;

  const dataRecords = hasHeader ? rawRecords.slice(1) : rawRecords;
  const totalInputRows = dataRecords.length;
  const truncated = totalInputRows > maxRows;
  const limit = Math.min(totalInputRows, maxRows);

  const cards = [];
  const errors = [];

  if (truncated) {
    errors.push({
      row: maxRows + 1,
      location: {
        row: maxRows + 1,
        lineStart: dataRecords[maxRows].lineStart,
        lineEnd: dataRecords[maxRows].lineEnd,
      },
      code: 'TOO_MANY_ROWS',
      message: `Input exceeds maximum of ${maxRows} rows; remaining rows were not processed.`,
    });
  }

  for (let i = 0; i < limit; i++) {
    const rec = dataRecords[i];
    const rowNumber = i + 1;
    const location = {
      row: rowNumber,
      lineStart: rec.lineStart,
      lineEnd: rec.lineEnd,
    };

    const front = typeof rec.fields[frontIdx] === 'string' ? rec.fields[frontIdx].trim() : '';
    const back = typeof rec.fields[backIdx] === 'string' ? rec.fields[backIdx].trim() : '';

    if (!front) {
      errors.push({
        row: rowNumber,
        location,
        code: 'MISSING_FRONT',
        message: `Row ${rowNumber} (lines ${rec.lineStart}-${rec.lineEnd}) is missing a front/question value.`,
      });
      continue;
    }

    if (!back) {
      errors.push({
        row: rowNumber,
        location,
        code: 'MISSING_BACK',
        message: `Row ${rowNumber} (lines ${rec.lineStart}-${rec.lineEnd}) is missing a back/answer value.`,
      });
      continue;
    }

    if (front.length > MAX_FIELD_LENGTH || back.length > MAX_FIELD_LENGTH) {
      errors.push({
        row: rowNumber,
        location,
        code: 'FIELD_TOO_LONG',
        message: `Row ${rowNumber} exceeds the ${MAX_FIELD_LENGTH} character limit.`,
      });
      continue;
    }

    const rawTags = tagIdx >= 0 ? rec.fields[tagIdx] : undefined;
    const rawHint = hintIdx >= 0 ? rec.fields[hintIdx] : undefined;
    const rawDifficulty = difficultyIdx >= 0 ? rec.fields[difficultyIdx] : undefined;

    const hint =
      typeof rawHint === 'string' && rawHint.trim()
        ? rawHint.trim().slice(0, MAX_HINT_LENGTH)
        : null;

    cards.push({
      rowNumber,
      location,
      front,
      back,
      hint,
      tags: normalizeTags(rawTags, { defaultTags: options.defaultTags || [] }),
      difficulty: normalizeDifficulty(rawDifficulty, options.defaultDifficulty || null),
    });
  }

  return { cards, errors, totalInputRows, truncated };
}

/**
 * Parses JSON input (Buffer, string, or parsed object/array) with strict null/scalar guards
 * and row-level location/error reporting.
 */
function parseJSONWithLocations(input, options = {}) {
  const maxRows =
    Number.isInteger(options.maxRows) && options.maxRows > 0
      ? options.maxRows
      : MAX_IMPORT_ROWS;

  if (input === null || input === undefined) {
    return {
      cards: [],
      errors: [
        {
          row: 1,
          location: { row: 1, index: 0 },
          code: 'INVALID_JSON',
          message: 'JSON input is empty or null.',
        },
      ],
      totalInputRows: 0,
      truncated: false,
    };
  }

  let parsed = input;
  if (Buffer.isBuffer(input) || typeof input === 'string') {
    const raw = (Buffer.isBuffer(input) ? input.toString('utf8') : input).replace(/^\uFEFF/, '').trim();
    if (!raw) {
      return { cards: [], errors: [], totalInputRows: 0, truncated: false };
    }
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        cards: [],
        errors: [
          {
            row: 1,
            location: { row: 1, index: 0 },
            code: 'INVALID_JSON',
            message: 'Invalid JSON format.',
          },
        ],
        totalInputRows: 0,
        truncated: false,
      };
    }
  }

  let items = null;
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.cards)) items = parsed.cards;
    else if (Array.isArray(parsed.items)) items = parsed.items;
    else if (Array.isArray(parsed.data)) items = parsed.data;
  }

  if (!Array.isArray(items)) {
    return {
      cards: [],
      errors: [
        {
          row: 1,
          location: { row: 1, index: 0 },
          code: 'INVALID_SCHEMA',
          message: 'JSON payload must be an array of cards or an object with a cards/items/data array.',
        },
      ],
      totalInputRows: 1,
      truncated: false,
    };
  }

  const totalInputRows = items.length;
  const truncated = totalInputRows > maxRows;
  const limit = Math.min(totalInputRows, maxRows);
  const cards = [];
  const errors = [];

  if (truncated) {
    errors.push({
      row: maxRows + 1,
      location: { row: maxRows + 1, index: maxRows },
      code: 'TOO_MANY_ROWS',
      message: `Input exceeds maximum of ${maxRows} rows; remaining rows were not processed.`,
    });
  }

  for (let i = 0; i < limit; i++) {
    const entry = items[i];
    const rowNumber = i + 1;
    const location = { row: rowNumber, index: i };

    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push({
        row: rowNumber,
        location,
        code: 'INVALID_ROW_TYPE',
        message: `Entry at index ${i} must be an object with front and back fields.`,
      });
      continue;
    }

    const rawFront = entry.front ?? entry.question ?? entry.term ?? entry.word;
    const rawBack = entry.back ?? entry.answer ?? entry.definition ?? entry.meaning;

    if (rawFront !== undefined && rawFront !== null && typeof rawFront !== 'string') {
      errors.push({
        row: rowNumber,
        location,
        code: 'INVALID_FIELD_TYPE',
        message: `Entry at index ${i} has a non-string front/question/term field.`,
      });
      continue;
    }

    if (rawBack !== undefined && rawBack !== null && typeof rawBack !== 'string') {
      errors.push({
        row: rowNumber,
        location,
        code: 'INVALID_FIELD_TYPE',
        message: `Entry at index ${i} has a non-string back/answer/definition field.`,
      });
      continue;
    }

    const front = typeof rawFront === 'string' ? rawFront.trim() : '';
    const back = typeof rawBack === 'string' ? rawBack.trim() : '';

    if (!front) {
      errors.push({
        row: rowNumber,
        location,
        code: 'MISSING_FRONT',
        message: `Entry at index ${i} is missing a front/question/term value.`,
      });
      continue;
    }

    if (!back) {
      errors.push({
        row: rowNumber,
        location,
        code: 'MISSING_BACK',
        message: `Entry at index ${i} is missing a back/answer/definition value.`,
      });
      continue;
    }

    if (front.length > MAX_FIELD_LENGTH || back.length > MAX_FIELD_LENGTH) {
      errors.push({
        row: rowNumber,
        location,
        code: 'FIELD_TOO_LONG',
        message: `Entry at index ${i} exceeds the ${MAX_FIELD_LENGTH} character limit.`,
      });
      continue;
    }

    const rawHint = entry.hint ?? entry.hints;
    const hint =
      typeof rawHint === 'string' && rawHint.trim()
        ? rawHint.trim().slice(0, MAX_HINT_LENGTH)
        : null;

    cards.push({
      rowNumber,
      location,
      front,
      back,
      hint,
      tags: normalizeTags(entry.tags, {
        starred: Boolean(entry.starred),
        defaultTags: options.defaultTags || [],
      }),
      difficulty: normalizeDifficulty(entry.difficulty, options.defaultDifficulty || null),
    });
  }

  return { cards, errors, totalInputRows, truncated };
}

/**
 * Legacy-compatible CSV parser returning normalized card array.
 */
async function parseCSV(buffer) {
  const { cards } = parseCSVWithLocations(buffer, {
    defaultTags: ['imported'],
    defaultDifficulty: 'Medium',
  });
  return cards.map(({ front, back, tags, hint, difficulty }) => ({
    front,
    back,
    tags: tags.length > 0 ? tags : ['imported'],
    hint,
    difficulty: difficulty ? difficulty.toLowerCase() : 'medium',
  }));
}

/**
 * Legacy-compatible JSON parser returning normalized card array.
 */
async function parseJSON(buffer) {
  const { cards, errors } = parseJSONWithLocations(buffer, {
    defaultTags: ['imported'],
    defaultDifficulty: 'Medium',
  });
  if (errors.some((e) => e.code === 'INVALID_JSON')) {
    throw new Error('Invalid JSON format.');
  }
  return cards.map(({ front, back, tags, hint, difficulty }) => ({
    front,
    back,
    tags: tags.length > 0 ? tags : ['imported'],
    hint,
    difficulty: difficulty ? difficulty.toLowerCase() : 'medium',
  }));
}

/**
 * Non-mutating duplicate detector.
 * Clones existingFronts so caller-supplied Sets are never mutated.
 */
function removeDuplicates(cards = [], existingFronts = new Set()) {
  const seenFronts = new Set(existingFronts);
  const uniqueCards = [];
  let duplicateCount = 0;

  for (const card of cards) {
    const front = card && typeof card.front === 'string' ? card.front : '';
    if (!seenFronts.has(front)) {
      uniqueCards.push({
        ...card,
        tags: Array.isArray(card.tags) ? [...card.tags] : card.tags,
      });
      seenFronts.add(front);
    } else {
      duplicateCount++;
    }
  }

  return { uniqueCards, duplicateCount };
}

function resolveFormat(format, input) {
  if (format && format !== 'auto') return format.toLowerCase();
  if (Array.isArray(input) || (input && typeof input === 'object' && !Buffer.isBuffer(input))) {
    return 'json';
  }
  const text = (Buffer.isBuffer(input) ? input.toString('utf8') : String(input || '')).trim();
  if (text.startsWith('{') || text.startsWith('[')) return 'json';
  return 'csv';
}

/**
 * Builds a bounded, versioned import plan with explicit row locations,
 * validation errors, exact duplicate detection, and conflict resolution choices.
 * Never mutates caller data or writes to the database.
 */
function buildImportPlan({
  format = 'auto',
  input,
  existingCards = [],
  deckId = null,
  deckRevision = 'new',
  termSeparator,
  cardSeparator,
  maxRows = MAX_IMPORT_ROWS,
  defaultConflictPolicy = 'skip',
  resolutions = {},
} = {}) {
  const resolvedFormat = resolveFormat(format, input);
  const safeDefaultPolicy = VALID_CONFLICT_ACTIONS.has(defaultConflictPolicy)
    ? defaultConflictPolicy
    : 'skip';

  let parsedResult;
  if (resolvedFormat === 'csv') {
    parsedResult = parseCSVWithLocations(input, { maxRows, delimiter: termSeparator || ',' });
  } else if (resolvedFormat === 'json') {
    parsedResult = parseJSONWithLocations(input, { maxRows });
  } else if (resolvedFormat === 'quizlet') {
    parsedResult = parseQuizletWithLocations(input, { maxRows, termSeparator, cardSeparator });
  } else {
    throw new ImportPlanError(`Unsupported import format: ${resolvedFormat}`, 400, 'UNSUPPORTED_FORMAT');
  }

  // Build non-mutating index of existing cards by normalized front
  const existingByFront = new Map();
  for (const existing of existingCards) {
    if (!existing || typeof existing.front !== 'string') continue;
    const key = normalizeComparisonText(existing.front);
    if (!key) continue;
    if (!existingByFront.has(key)) {
      existingByFront.set(key, {
        id: existing.id || null,
        front: existing.front,
        back: existing.back || '',
        tags: Array.isArray(existing.tags) ? [...existing.tags] : [],
        hint: existing.hint || null,
        difficulty: existing.difficulty || null,
      });
    }
  }

  const batchByFront = new Map();
  const items = [];
  let clozeCount = 0;

  for (const card of parsedResult.cards) {
    const frontKey = normalizeComparisonText(card.front);
    const backKey = normalizeComparisonText(card.back);
    const conflictId = `row_${card.rowNumber}`;

    const frontClozes = extractClozeDeletions(card.front);
    const backClozes = extractClozeDeletions(card.back);
    const cardClozeCount = frontClozes.length + backClozes.length;
    clozeCount += cardClozeCount;

    const existingMatch = existingByFront.get(frontKey) || null;
    const batchMatch = batchByFront.get(frontKey) || null;
    const matchedCard = existingMatch || batchMatch;

    let status = 'new';
    let allowedActions = ['create'];
    let defaultAction = 'create';
    let conflictSource = null;

    if (matchedCard) {
      const matchedBackKey = normalizeComparisonText(matchedCard.back);
      conflictSource = existingMatch ? 'existing_deck' : 'intra_batch';
      if (matchedBackKey === backKey) {
        status = 'exact_duplicate';
        allowedActions = ['skip', 'keep_both'];
        defaultAction = 'skip';
      } else {
        status = 'conflict';
        // Intra-batch conflicts cannot replace a DB row that doesn't exist yet unless we only allow skip/keep_both
        allowedActions = existingMatch ? ['skip', 'replace', 'keep_both'] : ['skip', 'keep_both'];
        defaultAction =
          safeDefaultPolicy === 'replace' && !existingMatch ? 'skip' : safeDefaultPolicy;
      }
    } else {
      batchByFront.set(frontKey, {
        rowNumber: card.rowNumber,
        front: card.front,
        back: card.back,
      });
    }

    const requestedAction =
      (resolutions && (resolutions[conflictId] ?? resolutions[String(card.rowNumber)])) || null;

    let action = defaultAction;
    if (requestedAction) {
      if (status === 'new') {
        action = 'create';
      } else if (status === 'exact_duplicate' && VALID_DUPLICATE_ACTIONS.has(requestedAction)) {
        action = requestedAction;
      } else if (status === 'conflict' && allowedActions.includes(requestedAction)) {
        action = requestedAction;
      }
    }

    items.push({
      rowNumber: card.rowNumber,
      conflictId,
      location: { ...card.location },
      status,
      conflictSource,
      action,
      allowedActions,
      clozeCount: cardClozeCount,
      card: {
        front: card.front,
        back: card.back,
        hint: card.hint || null,
        tags: [...card.tags],
        difficulty: card.difficulty || null,
      },
      existingCard: existingMatch ? { ...existingMatch, tags: [...existingMatch.tags] } : null,
      conflictsWithRow: !existingMatch && batchMatch ? batchMatch.rowNumber : null,
    });
  }

  const summary = {
    totalRows: parsedResult.totalInputRows,
    validCount: items.length,
    invalidCount: parsedResult.errors.length,
    newCount: items.filter((i) => i.status === 'new').length,
    exactDuplicateCount: items.filter((i) => i.status === 'exact_duplicate').length,
    conflictCount: items.filter((i) => i.status === 'conflict').length,
    willCreateCount: items.filter((i) => i.action === 'create' || i.action === 'keep_both').length,
    willReplaceCount: items.filter((i) => i.action === 'replace').length,
    willSkipCount: items.filter((i) => i.action === 'skip').length,
    clozeCount,
  };

  const planHash = computePlanHash({ format: resolvedFormat, deckId, items });

  return {
    planVersion: PLAN_VERSION,
    format: resolvedFormat,
    deckId: deckId || null,
    baseRevision: deckRevision || 'new',
    planHash,
    bounded: {
      maxRows,
      truncated: parsedResult.truncated,
      totalInputRows: parsedResult.totalInputRows,
    },
    summary,
    items,
    errors: parsedResult.errors,
  };
}

function getDefaultDeps() {
  const { sequelize } = require('../config/db');
  const FlashcardDeck = require('../models/FlashcardDeck');
  const Flashcard = require('../models/Flashcard');
  const Subject = require('../models/Subject');
  const FlashcardImportPlan = require('../models/FlashcardImportPlan');
  return { sequelize, FlashcardDeck, Flashcard, Subject, FlashcardImportPlan };
}

/**
 * Generates an owner-scoped validated import preview without mutating caller data
 * or writing any Flashcard/FlashcardDeck rows.
 */
async function previewDeckImport(params = {}, deps = getDefaultDeps()) {
  const {
    userId,
    deckId = null,
    subjectId = null,
    format = 'auto',
    input,
    termSeparator,
    cardSeparator,
    maxRows = MAX_IMPORT_ROWS,
    defaultConflictPolicy = 'skip',
    resolutions = {},
  } = params;

  if (!userId) {
    throw new ImportPlanError('Authentication required.', 401, 'UNAUTHORIZED');
  }

  const { FlashcardDeck, Flashcard, Subject, FlashcardImportPlan } = deps;

  let existingCards = [];
  let baseRevision = 'new';

  if (deckId) {
    const deck = await FlashcardDeck.findByPk(deckId);
    if (!deck) {
      throw new ImportPlanError('Deck not found.', 404, 'DECK_NOT_FOUND');
    }
    if (deck.user !== userId) {
      throw new ImportPlanError('You do not have permission to access this deck.', 403, 'FORBIDDEN');
    }
    existingCards = await Flashcard.findAll({
      where: { deckId: deck.id, user: userId },
      attributes: ['id', 'front', 'back', 'tags', 'hint', 'difficulty'],
    });
    baseRevision = computeDeckRevision(deck, existingCards);
  } else if (subjectId) {
    const subject = await Subject.findOne({ where: { id: subjectId, user: userId } });
    if (!subject) {
      throw new ImportPlanError('Subject not found.', 404, 'SUBJECT_NOT_FOUND');
    }
  }

  const plan = buildImportPlan({
    format,
    input,
    existingCards,
    deckId,
    deckRevision: baseRevision,
    termSeparator,
    cardSeparator,
    maxRows,
    defaultConflictPolicy,
    resolutions,
  });

  let planId = null;
  if (FlashcardImportPlan && typeof FlashcardImportPlan.create === 'function') {
    const savedPlan = await FlashcardImportPlan.create({
      user: userId,
      deckId: deckId || null,
      subjectId: subjectId || null,
      format: plan.format,
      planVersion: plan.planVersion,
      baseRevision: plan.baseRevision,
      planHash: plan.planHash,
      status: 'previewed',
      payload: plan,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    });
    planId = savedPlan.id;
  }

  return {
    planId,
    ...plan,
  };
}

function applyCommitResolutions(plan, resolutions = {}) {
  const items = (plan.items || []).map((item) => {
    const requested =
      resolutions[item.conflictId] ?? resolutions[String(item.rowNumber)] ?? null;

    let action = item.action;
    if (requested) {
      if (item.status === 'exact_duplicate' && VALID_DUPLICATE_ACTIONS.has(requested)) {
        action = requested;
      } else if (
        item.status === 'conflict' &&
        Array.isArray(item.allowedActions) &&
        item.allowedActions.includes(requested)
      ) {
        action = requested;
      }
    }
    return { ...item, action };
  });

  const summary = {
    ...plan.summary,
    willCreateCount: items.filter((i) => i.action === 'create' || i.action === 'keep_both').length,
    willReplaceCount: items.filter((i) => i.action === 'replace').length,
    willSkipCount: items.filter((i) => i.action === 'skip').length,
  };

  return { ...plan, items, summary };
}

/**
 * Commits an owner-scoped import plan atomically against the deck's current revision.
 * Rejects stale previews and replays committed imports idempotently.
 */
async function commitDeckImport(params = {}, deps = getDefaultDeps()) {
  const {
    userId,
    planId = null,
    deckId = null,
    subjectId = null,
    deckName = null,
    expectedRevision = null,
    resolutions = {},
    idempotencyKey = null,
    format = 'auto',
    input = null,
    termSeparator,
    cardSeparator,
    maxRows = MAX_IMPORT_ROWS,
    defaultConflictPolicy = 'skip',
  } = params;

  if (!userId) {
    throw new ImportPlanError('Authentication required.', 401, 'UNAUTHORIZED');
  }

  const { sequelize, FlashcardDeck, Flashcard, Subject, FlashcardImportPlan } = deps;

  return sequelize.transaction(async (transaction) => {
    // 1. Idempotency replay by idempotencyKey
    if (idempotencyKey && FlashcardImportPlan && typeof FlashcardImportPlan.findOne === 'function') {
      const existingByKey = await FlashcardImportPlan.findOne({
        where: { user: userId, idempotencyKey, status: 'committed' },
        transaction,
      });
      if (existingByKey) {
        if (planId && existingByKey.id !== planId) {
          throw new ImportPlanError(
            'Idempotency key was already used for a different import plan.',
            409,
            'IDEMPOTENCY_KEY_MISMATCH'
          );
        }
        return {
          ...(existingByKey.commitResult || {}),
          idempotentReplay: true,
        };
      }
    }

    // 2. Load previewed plan if planId provided
    let planRecord = null;
    let planData = null;

    if (planId) {
      if (!FlashcardImportPlan || typeof FlashcardImportPlan.findByPk !== 'function') {
        throw new ImportPlanError('Import plan storage unavailable.', 500, 'PLAN_STORAGE_UNAVAILABLE');
      }
      planRecord = await FlashcardImportPlan.findByPk(planId, { transaction });
      if (!planRecord) {
        throw new ImportPlanError('Import plan not found.', 404, 'PLAN_NOT_FOUND');
      }
      if (planRecord.user !== userId) {
        throw new ImportPlanError('You do not have permission to commit this import plan.', 403, 'FORBIDDEN');
      }
      if (planRecord.status === 'committed') {
        return {
          ...(planRecord.commitResult || {}),
          idempotentReplay: true,
        };
      }
      planData = applyCommitResolutions(planRecord.payload, resolutions);
    } else if (input === null || input === undefined) {
      throw new ImportPlanError('Either planId or import input is required.', 400, 'MISSING_INPUT');
    }

    const effectiveDeckId = deckId || (planRecord && planRecord.deckId) || null;
    const effectiveSubjectId = subjectId || (planRecord && planRecord.subjectId) || null;

    let deck = null;
    let existingCards = [];

    if (effectiveDeckId) {
      deck = await FlashcardDeck.findOne({
        where: { id: effectiveDeckId },
        transaction,
        ...(transaction && transaction.LOCK ? { lock: transaction.LOCK.UPDATE } : {}),
      });
      if (!deck) {
        throw new ImportPlanError('Deck not found.', 404, 'DECK_NOT_FOUND');
      }
      if (deck.user !== userId) {
        throw new ImportPlanError('You do not have permission to import into this deck.', 403, 'FORBIDDEN');
      }

      existingCards = await Flashcard.findAll({
        where: { deckId: deck.id, user: userId },
        attributes: ['id', 'front', 'back', 'tags', 'hint', 'difficulty'],
        transaction,
      });

      const currentRevision = computeDeckRevision(deck, existingCards);
      const revisionToMatch = expectedRevision || (planRecord && planRecord.baseRevision);
      if (revisionToMatch && revisionToMatch !== currentRevision) {
        throw new ImportPlanError(
          'Deck has changed since preview. Refresh the preview and review conflicts before committing.',
          409,
          'STALE_DECK_REVISION',
          { expectedRevision: revisionToMatch, currentRevision }
        );
      }
    } else {
      if (expectedRevision && expectedRevision !== 'new') {
        throw new ImportPlanError(
          'Expected revision does not match a new deck.',
          409,
          'STALE_DECK_REVISION',
          { expectedRevision, currentRevision: 'new' }
        );
      }
      if (effectiveSubjectId) {
        const subject = await Subject.findOne({
          where: { id: effectiveSubjectId, user: userId },
          transaction,
        });
        if (!subject) {
          throw new ImportPlanError('Subject not found.', 404, 'SUBJECT_NOT_FOUND');
        }
      }
    }

    // Build plan on the fly if no planRecord was loaded
    if (!planData) {
      const currentRevision = deck ? computeDeckRevision(deck, existingCards) : 'new';
      planData = buildImportPlan({
        format,
        input,
        existingCards,
        deckId: effectiveDeckId,
        deckRevision: currentRevision,
        termSeparator,
        cardSeparator,
        maxRows,
        defaultConflictPolicy,
        resolutions,
      });
    }

    if (!planData.items || planData.items.length === 0) {
      throw new ImportPlanError(
        'No valid flashcards to import.',
        400,
        'NO_VALID_CARDS',
        { errors: planData.errors || [] }
      );
    }

    // Create deck if importing into a new deck
    if (!deck) {
      deck = await FlashcardDeck.create(
        {
          name: deckName || 'Imported Deck',
          user: userId,
          subject: effectiveSubjectId || null,
          revision: 1,
        },
        { transaction }
      );
    }

    const resolvedSubjectId = effectiveSubjectId || deck.subject || null;
    const toCreate = [];
    const toReplace = [];
    let skippedCount = 0;

    for (const item of planData.items) {
      if (item.action === 'skip') {
        skippedCount++;
        continue;
      }
      if (item.action === 'replace' && item.existingCard && item.existingCard.id) {
        toReplace.push(item);
        continue;
      }
      // 'create' or 'keep_both'
      toCreate.push({
        user: userId,
        subject: resolvedSubjectId,
        deckId: deck.id,
        front: item.card.front,
        back: item.card.back,
        hint: item.card.hint || null,
        tags: Array.isArray(item.card.tags) ? item.card.tags : [],
        difficulty: item.card.difficulty || null,
        interval: 1,
        repetitions: 0,
        efactor: 2.5,
      });
    }

    let createdCards = [];
    if (toCreate.length > 0 && resolvedSubjectId) {
      createdCards = await Flashcard.bulkCreate(toCreate, { transaction });
    }

    let replacedCount = 0;
    for (const item of toReplace) {
      if (!resolvedSubjectId) break;
      await Flashcard.update(
        {
          back: item.card.back,
          hint: item.card.hint || null,
          tags: Array.isArray(item.card.tags) ? item.card.tags : [],
          difficulty: item.card.difficulty || null,
        },
        {
          where: { id: item.existingCard.id, user: userId, deckId: deck.id },
          transaction,
        }
      );
      replacedCount++;
    }

    deck.revision = (deck.revision || 1) + 1;
    await deck.save({ transaction });

    const updatedCards =
      resolvedSubjectId && typeof Flashcard.findAll === 'function'
        ? await Flashcard.findAll({
            where: { deckId: deck.id, user: userId },
            attributes: ['id', 'front', 'back', 'tags', 'hint', 'difficulty'],
            transaction,
          })
        : [];
    const newRevision = computeDeckRevision(deck, updatedCards);

    const commitResult = {
      success: true,
      planVersion: planData.planVersion,
      planId: planRecord ? planRecord.id : null,
      deckId: deck.id,
      deckRevision: newRevision,
      createdCount: createdCards.length,
      replacedCount,
      skippedCount,
      totalParsed: planData.items.length,
      summary: planData.summary,
      errors: planData.errors || [],
      cards: planData.items.map((i) => i.card),
      idempotentReplay: false,
    };

    if (planRecord) {
      planRecord.status = 'committed';
      planRecord.deckId = deck.id;
      planRecord.idempotencyKey = idempotencyKey || planRecord.idempotencyKey;
      planRecord.commitResult = commitResult;
      planRecord.committedAt = new Date();
      await planRecord.save({ transaction });
    } else if (FlashcardImportPlan && typeof FlashcardImportPlan.create === 'function') {
      const createdPlanRecord = await FlashcardImportPlan.create(
        {
          user: userId,
          deckId: deck.id,
          subjectId: resolvedSubjectId,
          format: planData.format,
          planVersion: planData.planVersion,
          baseRevision: planData.baseRevision,
          planHash: planData.planHash,
          idempotencyKey: idempotencyKey || null,
          status: 'committed',
          payload: planData,
          commitResult,
          committedAt: new Date(),
        },
        { transaction }
      );
      commitResult.planId = createdPlanRecord.id;
    }

    return commitResult;
  });
}

module.exports = {
  PLAN_VERSION,
  MAX_IMPORT_ROWS,
  MAX_FIELD_LENGTH,
  MAX_HINT_LENGTH,
  ImportPlanError,
  parseCSV,
  parseJSON,
  parseCSVWithLocations,
  parseJSONWithLocations,
  removeDuplicates,
  buildImportPlan,
  computeDeckRevision,
  previewDeckImport,
  commitDeckImport,
};
