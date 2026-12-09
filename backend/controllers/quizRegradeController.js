const quizRegradeService = require('../services/quizRegradeService');
const { QuizRegradeJob } = require('../models');

exports.previewQuizRegrade = async (req, res) => {
  try {
    const { id } = req.params;
    const { answerKeyVersion, rubricVersion, gradingReason, updatedKeySpec, attemptIds } = req.body || {};
    const preview = await quizRegradeService.previewRegrade({
      quizId: id,
      answerKeyVersion,
      rubricVersion,
      gradingReason,
      updatedKeySpec,
      attemptIds,
    });
    return res.status(200).json({ success: true, data: preview });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || 'Failed to preview quiz regrade',
    });
  }
};

exports.approveAndRunQuizRegrade = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      idempotencyKey,
      answerKeyVersion,
      rubricVersion,
      gradingReason,
      updatedKeySpec,
      attemptIds,
    } = req.body || {};

    const result = await quizRegradeService.approveAndRunRegrade({
      quizId: id,
      idempotencyKey,
      answerKeyVersion,
      rubricVersion,
      gradingReason,
      updatedKeySpec,
      reviewerId: req.user.id,
      attemptIds,
    });

    const status = result.job.status === 'partial_failure' ? 207 : 200;
    return res.status(status).json({
      success: true,
      idempotentReplay: result.idempotentReplay,
      data: result.job,
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || 'Failed to execute quiz regrade',
    });
  }
};

exports.resumeQuizRegradeJob = async (req, res) => {
  try {
    const { jobId } = req.params;
    const result = await quizRegradeService.resumeRegradeJob(jobId, req.user.id);
    const status = result.job.status === 'partial_failure' ? 207 : 200;
    return res.status(status).json({
      success: true,
      idempotentReplay: result.idempotentReplay,
      data: result.job,
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || 'Failed to resume quiz regrade job',
    });
  }
};

exports.getQuizRegradeJob = async (req, res) => {
  try {
    const job = await QuizRegradeJob.findByPk(req.params.jobId);
    if (!job) {
      return res.status(404).json({ success: false, error: 'Regrade job not found' });
    }
    return res.status(200).json({ success: true, data: job });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch regrade job',
    });
  }
};

exports.getAttemptAuditRevisions = async (req, res) => {
  try {
    const history = await quizRegradeService.getAttemptAuditHistory(req.params.attemptId);
    return res.status(200).json({ success: true, data: history });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || 'Failed to fetch attempt audit revisions',
    });
  }
};

exports.getStudentAttemptRevisions = async (req, res) => {
  try {
    const history = await quizRegradeService.getStudentGradeHistory(
      req.params.attemptId,
      req.user.id
    );
    return res.status(200).json({ success: true, data: history });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message || 'Failed to fetch grade revision history',
    });
  }
};
