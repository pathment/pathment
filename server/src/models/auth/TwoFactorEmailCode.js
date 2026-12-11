module.exports = (sequelize, DataTypes) => {
  /**
   * A 6-digit sign-in code sent by email to an account whose 2FA an admin reset
   * (users.two_factor_method = 'email'), until its owner sets up an app again.
   *
   * Only a SHA-256 of (user id + code) is stored. A code lives 10 minutes, is
   * spent once, and allows a handful of wrong guesses before it is dead.
   * Migration 171.
   */
  const TwoFactorEmailCode = sequelize.define('TwoFactorEmailCode', {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    userId: { type: DataTypes.UUID, allowNull: false, field: 'user_id' },
    codeHash: { type: DataTypes.STRING(128), allowNull: false, field: 'code_hash' },
    expiresAt: { type: DataTypes.DATE, allowNull: false, field: 'expires_at' },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    usedAt: { type: DataTypes.DATE, field: 'used_at' },
    requestedIp: { type: DataTypes.STRING(64), field: 'requested_ip' },
  }, {
    tableName: 'two_factor_email_codes',
    underscored: true,
    updatedAt: false,
    indexes: [{ fields: ['user_id', 'created_at'] }],
  });

  TwoFactorEmailCode.associate = (models) => {
    TwoFactorEmailCode.belongsTo(models.User, { foreignKey: 'user_id', as: 'user' });
  };

  return TwoFactorEmailCode;
};
