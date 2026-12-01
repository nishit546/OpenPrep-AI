'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('QuizAttempts', 'originalScore', {
      type: Sequelize.FLOAT,
      allowNull: true,
    });
    await queryInterface.addColumn('QuizAttempts', 'acceptedRevisionId', {
      type: Sequelize.UUID,
      allowNull: true,
    });
    await queryInterface.addColumn('QuizAttempts', 'currentRevisionNumber', {
      type: Sequelize.INTEGER,
      allowNull: false,
      defaultValue: 1,
    });
    await queryInterface.addColumn('QuizAttempts', 'regradedAt', {
      type: Sequelize.DATE,
      allowNull: true,
    });

    await queryInterface.createTable('QuizRegradeJobs', {
      id: {
        type: Sequelize.UUID,
        defaultValue: Sequelize.UUIDV4,
        primaryKey: true,
      },
      quizId: {
        type: Sequelize.UUID,
        allowNull: false,
      },
      idempotencyKey: {
        type: Sequelize.STRING,
        allowNull: false,
        unique: true,
      },
      answerKeyVersion: {
        type: Sequelize.STRING,
        allowNull: false,
        defaultValue: 'v1',
      },
      rubricVersion: {
        type: Sequelize.STRING,
        allowNull: false,
        defaultValue: 'v1',
      },
      gradingReason: {
        type: Sequelize.TEXT,
        allowNull: false,
      },
      requestedBy: {
        type: Sequelize.UUID,
        allowNull: false,
      },
      approvedBy: {
        type: Sequelize.UUID,
        allowNull: true,
      },
      approvedAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      status: {
        type: Sequelize.ENUM('preview', 'approved', 'running', 'completed', 'partial_failure', 'failed'),
        allowNull: false,
        defaultValue: 'preview',
      },
      totalAttempts: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      processedCount: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      updatedCount: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      unchangedCount: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      failedCount: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      failedAttempts: {
        type: Sequelize.JSONB,
        allowNull: false,
        defaultValue: [],
      },
      previewSummary: {
        type: Sequelize.JSONB,
        allowNull: false,
        defaultValue: {},
      },
      updatedKeySpec: {
        type: Sequelize.JSONB,
        allowNull: false,
        defaultValue: {},
      },
      createdAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      updatedAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
    });

    await queryInterface.createTable('QuizGradeRevisions', {
      id: {
        type: Sequelize.UUID,
        defaultValue: Sequelize.UUIDV4,
        primaryKey: true,
      },
      attemptId: {
        type: Sequelize.UUID,
        allowNull: false,
      },
      quizId: {
        type: Sequelize.UUID,
        allowNull: false,
      },
      userId: {
        type: Sequelize.UUID,
        allowNull: false,
      },
      regradeJobId: {
        type: Sequelize.UUID,
        allowNull: true,
      },
      revisionNumber: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      status: {
        type: Sequelize.ENUM('pending', 'accepted', 'superseded', 'rejected'),
        allowNull: false,
        defaultValue: 'accepted',
      },
      previousScore: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      newScore: {
        type: Sequelize.FLOAT,
        allowNull: false,
      },
      scoreDelta: {
        type: Sequelize.FLOAT,
        allowNull: false,
        defaultValue: 0,
      },
      answerKeyVersion: {
        type: Sequelize.STRING,
        allowNull: false,
        defaultValue: 'v1',
      },
      rubricVersion: {
        type: Sequelize.STRING,
        allowNull: false,
        defaultValue: 'v1',
      },
      gradingReason: {
        type: Sequelize.TEXT,
        allowNull: false,
      },
      reviewerId: {
        type: Sequelize.UUID,
        allowNull: true,
      },
      submittedAnswersSnapshot: {
        type: Sequelize.JSONB,
        allowNull: false,
        defaultValue: [],
      },
      evaluatedBreakdown: {
        type: Sequelize.JSONB,
        allowNull: false,
        defaultValue: [],
      },
      weakTopics: {
        type: Sequelize.JSONB,
        allowNull: false,
        defaultValue: [],
      },
      strongTopics: {
        type: Sequelize.JSONB,
        allowNull: false,
        defaultValue: [],
      },
      isInitial: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      analyticsAppliedAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      createdAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      updatedAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
    });

    await queryInterface.addIndex('QuizGradeRevisions', ['attemptId', 'revisionNumber'], {
      unique: true,
      name: 'quiz_grade_revision_attempt_rev_unique',
    });
    await queryInterface.addIndex('QuizGradeRevisions', ['attemptId', 'status'], {
      name: 'quiz_grade_revision_attempt_status_idx',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('QuizGradeRevisions');
    await queryInterface.dropTable('QuizRegradeJobs');
    await queryInterface.removeColumn('QuizAttempts', 'regradedAt');
    await queryInterface.removeColumn('QuizAttempts', 'currentRevisionNumber');
    await queryInterface.removeColumn('QuizAttempts', 'acceptedRevisionId');
    await queryInterface.removeColumn('QuizAttempts', 'originalScore');
  },
};
