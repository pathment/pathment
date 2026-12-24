const { avatarFull, avatarThumb } = require('../../utils/imageUrl');

module.exports = (sequelize, DataTypes) => {
  const User = sequelize.define('User', {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true
    },
    email: {
      type: DataTypes.STRING(255),
      allowNull: false,
      unique: true,
      validate: {
        isEmail: true
      }
    },
    passwordHash: {
      type: DataTypes.STRING(255),
      allowNull: false,
      field: 'password_hash'
    },
    role: {
      type: DataTypes.STRING(20),
      allowNull: false,
      validate: {
        isIn: [['admin', 'mentor', 'mentee']]
      }
    },
    /**
     * Platform-level capabilities a user holds. `role` remains the user's
     * primary/default view (kept for backward compatibility); `capabilities`
     * is the full set of role views they may switch into. A user can be e.g.
     * an admin who is also a mentee, or a mentee later elevated to mentor.
     * Always kept as a superset that includes `role` (see hooks below).
     */
    capabilities: {
      type: DataTypes.ARRAY(DataTypes.STRING(20)),
      allowNull: false,
      defaultValue: [],
      field: 'capabilities'
    },
    status: {
      type: DataTypes.STRING(20),
      defaultValue: 'pending',
      validate: {
        isIn: [['active', 'inactive', 'pending', 'suspended']]
      }
    },
    firstName: {
      type: DataTypes.STRING(100),
      allowNull: false,
      field: 'first_name'
    },
    lastName: {
      type: DataTypes.STRING(100),
      allowNull: false,
      field: 'last_name'
    },
    profilePictureUrl: {
      type: DataTypes.TEXT,
      field: 'profile_picture_url',
      // Serve a format- and quality-optimised URL rather than the raw upload,
      // which is whatever came off the camera (routinely several megabytes).
      // This is a delivery-time URL rewrite, so it applies to rows that already
      // exist and costs nothing to store.
      //
      // Anything that needs the ORIGINAL string — deleting the old Cloudinary
      // asset, for instance — must read getDataValue('profilePictureUrl'),
      // because the transform segment would break public-id extraction.
      get() {
        return avatarFull(this.getDataValue('profilePictureUrl'));
      }
    },
    // Square, face-cropped, 128px. For lists, tables and comment threads, where
    // the full image is thrown away by the browser anyway.
    avatarThumbUrl: {
      type: DataTypes.VIRTUAL,
      get() {
        return avatarThumb(this.getDataValue('profilePictureUrl'));
      }
    },
    bio: {
      type: DataTypes.TEXT
    },
    phone: {
      type: DataTypes.STRING(20)
    },
    // Self-reported on the intake form; optional everywhere else.
    gender: {
      type: DataTypes.STRING(20)
    },
    city: {
      type: DataTypes.STRING(120)
    },
    country: {
      type: DataTypes.STRING(120)
    },
    /** ISO-3166 alpha-2. The stable key — names are for people to read. */
    countryCode: {
      type: DataTypes.STRING(2)
    },
    /** State / province / region, where the country has them. */
    region: {
      type: DataTypes.STRING(120)
    },
    languages: {
      type: DataTypes.ARRAY(DataTypes.TEXT),
      allowNull: false,
      defaultValue: []
    },
    emailVerified: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
      field: 'email_verified'
    },
    emailVerifiedAt: {
      type: DataTypes.DATE,
      field: 'email_verified_at'
    },
    lastLoginAt: {
      type: DataTypes.DATE,
      field: 'last_login_at'
    },
    loginCount: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
      field: 'login_count'
    },
    profileCompleted: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
      field: 'profile_completed'
    },
    onboardingStep: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
      field: 'onboarding_step',
      comment: '0=registered, 1=profile_completed, 2=skills_added, 3=onboarding_finished'
    },
    twoFactorEnabled: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
      field: 'two_factor_enabled'
    },
    // How the second step is proved. NULL = the authenticator app. 'email' = a
    // code emailed at each sign-in, set when an admin reset this account's 2FA
    // and cleared when its owner sets up an app again. Migration 171.
    twoFactorMethod: {
      type: DataTypes.STRING(10),
      allowNull: true,
      field: 'two_factor_method',
      validate: { isIn: [['email']] }
    },
    // When the user last opened the "What's New" changelog — drives the unread badge.
    lastSeenChangelogAt: {
      type: DataTypes.DATE,
      field: 'last_seen_changelog_at'
    },
    deletedAt: {
      type: DataTypes.DATE,
      field: 'deleted_at'
    }
  }, {
    tableName: 'users',
    underscored: true,
    paranoid: true,
    indexes: [
      { fields: ['email'] },
      { fields: ['role'] },
      { fields: ['status'] },
      { fields: ['created_at'] }
    ],
    hooks: {
      // Guarantee capabilities always includes the primary role, so any
      // existing code path that creates/updates a user without explicitly
      // setting capabilities still produces a valid, capability-aware user.
      beforeSave: (user) => {
        const role = user.role;
        const caps = Array.isArray(user.capabilities) ? user.capabilities : [];
        if (role && !caps.includes(role)) {
          user.capabilities = [...caps, role];
        }
      }
    }
  });

  User.associate = (models) => {
    // Profile associations
    User.hasOne(models.MentorProfile, { foreignKey: 'user_id', as: 'mentorProfile' });
    User.hasOne(models.MenteeProfile, { foreignKey: 'user_id', as: 'menteeProfile' });
    User.hasOne(models.AdminProfile, { foreignKey: 'user_id', as: 'adminProfile' });
    
    // Programs created
    User.hasMany(models.Program, { foreignKey: 'created_by', as: 'createdPrograms' });
    
    // Enrollments
    User.hasMany(models.Enrollment, { foreignKey: 'mentee_id', as: 'enrollments' });
    
    // Skills
    User.belongsToMany(models.Skill, {
      through: models.UserSkill,
      foreignKey: 'user_id',
      otherKey: 'skill_id',
      as: 'skills'
    });
    
    // Auth tokens
    User.hasMany(models.RefreshToken, { foreignKey: 'user_id', as: 'refreshTokens' });
    User.hasMany(models.PasswordResetToken, { foreignKey: 'user_id', as: 'passwordResetTokens' });
    User.hasMany(models.EmailVerificationToken, { foreignKey: 'user_id', as: 'emailVerificationTokens' });
    User.hasMany(models.RegistrationInvite, { foreignKey: 'invited_by', as: 'createdRegistrationInvites' });
    User.hasMany(models.RegistrationInvite, { foreignKey: 'used_by', as: 'usedRegistrationInvites' });
    
    // Sessions
    User.hasMany(models.UserSession, { foreignKey: 'user_id', as: 'sessions' });
    
    // Two Factor Auth
    User.hasOne(models.TwoFactorAuth, { foreignKey: 'user_id', as: 'twoFactorAuth' });
    
    // Notifications & Messages
    User.hasMany(models.Notification, { foreignKey: 'user_id', as: 'notifications' });
    User.hasMany(models.Message, { foreignKey: 'sender_id', as: 'sentMessages' });
    User.hasMany(models.Message, { foreignKey: 'recipient_id', as: 'receivedMessages' });
    User.hasMany(models.Conversation, { foreignKey: 'created_by', as: 'createdConversations' });
    User.hasMany(models.ConversationParticipant, { foreignKey: 'user_id', as: 'conversationParticipants' });
    
    // Badges & Gamification
    User.belongsToMany(models.Badge, {
      through: models.UserBadge,
      foreignKey: 'user_id',
      otherKey: 'badge_id',
      as: 'badges'
    });
    User.hasMany(models.PointsHistory, { foreignKey: 'user_id', as: 'pointsHistory' });
    
    // Settings
    User.hasOne(models.UserSettings, { foreignKey: 'user_id', as: 'settings' });
  };

  User.prototype.toJSON = function toJSON() {
    const values = Object.assign({}, this.get());
    delete values.passwordHash;
    delete values.password;
    return values;
  };

  return User;
};
