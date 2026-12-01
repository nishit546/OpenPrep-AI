const { v4: uuidv4 } = require('uuid');
const defaultModels = require('../models');
const defaultAnalyticsService = require('./analyticsAggregationService');

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function resolveQuestionsList(quiz) {
  if (!quiz) return [];
  if (Array.isArray(quiz.questions)) return quiz.questions;
  if (typeof quiz.questions === 'string') {
    try {
      const parsed = JSON.parse(quiz.questions);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Pure deterministic re-evaluation of an attempt's immutable submitted answers
 * against a corrected answer key / rubric specification.
 * Never mutates the original submitted answers or discloses unreleased answer keys.
 */
function evaluateAttemptWithKey(attempt, questions = [], updatedKeySpec = {}, quizTopicId = null) {
  const submittedAnswers = Array.isArray(attempt.answers) ? attempt.answers : [];
  const mcqOverrides = (updatedKeySpec && updatedKeySpec.mcqOverrides) || {};
  const awardFullCredit = new Set(
    Array.isArray(updatedKeySpec?.awardFullCreditQuestions)
      ? updatedKeySpec.awardFullCreditQuestions.map(String)
      : []
  );
  const subjectiveOverrides =
    (updatedKeySpec && updatedKeySpec.attemptSubjectiveOverrides?.[attempt.id]) ||
    (updatedKeySpec && updatedKeySpec.subjectiveOverrides) ||
    {};

  let totalEarnedPoints = 0;
  let totalMaxPoints = 0;
  const evaluatedBreakdown = [];

  for (const q of questions) {
    const qId = String(q._id || q.id);
    const userAns = submittedAnswers.find((ans) => String(ans.questionId) === qId);
    const isSubjective = q.questionType === 'SUBJECTIVE' || (!q.options && q.idealAnswer);

    if (isSubjective) {
      const override = subjectiveOverrides[qId];
      const existingEval = userAns && userAns.evaluation ? userAns.evaluation : null;
      const maxPoints =
        (override && typeof override.maxScore === 'number' ? override.maxScore : null) ??
        (existingEval && typeof existingEval.maxScore === 'number' ? existingEval.maxScore : null) ??
        (q.maxScore || 10);

      let earnedPoints = existingEval && typeof existingEval.score === 'number' ? existingEval.score : 0;
      if (awardFullCredit.has(qId)) {
        earnedPoints = maxPoints;
      } else if (override && typeof override.score === 'number') {
        earnedPoints = Math.max(0, Math.min(maxPoints, override.score));
      }

      totalEarnedPoints += earnedPoints;
      totalMaxPoints += maxPoints;
      const isCorrect = maxPoints > 0 ? earnedPoints / maxPoints >= 0.5 : false;

      evaluatedBreakdown.push({
        questionId: qId,
        questionType: 'SUBJECTIVE',
        isCorrect,
        earnedPoints,
        maxPoints,
      });
    } else {
      const maxPoints = 1;
      totalMaxPoints += maxPoints;
      const selected = userAns && userAns.selectedAnswer !== undefined ? userAns.selectedAnswer : -1;
      const effectiveCorrectAnswer = Object.prototype.hasOwnProperty.call(mcqOverrides, qId)
        ? mcqOverrides[qId]
        : q.correctAnswer;

      let isCorrect = false;
      if (awardFullCredit.has(qId)) {
        isCorrect = true;
      } else if (Array.isArray(effectiveCorrectAnswer)) {
        isCorrect = effectiveCorrectAnswer.includes(selected);
      } else {
        isCorrect = selected === effectiveCorrectAnswer;
      }

      const earnedPoints = isCorrect ? 1 : 0;
      totalEarnedPoints += earnedPoints;

      evaluatedBreakdown.push({
        questionId: qId,
        questionType: 'MCQ',
        isCorrect,
        earnedPoints,
        maxPoints,
      });
    }
  }

  const newScore = totalMaxPoints > 0 ? Math.round((totalEarnedPoints / totalMaxPoints) * 100) : 0;
  const previousScore = typeof attempt.score === 'number' ? attempt.score : 0;
  const scoreDelta = Number((newScore - previousScore).toFixed(2));

  const weakTopics = [];
  const strongTopics = [];
  if (quizTopicId) {
    if (newScore < 50) weakTopics.push(quizTopicId);
    else if (newScore > 80) strongTopics.push(quizTopicId);
  }

  return {
    previousScore,
    newScore,
    scoreDelta,
    unchanged: scoreDelta === 0,
    evaluatedBreakdown,
    weakTopics,
    strongTopics,
  };
}

/**
 * Dry-run impact preview for an authorized reviewer before approving a regrade.
 */
async function previewRegrade(
  { quizId, answerKeyVersion = 'v1', rubricVersion = 'v1', gradingReason = '', updatedKeySpec = {}, attemptIds = null },
  deps = {}
) {
  const models = deps.models || defaultModels;
  const { Quiz, QuizAttempt } = models;

  const quiz = await Quiz.findByPk(quizId);
  if (!quiz) {
    const err = new Error('Quiz not found');
    err.statusCode = 404;
    throw err;
  }

  const where = { quiz: quizId };
  if (Array.isArray(attemptIds) && attemptIds.length > 0) {
    where.id = attemptIds;
  }

  const attempts = await QuizAttempt.findAll({ where, order: [['createdAt', 'ASC']] });
  const questions = resolveQuestionsList(quiz);

  let affectedCount = 0;
  let unchangedCount = 0;
  let deltaSum = 0;

  const previewAttempts = attempts.map((attempt) => {
    const evaluation = evaluateAttemptWithKey(attempt, questions, updatedKeySpec, quiz.topic || null);
    if (evaluation.unchanged) unchangedCount += 1;
    else affectedCount += 1;
    deltaSum += evaluation.scoreDelta;

    return {
      attemptId: attempt.id,
      userId: attempt.user,
      currentScore: evaluation.previousScore,
      projectedScore: evaluation.newScore,
      scoreDelta: evaluation.scoreDelta,
      unchanged: evaluation.unchanged,
    };
  });

  return {
    quizId,
    answerKeyVersion,
    rubricVersion,
    gradingReason,
    totalAttempts: attempts.length,
    affectedCount,
    unchangedCount,
    averageDelta: attempts.length > 0 ? Number((deltaSum / attempts.length).toFixed(2)) : 0,
    attempts: previewAttempts,
  };
}

async function processSingleAttempt({
  attemptId,
  quiz,
  questions,
  job,
  reviewerId,
  models,
  analyticsService,
}) {
  const { sequelize, QuizAttempt, QuizGradeRevision } = models;

  const outcome = await sequelize.transaction(async (transaction) => {
    const attempt = await QuizAttempt.findOne({
      where: { id: attemptId, quiz: quiz.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!attempt) {
      throw new Error(`QuizAttempt ${attemptId} not found for quiz ${quiz.id}`);
    }

    // Idempotency guard: if this job already produced a revision for this attempt, skip
    const existingForJob = await QuizGradeRevision.findOne({
      where: { regradeJobId: job.id, attemptId: attempt.id },
      transaction,
    });
    if (existingForJob) {
      return {
        skipped: true,
        unchanged: existingForJob.scoreDelta === 0,
        revision: existingForJob,
      };
    }

    // Preserve originalScore and baseline revision #1 if not yet recorded
    if (attempt.originalScore === null || attempt.originalScore === undefined) {
      attempt.originalScore = attempt.score;
    }

    const existingRevisions = await QuizGradeRevision.findAll({
      where: { attemptId: attempt.id },
      order: [['revisionNumber', 'ASC']],
      transaction,
    });

    if (existingRevisions.length === 0) {
      await QuizGradeRevision.create(
        {
          attemptId: attempt.id,
          quizId: quiz.id,
          userId: attempt.user,
          regradeJobId: null,
          revisionNumber: 1,
          status: 'superseded',
          previousScore: null,
          newScore: attempt.originalScore,
          scoreDelta: 0,
          answerKeyVersion: 'v1',
          rubricVersion: 'v1',
          gradingReason: 'Initial submission grade',
          reviewerId: null,
          submittedAnswersSnapshot: cloneJson(attempt.answers || []),
          evaluatedBreakdown: [],
          weakTopics: cloneJson(attempt.weakTopics || []),
          strongTopics: cloneJson(attempt.strongTopics || []),
          isInitial: true,
        },
        { transaction }
      );
    } else {
      await QuizGradeRevision.update(
        { status: 'superseded' },
        { where: { attemptId: attempt.id, status: 'accepted' }, transaction }
      );
    }

    const lastRevNum =
      existingRevisions.length > 0
        ? existingRevisions[existingRevisions.length - 1].revisionNumber
        : 1;
    const nextRevisionNumber = Math.max(lastRevNum + 1, (attempt.currentRevisionNumber || 1) + 1);

    const evaluation = evaluateAttemptWithKey(attempt, questions, job.updatedKeySpec || {}, quiz.topic || null);

    const revision = await QuizGradeRevision.create(
      {
        attemptId: attempt.id,
        quizId: quiz.id,
        userId: attempt.user,
        regradeJobId: job.id,
        revisionNumber: nextRevisionNumber,
        status: 'accepted',
        previousScore: evaluation.previousScore,
        newScore: evaluation.newScore,
        scoreDelta: evaluation.scoreDelta,
        answerKeyVersion: job.answerKeyVersion,
        rubricVersion: job.rubricVersion,
        gradingReason: job.gradingReason,
        reviewerId,
        submittedAnswersSnapshot: cloneJson(attempt.answers || []),
        evaluatedBreakdown: evaluation.evaluatedBreakdown,
        weakTopics: evaluation.weakTopics,
        strongTopics: evaluation.strongTopics,
        isInitial: false,
      },
      { transaction }
    );

    // Update current grade projection on QuizAttempt without rewriting original answers or originalScore
    attempt.score = evaluation.newScore;
    attempt.acceptedRevisionId = revision.id;
    attempt.currentRevisionNumber = nextRevisionNumber;
    attempt.regradedAt = new Date();
    attempt.weakTopics = evaluation.weakTopics;
    attempt.strongTopics = evaluation.strongTopics;
    await attempt.save({ transaction });

    return {
      skipped: false,
      unchanged: evaluation.unchanged,
      revision,
      attempt,
      evaluation,
    };
  });

  if (!outcome.skipped && !outcome.unchanged && quiz.subject) {
    await analyticsService.recordQuizRegradeEvent(
      {
        userId: outcome.attempt.user,
        subject: quiz.subject,
        topic: quiz.topic || null,
        attemptId: outcome.attempt.id,
        revisionId: outcome.revision.id,
        previousScore: outcome.evaluation.previousScore,
        newScore: outcome.evaluation.newScore,
      },
      { models }
    );
    outcome.revision.analyticsAppliedAt = new Date();
    if (typeof outcome.revision.save === 'function') {
      await outcome.revision.save();
    }
  }

  return outcome;
}

/**
 * Approves and executes (or idempotently replays/resumes) a batch regrade job.
 */
async function approveAndRunRegrade(
  {
    quizId,
    idempotencyKey,
    answerKeyVersion = 'v2',
    rubricVersion = 'v1',
    gradingReason,
    updatedKeySpec = {},
    reviewerId,
    attemptIds = null,
  },
  deps = {}
) {
  if (!gradingReason || !String(gradingReason).trim()) {
    const err = new Error('A gradingReason is required to approve a regrade');
    err.statusCode = 400;
    throw err;
  }

  const models = deps.models || defaultModels;
  const analyticsService = deps.analyticsService || defaultAnalyticsService;
  const { Quiz, QuizAttempt, QuizRegradeJob } = models;

  const quiz = await Quiz.findByPk(quizId);
  if (!quiz) {
    const err = new Error('Quiz not found');
    err.statusCode = 404;
    throw err;
  }

  const stableKey = idempotencyKey || `${quizId}:${answerKeyVersion}:${rubricVersion}:${uuidv4()}`;
  let job = await QuizRegradeJob.findOne({ where: { idempotencyKey: stableKey } });

  if (job && job.status === 'completed') {
    return { job, idempotentReplay: true };
  }

  const where = { quiz: quizId };
  if (job && job.status === 'partial_failure' && Array.isArray(job.failedAttempts) && job.failedAttempts.length > 0) {
    where.id = job.failedAttempts.map((f) => f.attemptId);
  } else if (Array.isArray(attemptIds) && attemptIds.length > 0) {
    where.id = attemptIds;
  }

  const targetAttempts = await QuizAttempt.findAll({ where, order: [['createdAt', 'ASC']] });
  const questions = resolveQuestionsList(quiz);

  if (!job) {
    const preview = await previewRegrade(
      { quizId, answerKeyVersion, rubricVersion, gradingReason, updatedKeySpec, attemptIds },
      { models }
    );
    job = await QuizRegradeJob.create({
      quizId,
      idempotencyKey: stableKey,
      answerKeyVersion,
      rubricVersion,
      gradingReason: String(gradingReason).trim(),
      requestedBy: reviewerId,
      approvedBy: reviewerId,
      approvedAt: new Date(),
      status: 'running',
      totalAttempts: targetAttempts.length,
      processedCount: 0,
      updatedCount: 0,
      unchangedCount: 0,
      failedCount: 0,
      failedAttempts: [],
      previewSummary: {
        affectedCount: preview.affectedCount,
        unchangedCount: preview.unchangedCount,
        averageDelta: preview.averageDelta,
      },
      updatedKeySpec: cloneJson(updatedKeySpec),
    });
  } else {
    job.status = 'running';
    job.approvedBy = job.approvedBy || reviewerId;
    job.approvedAt = job.approvedAt || new Date();
    await job.save();
  }

  const nextFailed = [];
  let updatedCount = job.updatedCount || 0;
  let unchangedCount = job.unchangedCount || 0;
  let processedCount = job.processedCount || 0;

  for (const attempt of targetAttempts) {
    try {
      const outcome = await processSingleAttempt({
        attemptId: attempt.id,
        quiz,
        questions,
        job,
        reviewerId,
        models,
        analyticsService,
      });
      if (!outcome.skipped) {
        processedCount += 1;
        if (outcome.unchanged) unchangedCount += 1;
        else updatedCount += 1;
      }
    } catch (err) {
      nextFailed.push({
        attemptId: attempt.id,
        error: err.message || 'Unknown regrade failure',
        lastFailedAt: new Date().toISOString(),
      });
    }
  }

  job.processedCount = processedCount;
  job.updatedCount = updatedCount;
  job.unchangedCount = unchangedCount;
  job.failedAttempts = nextFailed;
  job.failedCount = nextFailed.length;
  job.status = nextFailed.length > 0 ? 'partial_failure' : 'completed';
  await job.save();

  return { job, idempotentReplay: false };
}

/**
 * Resumes a partial_failure regrade job by retrying only its failed attempts.
 */
async function resumeRegradeJob(jobId, reviewerId, deps = {}) {
  const models = deps.models || defaultModels;
  const { QuizRegradeJob } = models;
  const job = await QuizRegradeJob.findByPk(jobId);
  if (!job) {
    const err = new Error('Regrade job not found');
    err.statusCode = 404;
    throw err;
  }
  if (job.status === 'completed') {
    return { job, idempotentReplay: true };
  }
  return approveAndRunRegrade(
    {
      quizId: job.quizId,
      idempotencyKey: job.idempotencyKey,
      answerKeyVersion: job.answerKeyVersion,
      rubricVersion: job.rubricVersion,
      gradingReason: job.gradingReason,
      updatedKeySpec: job.updatedKeySpec,
      reviewerId,
    },
    deps
  );
}

/**
 * Reviewer/Admin audit view showing all revisions (including superseded ones).
 */
async function getAttemptAuditHistory(attemptId, deps = {}) {
  const models = deps.models || defaultModels;
  const { QuizAttempt, QuizGradeRevision } = models;

  const attempt = await QuizAttempt.findByPk(attemptId);
  if (!attempt) {
    const err = new Error('Quiz attempt not found');
    err.statusCode = 404;
    throw err;
  }

  const revisions = await QuizGradeRevision.findAll({
    where: { attemptId },
    order: [['revisionNumber', 'ASC']],
  });

  return {
    attemptId: attempt.id,
    quizId: attempt.quiz,
    userId: attempt.user,
    originalScore: attempt.originalScore ?? attempt.score,
    currentScore: attempt.score,
    currentRevisionNumber: attempt.currentRevisionNumber || 1,
    acceptedRevisionId: attempt.acceptedRevisionId || null,
    regradedAt: attempt.regradedAt || null,
    revisions,
  };
}

/**
 * Student-safe grade revision view: enforces ownership and strips any unreleased answer keys.
 */
async function getStudentGradeHistory(attemptId, userId, deps = {}) {
  const models = deps.models || defaultModels;
  const { QuizAttempt, QuizGradeRevision } = models;

  const attempt = await QuizAttempt.findByPk(attemptId);
  if (!attempt || String(attempt.user) !== String(userId)) {
    const err = new Error('Quiz attempt not found');
    err.statusCode = 404;
    throw err;
  }

  const revisions = await QuizGradeRevision.findAll({
    where: { attemptId },
    order: [['revisionNumber', 'ASC']],
  });

  return {
    attemptId: attempt.id,
    quizId: attempt.quiz,
    originalScore: attempt.originalScore ?? attempt.score,
    currentScore: attempt.score,
    currentRevisionNumber: attempt.currentRevisionNumber || 1,
    regradedAt: attempt.regradedAt || null,
    revisions: revisions.map((rev) => ({
      revisionNumber: rev.revisionNumber,
      status: rev.status,
      isInitial: rev.isInitial,
      previousScore: rev.previousScore,
      newScore: rev.newScore,
      scoreDelta: rev.scoreDelta,
      answerKeyVersion: rev.answerKeyVersion,
      rubricVersion: rev.rubricVersion,
      gradingReason: rev.gradingReason,
      evaluatedBreakdown: rev.evaluatedBreakdown,
      createdAt: rev.createdAt,
    })),
  };
}

module.exports = {
  evaluateAttemptWithKey,
  previewRegrade,
  approveAndRunRegrade,
  resumeRegradeJob,
  getAttemptAuditHistory,
  getStudentGradeHistory,
};
