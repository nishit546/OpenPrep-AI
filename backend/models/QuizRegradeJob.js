const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');

const QuizRegradeJob = sequelize.define(
  'QuizRegradeJob',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    quizId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    idempotencyKey: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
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
    requestedBy: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    approvedBy: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    approvedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM('preview', 'approved', 'running', 'completed', 'partial_failure', 'failed'),
      allowNull: false,
      defaultValue: 'preview',
    },
    totalAttempts: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    processedCount: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    updatedCount: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    unchangedCount: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    failedCount: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    failedAttempts: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    previewSummary: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    updatedKeySpec: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
  },
  {
    timestamps: true,
    indexes: [
      {
        name: 'quiz_regrade_job_quiz_idx',
        fields: ['quizId'],
      },
      {
        name: 'quiz_regrade_job_status_idx',
        fields: ['status'],
      },
    ],
  }
);

module.exports = QuizRegradeJob;
