module.exports = (sequelize, DataTypes) => {
  /**
   * Absence credits and fines (migration 173). See docs/features/absence-credits.md.
   *
   * This is a record of money, so three things hold throughout:
   *  - amounts are integer minor units with their currency beside them;
   *  - nothing is deleted or overwritten in place: a charge is reversed, a
   *    payment is undone, and AbsenceEvent says who did it and why;
   *  - clan, session and person may be deleted later, so each row keeps the
   *    name it was written with and the foreign keys fall back to NULL.
   *
   * Only absenceCreditLedgerService writes the charges and settlements.
   */
  const id = { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true };
  const user = (field) => ({ type: DataTypes.UUID, allowNull: true, field, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' });
  const clan = () => ({ type: DataTypes.UUID, allowNull: true, field: 'clan_id', references: { model: 'clans', key: 'id' }, onDelete: 'SET NULL' });
  const currency = () => ({ type: DataTypes.STRING(3), allowNull: false });
  const base = (tableName, indexes = []) => ({ tableName, underscored: true, timestamps: true, indexes });

  /** One clan's rules. Its row is also the lock every money change in the clan takes. */
  const AbsenceCreditSetting = sequelize.define('AbsenceCreditSetting', {
    id,
    clanId: clan(),
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    fineMinor: { type: DataTypes.INTEGER, allowNull: false, field: 'fine_minor' },
    currency: currency(),
    freeCredits: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 2, field: 'free_credits' },
    /** First day anything counts from. Only moves back, when a mentor adds earlier absences. */
    startedOn: { type: DataTypes.DATEONLY, allowNull: false, field: 'started_on' },
    /** When it was last turned on, and that day in the clan's own timezone: a review before either is never charged. */
    activeSince: { type: DataTypes.DATE, allowNull: false, field: 'active_since' },
    activeFromDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'active_from_date' },
    /** Where mentees send the money: [{ id, label, accountName, accountNumber }]. Only shown to somebody who owes. */
    paymentAccounts: { type: DataTypes.JSONB, allowNull: false, defaultValue: [], field: 'payment_accounts' },
    paymentNote: { type: DataTypes.STRING(300), allowNull: true, field: 'payment_note' },
    updatedBy: user('updated_by'),
  }, base('absence_credit_settings', [
    { unique: true, fields: ['clan_id'], name: 'absence_credit_settings_org_clan_uniq' },
  ]));

  /** One missed review, or the refund of one that had been paid and turned out not to be missed. */
  const AbsenceCharge = sequelize.define('AbsenceCharge', {
    id,
    clanId: clan(),
    clanName: { type: DataTypes.STRING(150), allowNull: false, field: 'clan_name' },
    menteeId: user('mentee_id'),
    menteeName: { type: DataTypes.STRING(200), allowNull: false, field: 'mentee_name' },
    sessionId: { type: DataTypes.UUID, allowNull: true, field: 'session_id', references: { model: 'cohort_review_sessions', key: 'id' }, onDelete: 'SET NULL' },
    sessionDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'session_date' },
    quarter: { type: DataTypes.STRING(7), allowNull: false },
    kind: { type: DataTypes.STRING(10), allowNull: false, validate: { isIn: [['absence', 'refund']] } },
    /** covered: a free credit took it. settled: paid (or, for a refund, given back). */
    status: { type: DataTypes.STRING(10), allowNull: false, validate: { isIn: [['covered', 'open', 'settled', 'waived', 'reversed']] } },
    /** False once the absence it stands for no longer counts, even if the row stays "settled". */
    active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    /** What is owed: 0 when covered, negative for a refund. */
    amountMinor: { type: DataTypes.INTEGER, allowNull: false, field: 'amount_minor' },
    /** The clan's fine when this was written, so a later price change never touches it. */
    priceMinor: { type: DataTypes.INTEGER, allowNull: false, field: 'price_minor' },
    currency: currency(),
    refundOfId: { type: DataTypes.UUID, allowNull: true, field: 'refund_of_id' },
    settlementId: { type: DataTypes.UUID, allowNull: true, field: 'settlement_id' },
    reason: { type: DataTypes.STRING(300), allowNull: true },
    closedAt: { type: DataTypes.DATE, allowNull: true, field: 'closed_at' },
  }, base('absence_charges', [
    // The last line of defence against charging one missed review twice.
    { unique: true, fields: ['session_id', 'mentee_id'], where: { kind: 'absence', active: true }, name: 'absence_charges_one_per_review' },
    { fields: ['organization_id', 'clan_id', 'mentee_id', 'status'], name: 'absence_charges_org_clan_person' },
    { fields: ['organization_id', 'mentee_id'], name: 'absence_charges_org_mentee' },
    { fields: ['refund_of_id'], name: 'absence_charges_refund_of' },
  ]));

  /** Money that changed hands outside Pathment, recorded once. Negative: given back. */
  const AbsenceSettlement = sequelize.define('AbsenceSettlement', {
    id,
    clanId: clan(),
    clanName: { type: DataTypes.STRING(150), allowNull: false, field: 'clan_name' },
    menteeId: user('mentee_id'),
    menteeName: { type: DataTypes.STRING(200), allowNull: false, field: 'mentee_name' },
    amountMinor: { type: DataTypes.INTEGER, allowNull: false, field: 'amount_minor' },
    currency: currency(),
    method: { type: DataTypes.STRING(20), allowNull: false },
    /** What it settled, as it stood then: [{ chargeId, sessionDate, kind, amountMinor }]. Survives an undo. */
    items: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    /** One per press of the button, so a double click or a retry records one payment. */
    requestKey: { type: DataTypes.STRING(64), allowNull: false, field: 'request_key' },
    recordedBy: user('recorded_by'),
    undoneAt: { type: DataTypes.DATE, allowNull: true, field: 'undone_at' },
    undoneBy: user('undone_by'),
  }, base('absence_settlements', [
    { unique: true, fields: ['request_key'], name: 'absence_settlements_org_request_uniq' },
    { fields: ['organization_id', 'clan_id', 'mentee_id'], name: 'absence_settlements_org_clan_person' },
  ]));

  /**
   * A transfer a mentee says they made, with its transaction ID and screenshot
   * (migration 174). It settles nothing until somebody confirms it; then
   * `settlementId` is the payment it became.
   */
  const AbsencePayment = sequelize.define('AbsencePayment', {
    id,
    clanId: clan(),
    clanName: { type: DataTypes.STRING(150), allowNull: false, field: 'clan_name' },
    menteeId: user('mentee_id'),
    menteeName: { type: DataTypes.STRING(200), allowNull: false, field: 'mentee_name' },
    amountMinor: { type: DataTypes.INTEGER, allowNull: false, field: 'amount_minor' },
    currency: currency(),
    /** The fines it pays, as they stood when it was sent: same shape as AbsenceSettlement.items. */
    items: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    /** 'JazzCash ending 4567'. Kept as text, so later changes to the details do not rewrite it. */
    paidTo: { type: DataTypes.STRING(80), allowNull: true, field: 'paid_to' },
    reference: { type: DataTypes.STRING(60), allowNull: false },
    /** The reference in capitals without spaces or dashes, so it is recognised however it is typed. */
    referenceKey: { type: DataTypes.STRING(60), allowNull: false, field: 'reference_key' },
    proofPublicId: { type: DataTypes.STRING(255), allowNull: true, field: 'proof_public_id' },
    proofFormat: { type: DataTypes.STRING(10), allowNull: true, field: 'proof_format' },
    proofHash: { type: DataTypes.STRING(64), allowNull: false, field: 'proof_hash' },
    /** undone: it was confirmed, and an admin took that back. */
    status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'waiting', validate: { isIn: [['waiting', 'confirmed', 'rejected', 'withdrawn', 'undone']] } },
    reason: { type: DataTypes.STRING(300), allowNull: true },
    settlementId: { type: DataTypes.UUID, allowNull: true, field: 'settlement_id' },
    requestKey: { type: DataTypes.STRING(64), allowNull: false, field: 'request_key' },
    decidedBy: user('decided_by'),
    decidedAt: { type: DataTypes.DATE, allowNull: true, field: 'decided_at' },
  }, base('absence_payments', [
    { unique: true, fields: ['reference_key'], where: { status: ['waiting', 'confirmed'] }, name: 'absence_payments_one_per_reference' },
    { unique: true, fields: ['clan_id', 'mentee_id'], where: { status: 'waiting' }, name: 'absence_payments_one_waiting' },
    { unique: true, fields: ['request_key'], name: 'absence_payments_org_request_uniq' },
    { fields: ['organization_id', 'clan_id', 'status'], name: 'absence_payments_org_clan_status' },
  ]));

  /** The activity log. Append only. `actorId` null means Pathment did it. */
  const AbsenceEvent = sequelize.define('AbsenceEvent', {
    id,
    clanId: clan(),
    clanName: { type: DataTypes.STRING(150), allowNull: true, field: 'clan_name' },
    menteeId: user('mentee_id'),
    menteeName: { type: DataTypes.STRING(200), allowNull: true, field: 'mentee_name' },
    actorId: user('actor_id'),
    actorName: { type: DataTypes.STRING(200), allowNull: true, field: 'actor_name' },
    type: { type: DataTypes.STRING(40), allowNull: false },
    text: { type: DataTypes.STRING(500), allowNull: false },
    chargeId: { type: DataTypes.UUID, allowNull: true, field: 'charge_id' },
    settlementId: { type: DataTypes.UUID, allowNull: true, field: 'settlement_id' },
    amountMinor: { type: DataTypes.INTEGER, allowNull: true, field: 'amount_minor' },
    currency: { type: DataTypes.STRING(3), allowNull: true },
  }, base('absence_events', [
    { fields: ['organization_id', 'created_at'], name: 'absence_events_org_created' },
    { fields: ['organization_id', 'clan_id', 'mentee_id'], name: 'absence_events_org_clan_person' },
  ]));

  /** A mentee asking, ahead of time, to be excused from one review. */
  const AbsenceLeaveRequest = sequelize.define('AbsenceLeaveRequest', {
    id,
    clanId: { type: DataTypes.UUID, allowNull: false, field: 'clan_id', references: { model: 'clans', key: 'id' }, onDelete: 'CASCADE' },
    menteeId: { type: DataTypes.UUID, allowNull: false, field: 'mentee_id', references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
    sessionDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'session_date' },
    reason: { type: DataTypes.STRING(500), allowNull: false },
    status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'pending', validate: { isIn: [['pending', 'approved', 'declined', 'cancelled']] } },
    decidedBy: user('decided_by'),
    decidedAt: { type: DataTypes.DATE, allowNull: true, field: 'decided_at' },
  }, base('absence_leave_requests', [
    { unique: true, fields: ['clan_id', 'mentee_id', 'session_date'], where: { status: ['pending', 'approved', 'declined'] }, name: 'absence_leave_one_per_review' },
    { fields: ['organization_id', 'clan_id', 'status'], name: 'absence_leave_org_clan_status' },
  ]));

  /** The highest fine a mentor may set, per currency. No row: the default in config/absenceCredits. */
  const AbsenceCreditLimit = sequelize.define('AbsenceCreditLimit', {
    id,
    currency: currency(),
    maxFineMinor: { type: DataTypes.INTEGER, allowNull: false, field: 'max_fine_minor' },
    updatedBy: user('updated_by'),
  }, base('absence_credit_limits', [
    { unique: true, fields: ['currency'], name: 'absence_credit_limits_org_currency_uniq' },
  ]));

  /** Who started using this in the workspace, or that an operator ended it. One row per workspace; access itself is the plan entitlement. */
  const AbsenceCreditRequest = sequelize.define('AbsenceCreditRequest', {
    id,
    status: { type: DataTypes.STRING(10), allowNull: false, validate: { isIn: [['requested', 'confirmed', 'declined', 'active', 'ended']] } },
    requestedBy: user('requested_by'),
    requestedAt: { type: DataTypes.DATE, allowNull: false, field: 'requested_at' },
    confirmedBy: user('confirmed_by'),
    confirmedAt: { type: DataTypes.DATE, allowNull: true, field: 'confirmed_at' },
  }, base('absence_credit_requests', [
    { unique: true, fields: ['organization_id'], name: 'absence_credit_requests_org_uniq' },
  ]));

  for (const model of [AbsenceCreditSetting, AbsenceCharge, AbsencePayment, AbsenceLeaveRequest]) {
    model.associate = (models) => {
      model.belongsTo(models.Clan, { foreignKey: 'clanId', as: 'clan' });
      if (model.rawAttributes.menteeId) model.belongsTo(models.User, { foreignKey: 'menteeId', as: 'mentee' });
    };
  }
  AbsenceCreditRequest.associate = (models) => {
    AbsenceCreditRequest.belongsTo(models.User, { foreignKey: 'requestedBy', as: 'requester' });
    AbsenceCreditRequest.belongsTo(models.Organization, { foreignKey: 'organizationId', as: 'organization' });
  };

  return [AbsenceCreditSetting, AbsenceCharge, AbsenceSettlement, AbsencePayment, AbsenceEvent, AbsenceLeaveRequest, AbsenceCreditLimit, AbsenceCreditRequest];
};
