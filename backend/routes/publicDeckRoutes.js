const express = require('express');
const multer = require('multer');
const { getPublicDeckById } = require('../controllers/flashcardDeckController');
const { exportDeckToAnki, importDeckFromAnki } = require('../controllers/ankiController');
const deckImporterService = require('../services/deckImporterService');
const { protect } = require('../middleware/auth');

const router = express.Router();

const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
});

// Public shared deck view
router.get('/shared/:deckId', getPublicDeckById);

// Anki Package Import: POST /api/decks/import/anki
router.post('/import/anki', protect, memoryUpload.single('file'), importDeckFromAnki);

// Anki Package Export: GET /api/decks/:id/export/anki
router.get('/:id/export/anki', protect, exportDeckToAnki);

// Quizlet Text/Delimited Import: POST /api/decks/import/quizlet
router.post('/import/quizlet', protect, memoryUpload.single('file'), async (req, res) => {
  try {
    let input = '';
    if (req.file && req.file.buffer) {
      input = req.file.buffer.toString('utf8');
    } else if (req.body && req.body.text) {
      input = req.body.text;
    } else if (req.body && req.body.cards) {
      input = JSON.stringify(req.body.cards);
    }

    if (!input || !input.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Quizlet export text or file upload is required.',
      });
    }

    const {
      termSeparator,
      cardSeparator,
      deckName,
      subjectId,
      deckId,
      expectedRevision,
      idempotencyKey,
      defaultConflictPolicy,
      resolutions,
      preview,
    } = req.body || {};

    let parsedResolutions = {};
    if (resolutions && typeof resolutions === 'object') {
      parsedResolutions = resolutions;
    } else if (typeof resolutions === 'string' && resolutions.trim()) {
      try {
        parsedResolutions = JSON.parse(resolutions);
      } catch {
        parsedResolutions = {};
      }
    }

    if (preview === true || preview === 'true' || req.query?.preview === 'true') {
      const plan = await deckImporterService.previewDeckImport({
        userId: req.user.id,
        deckId: deckId || null,
        subjectId: subjectId || null,
        format: 'quizlet',
        input,
        termSeparator,
        cardSeparator,
        defaultConflictPolicy: defaultConflictPolicy || 'skip',
        resolutions: parsedResolutions,
      });

      if (!plan.items || plan.items.length === 0) {
        return res.status(400).json({
          success: false,
          code: 'NO_VALID_CARDS',
          message: 'No valid flashcards could be parsed from the Quizlet input.',
          errors: plan.errors || [],
        });
      }

      return res.status(200).json({
        success: true,
        plan,
      });
    }

    const result = await deckImporterService.commitDeckImport({
      userId: req.user.id,
      deckId: deckId || null,
      subjectId: subjectId || null,
      deckName: deckName || 'Imported Quizlet Deck',
      expectedRevision: expectedRevision || null,
      resolutions: parsedResolutions,
      idempotencyKey: idempotencyKey || req.headers['x-idempotency-key'] || null,
      format: 'quizlet',
      input,
      termSeparator,
      cardSeparator,
      defaultConflictPolicy: defaultConflictPolicy || 'skip',
    });

    return res.status(200).json({
      success: true,
      message: `Successfully parsed ${result.totalParsed} flashcards from Quizlet.`,
      planId: result.planId || null,
      deckId: result.deckId || null,
      deckRevision: result.deckRevision || null,
      totalImported: result.totalParsed,
      cards: result.cards || [],
      savedCount: result.createdCount,
      replacedCount: result.replacedCount || 0,
      skippedCount: result.skippedCount || 0,
      summary: result.summary,
      errors: result.errors || [],
      idempotentReplay: Boolean(result.idempotentReplay),
    });
  } catch (error) {
    if (error instanceof deckImporterService.ImportPlanError || error?.statusCode) {
      return res.status(error.statusCode || 400).json({
        success: false,
        code: error.code || 'IMPORT_PLAN_ERROR',
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      });
    }
    console.error('Error in importDeckFromQuizlet:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to import Quizlet deck: ' + error.message,
    });
  }
});

module.exports = router;
