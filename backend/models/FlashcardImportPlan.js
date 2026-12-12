const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');

const FlashcardImportPlan = sequelize.define(
  'FlashcardImportPlan',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    user: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    deckId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    subjectId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    format: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    planVersion: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: '1.0',
    },
    baseRevision: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    planHash: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    idempotencyKey: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM('previewed', 'committed', 'expired'),
      allowNull: false,
      defaultValue: 'previewed',
    },
    payload: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    commitResult: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
    committedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    expiresAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    timestamps: true,
    tableName: 'FlashcardImportPlans',
    indexes: [
      {
        name: 'flashcard_import_plan_user_status_idx',
        fields: ['user', 'status'],
      },
      {
        name: 'flashcard_import_plan_user_idempotency_idx',
        fields: ['user', 'idempotencyKey'],
      },
    ],
  }
);

module.exports = FlashcardImportPlan;
