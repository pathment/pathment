module.exports = (sequelize, DataTypes) => {
  const Cohort = sequelize.define('Cohort', {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true
    },
    organizationId: { type: DataTypes.UUID, allowNull: false, field: 'organization_id' },
    programId: {
      type: DataTypes.UUID,
      allowNull: false,
      field: 'program_id'
    },
    name: {
      type: DataTypes.STRING(255),
      allowNull: false
    },
    description: {
      type: DataTypes.TEXT
    },
    // Intake lifecycle. Only an 'open' cohort accepts applications/invites -
    // an off year is simply a program with no open cohort. Nothing breaks.
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'planning',
      validate: {
        isIn: [['planning', 'open', 'closed', 'running', 'completed']]
      }
    },
    capacity: {
      type: DataTypes.INTEGER
    },
    startDate: {
      type: DataTypes.DATEONLY,
      field: 'start_date'
    },
    endDate: {
      type: DataTypes.DATEONLY,
      field: 'end_date'
    },
    // Optional applicant levels (e.g. Beginner/L1/L2) the apply form offers.
    // [] = no level question. Shape: [{ key, label }].
    levels: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
      field: 'levels'
    },
    // Admin-editable entry criteria per level, used to recommend a placement
    // from evidence in the applicant's own answers. Null = use the defaults.
    levelRules: {
      type: DataTypes.JSONB,
      allowNull: true,
      field: 'level_rules'
    },
    // The zone "apply closes <date>" is interpreted in, so the stored close
    // instant is end-of-day in the org's region (correct across timezones).
    timezone: {
      type: DataTypes.STRING(64),
      field: 'timezone'
    },
    // ── Public self-serve intake link ──────────────────────────────────────
    // Shareable slug (`/apply/<slug>`). Only resolves while the cohort is open,
    // public_enabled, and within the optional window/cap below.
    publicSlug: {
      type: DataTypes.STRING(64),
      field: 'public_slug',
      unique: true
    },
    publicEnabled: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      field: 'public_enabled'
    },
    applyOpensAt: {
      type: DataTypes.DATE,
      field: 'apply_opens_at'
    },
    applyClosesAt: {
      type: DataTypes.DATE,
      field: 'apply_closes_at'
    },
    // Hard cap on how many applications the link will accept (null = unlimited).
    maxApplications: {
      type: DataTypes.INTEGER,
      field: 'max_applications'
    },
    // Extra application form fields the admin configures: [{ key, label, type,
    // required, options? }]. The default name/email/phone are always collected.
    intakeFormSchema: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
      field: 'intake_form_schema'
    },
    // Optional assessment an applicant must/may complete before review.
    /*
     * The selection round this intake feeds. Applicants whose level has been
     * confirmed join that clan at their level, which decides their work.
     * Replaces the round-side `settings.autoAddFromCohortIds` list.
     */
    poolClanId: { type: DataTypes.UUID, allowNull: true, field: 'pool_clan_id' },
    assessmentId: {
      type: DataTypes.UUID,
      field: 'assessment_id'
    },
    assessmentRequired: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      field: 'assessment_required'
    },
    // Percent (0-100). An applicant passes when total/max*100 >= this. null = no gate.
    passThreshold: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: true,
      field: 'pass_threshold'
    },
    // Before this the assessment can't be started and its questions aren't sent;
    // the applicant sees a countdown. Null = open as soon as they have the link.
    assessmentOpensAt: {
      type: DataTypes.DATE,
      field: 'assessment_opens_at'
    },
    // Last time to START a timed assessment (whoever began keeps their full
    // time), or to submit an untimed one. Null = use applyClosesAt.
    assessmentDeadline: {
      type: DataTypes.DATE,
      field: 'assessment_deadline'
    },
    // When applicants meet the assessment: 'after_form' (straight after applying,
    // as it always was) or 'on_invite' (only once an admin sends it to them).
    assessmentMode: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'after_form',
      field: 'assessment_mode',
      validate: { isIn: [['after_form', 'on_invite']] }
    },
    createdBy: {
      type: DataTypes.UUID,
      field: 'created_by'
    }
  }, {
    tableName: 'cohorts',
    underscored: true,
    indexes: [
      { fields: ['program_id'] },
      { fields: ['status'] }
    ]
  });

  Cohort.associate = (models) => {
    Cohort.belongsTo(models.Program, { foreignKey: 'program_id', as: 'program' });
    Cohort.belongsTo(models.User, { foreignKey: 'created_by', as: 'creator' });
    Cohort.belongsTo(models.Assessment, { foreignKey: 'assessment_id', as: 'assessment' });
    Cohort.hasMany(models.Application, { foreignKey: 'cohort_id', as: 'applications' });
    Cohort.hasMany(models.CohortAssessment, { foreignKey: 'cohort_id', as: 'assessmentPool' });
  };

  return Cohort;
};
