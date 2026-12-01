'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('Users', 'examTimingPolicy', {
      type: Sequelize.JSONB,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('MockExamSessions', 'timingPolicy', {
      type: Sequelize.JSONB,
      allowNull: false,
      defaultValue: {},
    });
    await queryInterface.addColumn('MockExamSessions', 'pausedSeconds', {
      type: Sequelize.INTEGER,
      allowNull: false,
      defaultValue: 0,
    });
    await queryInterface.addColumn('MockExamSessions', 'pauseStartedAt', {
      type: Sequelize.DATE,
      allowNull: true,
    });
    await queryInterface.addColumn('MockExamSessions', 'timingEvents', {
      type: Sequelize.JSONB,
      allowNull: false,
      defaultValue: [],
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('MockExamSessions', 'timingEvents');
    await queryInterface.removeColumn('MockExamSessions', 'pauseStartedAt');
    await queryInterface.removeColumn('MockExamSessions', 'pausedSeconds');
    await queryInterface.removeColumn('MockExamSessions', 'timingPolicy');
    await queryInterface.removeColumn('Users', 'examTimingPolicy');
  },
};
