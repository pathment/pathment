/**
 * ClanMove — one "move these clans' mentees into that clan" run from the
 * handover pool (migration 170, clanMoveService).
 *
 * It runs in the background, one mentee per transaction, so this row is what
 * the screen polls (`progress`) and, once it ends, the record of what came
 * across and what it changed (`report`, including `report.backup`).
 *
 * `status` is a plain string, like the handover pool's, so a new outcome is a
 * code change rather than a migration on a live type.
 */
const STATUSES = ['running', 'done', 'failed'];

module.exports = (sequelize, DataTypes) => {
  const ClanMove = sequelize.define('ClanMove', {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    programId: { type: DataTypes.UUID, allowNull: true, field: 'program_id' },
    fromClanIds: { type: DataTypes.ARRAY(DataTypes.UUID), allowNull: false, defaultValue: [], field: 'from_clan_ids' },
    toClanId: { type: DataTypes.UUID, allowNull: true, field: 'to_clan_id' },
    /** A chosen few, or null for everybody in the source clans. */
    menteeIds: { type: DataTypes.ARRAY(DataTypes.UUID), allowNull: true, field: 'mentee_ids' },
    withMentors: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'with_mentors' },
    status: {
      type: DataTypes.STRING(20), allowNull: false, defaultValue: 'running',
      validate: { isIn: [STATUSES] },
    },
    progress: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    report: { type: DataTypes.JSONB, allowNull: true },
    error: { type: DataTypes.TEXT, allowNull: true },
    startedBy: { type: DataTypes.UUID, allowNull: true, field: 'started_by' },
    finishedAt: { type: DataTypes.DATE, allowNull: true, field: 'finished_at' },
  }, {
    tableName: 'clan_moves',
    underscored: true,
    indexes: [
      { fields: ['organization_id', 'created_at'] },
      { fields: ['organization_id', 'to_clan_id', 'status'] },
    ],
  });

  ClanMove.STATUSES = STATUSES;

  ClanMove.associate = (models) => {
    ClanMove.belongsTo(models.Clan, { foreignKey: 'to_clan_id', as: 'toClan' });
    ClanMove.belongsTo(models.Program, { foreignKey: 'program_id', as: 'program' });
    ClanMove.belongsTo(models.User, { foreignKey: 'started_by', as: 'starter' });
  };

  return ClanMove;
};
