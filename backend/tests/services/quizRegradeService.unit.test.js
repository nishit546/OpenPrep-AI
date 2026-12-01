const quizRegradeService = require('../../services/quizRegradeService');
const analyticsAggregationService = require('../../services/analyticsAggregationService');
const { authorize } = require('../../middleware/auth');

function createInMemoryDeps() {
  const quiz = {
    id: 'quiz-1',
    subject: 'subj-1',
    topic: 'topic-1',
    questions: [
      { id: 'q1', options: ['A', 'B', 'C', 'D'], correctAnswer: 0 },
      { id: 'q2', options: ['A', 'B', 'C', 'D'], correctAnswer: 1 },
    ],
  };

  const attempts = new Map([
    [
      'att-1',
      {
        id: 'att-1',
        user: 'student-1',
        quiz: 'quiz-1',
        score: 50,
        originalScore: null,
        acceptedRevisionId: null,
        currentRevisionNumber: 1,
        regradedAt: null,
        answers: [
          { questionId: 'q1', selectedAnswer: 0, isCorrect: true },
          { questionId: 'q2', selectedAnswer: 2, isCorrect: false },
        ],
        weakTopics: [],
        strongTopics: [],
        async save() {
          attempts.set(this.id, this);
          return this;
        },
      },
    ],
    [
      'att-2',
      {
        id: 'att-2',
        user: 'student-2',
        quiz: 'quiz-1',
        score: 50,
        originalScore: null,
        acceptedRevisionId: null,
        currentRevisionNumber: 1,
        regradedAt: null,
        answers: [
          { questionId: 'q1', selectedAnswer: 0, isCorrect: true },
          { questionId: 'q2', selectedAnswer: 3, isCorrect: false },
        ],
        weakTopics: [],
        strongTopics: [],
        async save() {
          attempts.set(this.id, this);
          return this;
        },
      },
    ],
  ]);

  const revisions = [];
  const jobs = new Map();
  const learningEvents = [];
  const progressRows = new Map();

  let failAttemptId = null;

  const models = {
    sequelize: {
      async transaction(cb) {
        return cb({ LOCK: { UPDATE: 'UPDATE' } });
      },
      async query() {
        return [];
      },
    },
    Quiz: {
      async findByPk(id) {
        return id === quiz.id ? quiz : null;
      },
    },
    QuizAttempt: {
      async findByPk(id) {
        return attempts.get(id) || null;
      },
      async findOne({ where }) {
        if (failAttemptId && where.id === failAttemptId) {
          throw new Error('Simulated transient DB error');
        }
        const a = attempts.get(where.id);
        if (!a || a.quiz !== where.quiz) return null;
        return a;
      },
      async findAll({ where }) {
        return Array.from(attempts.values()).filter((a) => {
          if (where.quiz && a.quiz !== where.quiz) return false;
          if (Array.isArray(where.id) && !where.id.includes(a.id)) return false;
          return true;
        });
      },
    },
    QuizGradeRevision: {
      async findOne({ where }) {
        return (
          revisions.find(
            (r) =>
              (where.regradeJobId === undefined || r.regradeJobId === where.regradeJobId) &&
              (where.attemptId === undefined || r.attemptId === where.attemptId)
          ) || null
        );
      },
      async findAll({ where }) {
        return revisions
          .filter((r) => r.attemptId === where.attemptId)
          .sort((a, b) => a.revisionNumber - b.revisionNumber);
      },
      async update(values, { where }) {
        for (const r of revisions) {
          if (r.attemptId === where.attemptId && r.status === where.status) {
            Object.assign(r, values);
          }
        }
      },
      async create(data) {
        const dup = revisions.find(
          (r) => r.regradeJobId && r.regradeJobId === data.regradeJobId && r.attemptId === data.attemptId
        );
        if (dup) {
          const err = new Error('Unique constraint');
          err.name = 'SequelizeUniqueConstraintError';
          throw err;
        }
        const rec = {
          id: `rev-${revisions.length + 1}`,
          createdAt: new Date(),
          ...data,
          async save() {
            return this;
          },
        };
        revisions.push(rec);
        return rec;
      },
    },
    QuizRegradeJob: {
      async findByPk(id) {
        return jobs.get(id) || null;
      },
      async findOne({ where }) {
        for (const j of jobs.values()) {
          if (j.idempotencyKey === where.idempotencyKey) return j;
        }
        return null;
      },
      async create(data) {
        const rec = {
          id: `job-${jobs.size + 1}`,
          ...data,
          async save() {
            jobs.set(this.id, this);
            return this;
          },
        };
        jobs.set(rec.id, rec);
        return rec;
      },
    },
    LearningEvent: {
      async create(data) {
        const exists = learningEvents.find(
          (e) => e.eventType === data.eventType && e.sourceId === data.sourceId
        );
        if (exists) {
          const err = new Error('Duplicate event');
          err.name = 'SequelizeUniqueConstraintError';
          throw err;
        }
        const ev = { id: `ev-${learningEvents.length + 1}`, createdAt: new Date(), ...data };
        learningEvents.push(ev);
        return ev;
      },
    },
    Progress: {
      async findOne({ where }) {
        return progressRows.get(`${where.user}:${where.subject}:${where.topic || 'null'}`) || null;
      },
      async create(data) {
        const row = {
          ...data,
          async save() {
            progressRows.set(`${this.user}:${this.subject}:${this.topic || 'null'}`, this);
            return this;
          },
        };
        progressRows.set(`${data.user}:${data.subject}:${data.topic || 'null'}`, row);
        return row;
      },
    },
  };

  return {
    models,
    attempts,
    revisions,
    jobs,
    learningEvents,
    progressRows,
    setFailAttemptId(id) {
      failAttemptId = id;
    },
  };
}

describe('quizRegradeService', () => {
  it('previews impact without mutating attempts, original answers, or grades', async () => {
    const deps = createInMemoryDeps();
    const preview = await quizRegradeService.previewRegrade(
      {
        quizId: 'quiz-1',
        answerKeyVersion: 'v2',
        rubricVersion: 'v1',
        gradingReason: 'Q2 key fixed from B to C',
        updatedKeySpec: { mcqOverrides: { q2: 2 } },
      },
      { models: deps.models }
    );

    expect(preview.totalAttempts).toBe(2);
    expect(preview.affectedCount).toBe(1);
    expect(preview.unchangedCount).toBe(1);
    expect(preview.averageDelta).toBe(25);
    expect(deps.revisions).toHaveLength(0);
    expect(deps.attempts.get('att-1').score).toBe(50);
  });

  it('preserves original answers and initial grade, creates immutable revisions, and applies analytics once', async () => {
    const deps = createInMemoryDeps();
    const originalAnswersSnapshot = JSON.stringify(deps.attempts.get('att-1').answers);

    // Seed initial progress for student-1
    await analyticsAggregationService.recordQuizAttemptEvent(
      { userId: 'student-1', subject: 'subj-1', topic: 'topic-1', attemptId: 'att-1', score: 50 },
      { models: deps.models }
    );

    const run1 = await quizRegradeService.approveAndRunRegrade(
      {
        quizId: 'quiz-1',
        idempotencyKey: 'regrade-op-1',
        answerKeyVersion: 'v2',
        rubricVersion: 'v1',
        gradingReason: 'Q2 key fixed from B to C',
        updatedKeySpec: { mcqOverrides: { q2: 2 } },
        reviewerId: 'admin-1',
      },
      { models: deps.models, analyticsService: analyticsAggregationService }
    );

    expect(run1.idempotentReplay).toBe(false);
    expect(run1.job.status).toBe('completed');
    expect(run1.job.updatedCount).toBe(1);
    expect(run1.job.unchangedCount).toBe(1);

    const att1 = deps.attempts.get('att-1');
    expect(att1.originalScore).toBe(50);
    expect(att1.score).toBe(100);
    expect(JSON.stringify(att1.answers)).toBe(originalAnswersSnapshot);
    expect(att1.currentRevisionNumber).toBe(2);

    // Analytics updated once to 100
    const prog1 = deps.progressRows.get('student-1:subj-1:topic-1');
    expect(prog1.completionPercentage).toBe(100);
    expect(prog1.quizScores.find((q) => q.attempt === 'att-1').score).toBe(100);
    expect(deps.learningEvents.filter((e) => e.eventType === 'quiz_regrade')).toHaveLength(1);

    // Replay with same idempotencyKey: no duplicate revisions or analytics events
    const run2 = await quizRegradeService.approveAndRunRegrade(
      {
        quizId: 'quiz-1',
        idempotencyKey: 'regrade-op-1',
        answerKeyVersion: 'v2',
        rubricVersion: 'v1',
        gradingReason: 'Q2 key fixed from B to C',
        updatedKeySpec: { mcqOverrides: { q2: 2 } },
        reviewerId: 'admin-1',
      },
      { models: deps.models, analyticsService: analyticsAggregationService }
    );
    expect(run2.idempotentReplay).toBe(true);
    expect(deps.learningEvents.filter((e) => e.eventType === 'quiz_regrade')).toHaveLength(1);
  });

  it('tracks partial batch failures per attempt and resumes only failed attempts', async () => {
    const deps = createInMemoryDeps();
    deps.setFailAttemptId('att-2');

    const partial = await quizRegradeService.approveAndRunRegrade(
      {
        quizId: 'quiz-1',
        idempotencyKey: 'regrade-op-partial',
        answerKeyVersion: 'v2',
        rubricVersion: 'v1',
        gradingReason: 'Award full credit on Q2',
        updatedKeySpec: { awardFullCreditQuestions: ['q2'] },
        reviewerId: 'admin-1',
      },
      { models: deps.models, analyticsService: analyticsAggregationService }
    );

    expect(partial.job.status).toBe('partial_failure');
    expect(partial.job.failedCount).toBe(1);
    expect(partial.job.failedAttempts[0].attemptId).toBe('att-2');
    expect(deps.attempts.get('att-1').score).toBe(100);
    expect(deps.attempts.get('att-2').score).toBe(50);

    // Clear failure and resume
    deps.setFailAttemptId(null);
    const resumed = await quizRegradeService.resumeRegradeJob(partial.job.id, 'admin-1', {
      models: deps.models,
      analyticsService: analyticsAggregationService,
    });

    expect(resumed.job.status).toBe('completed');
    expect(resumed.job.failedCount).toBe(0);
    expect(deps.attempts.get('att-2').score).toBe(100);
  });

  it('exposes grade-change reason to attempt owner without unreleased answer keys and blocks non-owners/students', async () => {
    const deps = createInMemoryDeps();
    await quizRegradeService.approveAndRunRegrade(
      {
        quizId: 'quiz-1',
        idempotencyKey: 'regrade-op-student',
        answerKeyVersion: 'v2',
        rubricVersion: 'v1',
        gradingReason: 'Q2 key fixed from B to C',
        updatedKeySpec: { mcqOverrides: { q2: 2 } },
        reviewerId: 'admin-1',
      },
      { models: deps.models, analyticsService: analyticsAggregationService }
    );

    const studentView = await quizRegradeService.getStudentGradeHistory('att-1', 'student-1', {
      models: deps.models,
    });
    expect(studentView.originalScore).toBe(50);
    expect(studentView.currentScore).toBe(100);
    expect(studentView.revisions).toHaveLength(2);
    expect(studentView.revisions[1].gradingReason).toBe('Q2 key fixed from B to C');
    expect(JSON.stringify(studentView)).not.toContain('mcqOverrides');
    expect(JSON.stringify(studentView)).not.toContain('correctAnswer');

    await expect(
      quizRegradeService.getStudentGradeHistory('att-1', 'student-2', { models: deps.models })
    ).rejects.toThrow('Quiz attempt not found');

    // Role authorization guard blocks students from reviewer endpoints
    const req = { user: { role: 'student' } };
    const res = {
      statusCode: 200,
      body: null,
      status(c) {
        this.statusCode = c;
        return this;
      },
      json(b) {
        this.body = b;
        return this;
      },
    };
    const next = vi.fn();
    authorize('admin', 'contributor')(req, res, next);
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });
});
