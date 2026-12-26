module.exports = (sequelize, DataTypes) => {
  /**
   * TalkWatch - how much of one talk a mentee has played for one task.
   * Reported by SafeStream's player while it plays in Pathment (talkWatchService).
   */
  const TalkWatch = sequelize.define('TalkWatch', {
    assignedTaskId: { type: DataTypes.UUID, allowNull: false, primaryKey: true, field: 'assigned_task_id' },
    talkId: { type: DataTypes.UUID, allowNull: false, primaryKey: true, field: 'talk_id' },
    organizationId: { type: DataTypes.UUID, allowNull: false, field: 'organization_id' },
    durationSec: { type: DataTypes.INTEGER, allowNull: false, field: 'duration_sec' },
    watchedSec: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0, field: 'watched_sec' },
    /** The seconds played, as [from, to] pairs. */
    spans: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    /** New seconds per day, in the mentee's own days: { "2026-12-25": 540 }. */
    days: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    completedAt: { type: DataTypes.DATE, allowNull: true, field: 'completed_at' },
    /** When finishing the task's talks sent it to the mentor. Set once, so that happens once. */
    handedInAt: { type: DataTypes.DATE, allowNull: true, field: 'handed_in_at' }
  }, {
    tableName: 'talk_watches',
    underscored: true,
    timestamps: true,
    indexes: [{ name: 'talk_watches_talk_idx', fields: ['talk_id'] }]
  });

  TalkWatch.associate = (models) => {
    TalkWatch.belongsTo(models.AssignedTask, { foreignKey: 'assignedTaskId', as: 'task', onDelete: 'CASCADE' });
    TalkWatch.belongsTo(models.Talk, { foreignKey: 'talkId', as: 'talk', onDelete: 'CASCADE' });
  };

  return TalkWatch;
};
