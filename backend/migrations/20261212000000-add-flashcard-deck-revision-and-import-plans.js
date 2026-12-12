'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const deckColumns = await queryInterface.describeTable('FlashcardDecks');
    if (!deckColumns.revision) {
      await queryInterface.addColumn('FlashcardDecks', 'revision', {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 1,
      });
    }

    const tables = await queryInterface.showAllTables();
    const normalizedTables = tables.map((t) => (typeof t === 'string' ? t : t.tableName));
    if (!normalizedTables.includes('FlashcardImportPlans')) {
      await queryInterface.createTable('FlashcardImportPlans', {
        id: {
          type: Sequelize.UUID,
          defaultValue: Sequelize.UUIDV4,
          primaryKey: true,
        },
        user: {
          type: Sequelize.UUID,
          allowNull: false,
        },
        deckId: {
          type: Sequelize.UUID,
          allowNull: true,
        },
        subjectId: {
          type: Sequelize.UUID,
          allowNull: true,
        },
        format: {
          type: Sequelize.STRING,
          allowNull: false,
        },
        planVersion: {
          type: Sequelize.STRING,
          allowNull: false,
          defaultValue: '1.0',
        },
        baseRevision: {
          type: Sequelize.STRING,
          allowNull: false,
        },
        planHash: {
          type: Sequelize.STRING,
          allowNull: false,
        },
        idempotencyKey: {
          type: Sequelize.STRING,
          allowNull: true,
        },
        status: {
          type: Sequelize.ENUM('previewed', 'committed', 'expired'),
          allowNull: false,
          defaultValue: 'previewed',
        },
        payload: {
          type: Sequelize.JSONB,
          allowNull: false,
          defaultValue: {},
        },
        commitResult: {
          type: Sequelize.JSONB,
          allowNull: true,
        },
        committedAt: {
          type: Sequelize.DATE,
          allowNull: true,
        },
        expiresAt: {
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

      await queryInterface.addIndex('FlashcardImportPlans', ['user', 'status'], {
        name: 'flashcard_import_plan_user_status_idx',
      });
      await queryInterface.addIndex('FlashcardImportPlans', ['user', 'idempotencyKey'], {
        name: 'flashcard_import_plan_user_idempotency_idx',
      });
    }
  },

  async down(queryInterface) {
    const tables = await queryInterface.showAllTables();
    const normalizedTables = tables.map((t) => (typeof t === 'string' ? t : t.tableName));
    if (normalizedTables.includes('FlashcardImportPlans')) {
      await queryInterface.dropTable('FlashcardImportPlans');
    }

    const deckColumns = await queryInterface.describeTable('FlashcardDecks');
    if (deckColumns.revision) {
      await queryInterface.removeColumn('FlashcardDecks', 'revision');
    }
  },
};
