/**
 * @fileoverview Controller for handling flashcard deck import previews,
 * conflict resolution, and atomic owner-scoped commits.
 */
const deckImporterService = require('../services/deckImporterService');

function detectFormatFromRequest(req) {
  if (req.body?.format && req.body.format !== 'auto') {
    return String(req.body.format).toLowerCase();
  }
  if (req.file) {
    const name = (req.file.originalname || '').toLowerCase();
    const mime = (req.file.mimetype || '').toLowerCase();
    if (name.endsWith('.json') || mime === 'application/json') return 'json';
    if (name.endsWith('.tsv') || name.endsWith('.txt') || mime === 'text/tab-separated-values' || mime === 'text/plain') {
      return 'quizlet';
    }
    if (name.endsWith('.csv') || mime === 'text/csv') return 'csv';
  }
  if (req.body?.cards !== undefined) return 'json';
  if (typeof req.body?.text === 'string') return 'quizlet';
  return 'auto';
}

function extractInputFromRequest(req) {
  if (req.file && req.file.buffer) {
    return req.file.buffer;
  }
  if (req.body && req.body.cards !== undefined) {
    return typeof req.body.cards === 'string'
      ? req.body.cards
      : { cards: req.body.cards };
  }
  if (req.body && typeof req.body.text === 'string') {
    return req.body.text;
  }
  return null;
}

function parseJsonBodyField(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function handleControllerError(res, error, fallbackMessage) {
  if (error instanceof deckImporterService.ImportPlanError || error?.statusCode) {
    return res.status(error.statusCode || 400).json({
      success: false,
      code: error.code || 'IMPORT_PLAN_ERROR',
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    });
  }
  console.error(fallbackMessage, error);
  return res.status(500).json({
    success: false,
    message: error?.message || fallbackMessage,
  });
}

/**
 * Parses uploaded file or text/JSON payload and returns a bounded versioned import plan
 * with row locations, validation errors, exact duplicates, and explicit conflicts.
 */
const previewImport = async (req, res) => {
  try {
    const input = extractInputFromRequest(req);
    if (input === null || (typeof input === 'string' && !input.trim()) || (Buffer.isBuffer(input) && input.length === 0)) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_INPUT',
        message: 'A file, text, or cards payload is required for import preview.',
      });
    }

    const format = detectFormatFromRequest(req);
    const {
      deckId = null,
      subjectId = null,
      termSeparator,
      cardSeparator,
      defaultConflictPolicy = 'skip',
    } = req.body || {};

    const resolutions = parseJsonBodyField(req.body?.resolutions, {});

    const plan = await deckImporterService.previewDeckImport({
      userId: req.user.id,
      deckId: deckId || null,
      subjectId: subjectId || null,
      format,
      input,
      termSeparator,
      cardSeparator,
      defaultConflictPolicy,
      resolutions,
    });

    return res.status(200).json({
      success: true,
      data: plan,
    });
  } catch (error) {
    return handleControllerError(res, error, 'Error previewing import:');
  }
};

/**
 * Atomically commits a previewed import plan against the deck's expected revision.
 */
const finalizeImport = async (req, res) => {
  try {
    const {
      planId = null,
      deckId = null,
      subjectId = null,
      deckName = null,
      expectedRevision = null,
      idempotencyKey = null,
      defaultConflictPolicy = 'skip',
    } = req.body || {};

    const resolutions = parseJsonBodyField(req.body?.resolutions, {});

    const result = await deckImporterService.commitDeckImport({
      userId: req.user.id,
      planId,
      deckId,
      subjectId,
      deckName,
      expectedRevision,
      resolutions,
      idempotencyKey: idempotencyKey || req.headers['x-idempotency-key'] || null,
      defaultConflictPolicy,
    });

    const statusCode = result.idempotentReplay ? 200 : 201;
    return res.status(statusCode).json({
      success: true,
      message: `Successfully imported flashcards to deck: ${deckName || 'Imported Deck'}`,
      data: result,
    });
  } catch (error) {
    return handleControllerError(res, error, 'Error finalizing import:');
  }
};

module.exports = {
  previewImport,
  finalizeImport,
};
