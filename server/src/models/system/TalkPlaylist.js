module.exports = (sequelize, DataTypes) => {
  /**
   * TalkPlaylist - a series of library talks in a set order ("Seerah Series").
   * Made by hand, or from a SafeStream series or a YouTube playlist (sourceUrl / sourceKey).
   */
  const TalkPlaylist = sequelize.define('TalkPlaylist', {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    organizationId: { type: DataTypes.UUID, allowNull: false, field: 'organization_id' },
    title: { type: DataTypes.STRING(255), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    /** The topic: one of the library's own categories. */
    categoryId: { type: DataTypes.UUID, allowNull: true, field: 'category_id' },
    sourceUrl: { type: DataTypes.TEXT, allowNull: true, field: 'source_url' },
    sourceKey: { type: DataTypes.STRING(100), allowNull: true, field: 'source_key' },
    createdBy: { type: DataTypes.UUID, allowNull: true, field: 'created_by' }
  }, {
    tableName: 'talk_playlists',
    underscored: true,
    timestamps: true,
    indexes: [
      { name: 'talk_playlists_org_created_idx', fields: ['organization_id', 'created_at'] },
      {
        name: 'talk_playlists_org_source_uniq', unique: true, fields: ['organization_id', 'source_key'],
        where: { source_key: { [sequelize.Sequelize.Op.ne]: null } }
      }
    ]
  });

  TalkPlaylist.associate = (models) => {
    TalkPlaylist.belongsTo(models.Organization, { foreignKey: 'organizationId', as: 'organization' });
    TalkPlaylist.belongsTo(models.TalkCategory, { foreignKey: 'categoryId', as: 'category' });
    TalkPlaylist.belongsTo(models.User, { foreignKey: 'createdBy', as: 'creator' });
    TalkPlaylist.hasMany(models.TalkPlaylistItem, { foreignKey: 'playlistId', as: 'items', onDelete: 'CASCADE' });
  };

  return TalkPlaylist;
};
