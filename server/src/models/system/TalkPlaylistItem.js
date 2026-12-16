module.exports = (sequelize, DataTypes) => {
  /** TalkPlaylistItem - one talk's place in a playlist. A talk can be in several. */
  const TalkPlaylistItem = sequelize.define('TalkPlaylistItem', {
    playlistId: { type: DataTypes.UUID, allowNull: false, primaryKey: true, field: 'playlist_id' },
    talkId: { type: DataTypes.UUID, allowNull: false, primaryKey: true, field: 'talk_id' },
    organizationId: { type: DataTypes.UUID, allowNull: false, field: 'organization_id' },
    position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }
  }, {
    tableName: 'talk_playlist_items',
    underscored: true,
    timestamps: false,
    indexes: [{ name: 'talk_playlist_items_talk_idx', fields: ['talk_id'] }]
  });

  TalkPlaylistItem.associate = (models) => {
    TalkPlaylistItem.belongsTo(models.TalkPlaylist, { foreignKey: 'playlistId', as: 'playlist', onDelete: 'CASCADE' });
    TalkPlaylistItem.belongsTo(models.Talk, { foreignKey: 'talkId', as: 'talk', onDelete: 'CASCADE' });
  };

  return TalkPlaylistItem;
};
