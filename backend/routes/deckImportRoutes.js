/**
 * @fileoverview API routes for Validated Flashcard Deck Importer.
 */
const express = require('express');
const router = express.Router();
const multer = require('multer');
const deckImportController = require('../controllers/deckImportController');
const { protect } = require('../middleware/auth');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    if (
      file.mimetype === 'text/csv' ||
      file.mimetype === 'application/json' ||
      file.mimetype === 'text/plain' ||
      file.mimetype === 'text/tab-separated-values' ||
      file.originalname.match(/\.(csv|json|txt|tsv)$/i)
    ) {
      cb(null, true);
    } else {
      cb(new Error('Only CSV, JSON, TSV, and TXT files are allowed.'), false);
    }
  },
});

/**
 * @route   POST /api/deck-import/preview
 * @desc    Parse uploaded file or text and return a bounded versioned import plan
 * @access  Private
 */
router.post('/preview', protect, upload.single('file'), deckImportController.previewImport);

/**
 * @route   POST /api/deck-import/finalize
 * @desc    Atomically commit a previewed import plan against a deck revision
 * @access  Private
 */
router.post('/finalize', protect, deckImportController.finalizeImport);

/**
 * @route   POST /api/deck-import/commit
 * @desc    Alias for /finalize
 * @access  Private
 */
router.post('/commit', protect, deckImportController.finalizeImport);

module.exports = router;
