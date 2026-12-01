const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');

const QuizGradeRevision = sequelize.define(
  'QuizGradeRevision',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    attemptId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    quizId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    regradeJobId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    revisionNumber: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    status: {
      type: DataTypes.ENUM('pending', 'accepted', 'superseded', 'rejected'),
      allowNull: false,
      defaultValue: 'accepted',
    },
    previousScore: {
      type: DataTypes.FLOAT,
      allowNull: true,
    },
    newScore: {
      type: DataTypes.FLOAT,
      allowNull: false,
    },
    scoreDelta: {
      type: DataTypes.FLOAT,
      allowNull: false,
      defaultValue: 0,
    },
    answerKeyVersion: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'v1',
    },
    rubricVersion: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'v1',
    },
    gradingReason: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    reviewerId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    submittedAnswersSnapshot: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    evaluatedBreakdown: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    weakTopics: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    strongTopics: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    isInitial: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    analyticsAppliedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    timestamps: true,
    indexes: [
      {
        name: 'quiz_grade_revision_attempt_rev_unique',
        unique: true,
        fields: ['attemptId', 'revisionNumber'],
      },
      {
        name: 'quiz_grade_revision_job_attempt_unique',
        unique: true,
        fields: ['regradeJobId', 'attemptId'],
        where: { regradeJobId: { [require('sequelize').Op.ne]: null } },
      },
      {
        name: 'quiz_grade_revision_attempt_status_idx',
        fields: ['attemptId', 'status'],
      },
    ],
  }
);

module.exports = QuizGradeRevision;
