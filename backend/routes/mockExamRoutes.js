/**
 * @fileoverview API routes for proctored mock exam simulator sessions.
 */
const express = require('express');
const router = express.Router();
const mockExamController = require('../controllers/mockExamController');
const { protect } = require('../middleware/auth');

/**
 * @route   GET /api/mock-exams/history
 * @desc    Retrieve user mock exam history grouped by standard vs accommodated timing
 * @access  Private
 */
router.get('/mock-exams/history', protect, mockExamController.getMockExamHistory);

/**
 * @route   POST /api/mock-exams/:id/start
 * @desc    Start secure proctored mock exam session
 * @access  Private
 */
router.post('/mock-exams/:id/start', protect, mockExamController.startMockExam);

/**
 * @route   POST /api/mock-exams/:sessionId/heartbeat
 * @desc    Periodic sync heartbeat for current state updates
 * @access  Private
 */
router.post('/mock-exams/:sessionId/heartbeat', protect, mockExamController.submitHeartbeat);

/**
 * @route   GET /api/mock-exams/:sessionId/sync
 * @desc    Reconcile authoritative server timing state on reconnect
 * @access  Private
 */
router.get('/mock-exams/:sessionId/sync', protect, mockExamController.syncMockExam);

/**
 * @route   POST /api/mock-exams/:sessionId/break
 * @desc    Start or end an approved bounded break during an exam session
 * @access  Private
 */
router.post('/mock-exams/:sessionId/break', protect, mockExamController.toggleBreak);

/**
 * @route   POST /api/mock-exams/:sessionId/submit
 * @desc    Submit, grade mock attempt, and retrieve scorecard
 * @access  Private
 */
router.post('/mock-exams/:sessionId/submit', protect, mockExamController.submitMockExam);

module.exports = router;
