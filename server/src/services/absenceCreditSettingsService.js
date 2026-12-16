const { Op } = require('sequelize');
const { sequelize, models } = require('../db');
const { ValidationError, NotFoundError } = require('../utils/errors/errorTypes');
const { requireWorkspaceId } = require('../utils/workspaceExecution');
const { todayInZone } = require('../utils/timezone');
const { isPoolClan } = require('../config/clanKinds');
const config = require('../config/absenceCredits');
const ledger = require('./absenceCreditLedgerService');
const access = require('./absenceCreditAccessService');

const { CURRENCIES, formatMoney } = config;
const { fail, plural, dayText, nameOf } = ledger.helpers;

/** One clan's fine, currency and free credits, and the workspace's highest fine per currency. */
class AbsenceCreditSettingsService {
  /** The clan's own timezone: its review schedule, then its mentor, then the workspace. */
  async timezoneOf(clan) {
    const schedule = await models.ReviewSchedule.findOne({ where: { clanId: clan.id, active: true }, attributes: ['timezone'] });
    if (schedule?.timezone) return schedule.timezone;
    const settings = clan.leadMentorId && await models.UserSettings.findOne({ where: { userId: clan.leadMentorId }, attributes: ['timezone'] });
    if (settings?.timezone && settings.timezone !== 'UTC') return settings.timezone;
    const organization = await models.Organization.findByPk(requireWorkspaceId(), { attributes: ['timezone'] });
    return organization?.timezone || 'UTC';
  }

  /** Where the clan is decides its money. A known country we have no currency for means USD, not its neighbour's. */
  async suggestedCurrency(clan) {
    const mentor = clan.leadMentorId && await models.User.findByPk(clan.leadMentorId, { attributes: ['country', 'countryCode'] });
    const found = config.currencyOfCountry((clan.countries || [])[0])
      || config.currencyOfCountry(mentor?.countryCode || mentor?.country)
      || config.currencyOfTimezone(await this.timezoneOf(clan));
    return CURRENCIES[found] ? found : config.DEFAULT_CURRENCY;
  }

  /** { PKR: 100000, … } for every currency, admin choices over defaults. */
  async limits(transaction) {
    const rows = await models.AbsenceCreditLimit.findAll({ transaction });
    const chosen = Object.fromEntries(rows.map((r) => [r.currency, r.maxFineMinor]));
    return Object.fromEntries(Object.entries(CURRENCIES).map(([code, c]) => [code, chosen[code] ?? c.limit]));
  }

  /** A fine and the limit above it change one at a time, so neither can slip past the other. */
  async _lockLimits(transaction) {
    await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', { replacements: { key: `absence-limits:${requireWorkspaceId()}` }, transaction });
  }

  async defaultsFor(clan, transaction) {
    const currency = await this.suggestedCurrency(clan);
    const limit = (await this.limits(transaction))[currency];
    return { currency, fineMinor: Math.min(CURRENCIES[currency].fine, limit), freeCredits: config.DEFAULT_FREE_CREDITS };
  }

  async enable(clanId, user) {
    await require('./clanLifecycleService').assertClanWritable(clanId);
    const clan = await models.Clan.findByPk(clanId);
    if (isPoolClan(clan)) throw fail('ABSENCE_POOL_CLAN', 'Absence credits are not available for a selection round', 400);
    await access.start(user, clan);
    const today = todayInZone(await this.timezoneOf(clan));
    const actor = ledger.actor(user);

    const changed = await sequelize.transaction(async (transaction) => {
      await this._lockLimits(transaction);
      let setting = await models.AbsenceCreditSetting.findOne({ where: { clanId }, transaction, lock: transaction.LOCK.UPDATE });
      if (setting?.enabled) return null;
      const since = { enabled: true, activeSince: new Date(), activeFromDate: today, updatedBy: user.id };
      if (setting) await setting.update(since, { transaction });
      else setting = await models.AbsenceCreditSetting.create({ clanId, startedOn: today, ...await this.defaultsFor(clan, transaction), ...since }, { transaction });
      await ledger._event({ clan, transaction }, { type: 'turned_on', actor, text: `${clan.name} turned on: ${this.rulesText(setting)}` });
      return setting;
    });
    if (changed) await this._tellClan(clan, changed, `${clan.name} now uses absence credits`, `from ${dayText(today)}, `);
    return changed || models.AbsenceCreditSetting.findOne({ where: { clanId } });
  }

  rulesText(s) {
    return `${plural(s.freeCredits, 'free absence')} per quarter, then ${formatMoney(s.fineMinor, s.currency)} each`;
  }

  async _tellClan(clan, setting, title, lead) {
    const members = await models.ClanMembership.findAll({
      where: { clanId: clan.id, role: 'mentee', status: 'active' }, include: [{ model: models.User, as: 'user', attributes: ['id', 'firstName', 'lastName'] }],
    });
    await ledger._deliver(members.filter((m) => m.user).map(({ user }) => ({
      menteeId: user.id, clanId: clan.id, title,
      message: `Hi ${user.firstName || nameOf(user)}, ${lead}you get ${plural(setting.freeCredits, 'free absence')} each quarter in ${clan.name}. After that, each missed review adds ${formatMoney(setting.fineMinor, setting.currency)}. Excused absences are free, so ask for leave before the review.`,
    })));
  }

  async update(clanId, { fineMinor, currency, freeCredits }, user) {
    await access.assertEntitled();
    if (!CURRENCIES[currency]) throw new ValidationError('Choose a currency from the list');
    if (!Number.isInteger(fineMinor) || fineMinor <= 0) throw new ValidationError('Enter a fine above zero');
    if (!Number.isInteger(freeCredits) || freeCredits < 0 || freeCredits > config.MAX_FREE_CREDITS) throw new ValidationError(`Free absences can be 0 to ${config.MAX_FREE_CREDITS}`);
    const actor = ledger.actor(user);
    const result = await sequelize.transaction(async (transaction) => {
      await this._lockLimits(transaction);
      const setting = await models.AbsenceCreditSetting.findOne({ where: { clanId }, transaction, lock: transaction.LOCK.UPDATE });
      if (!setting) throw new NotFoundError('Turn absence credits on for this clan first');
      const limit = (await this.limits(transaction))[currency];
      if (fineMinor > limit) throw fail('ABSENCE_FINE_OVER_LIMIT', `Your admin allows up to ${formatMoney(limit, currency)} per absence`, 400);
      if (currency !== setting.currency && await models.AbsenceCharge.count({ where: { clanId, status: 'open' }, transaction })) {
        throw fail('ABSENCE_CURRENCY_LOCKED', 'The currency can change once nobody in this clan has an open amount');
      }
      const same = fineMinor === setting.fineMinor && currency === setting.currency && freeCredits === setting.freeCredits;
      if (same) return { setting, clan: null };
      const clan = await models.Clan.findByPk(clanId, { attributes: ['id', 'name'], transaction });
      await setting.update({ fineMinor, currency, freeCredits, updatedBy: user.id }, { transaction });
      await ledger._event({ clan, transaction }, { type: 'rules_changed', actor, text: `${clan.name} changed to ${this.rulesText(setting)}. Earlier charges keep their amount.` });
      return { setting, clan };
    });
    if (result.clan && result.setting.enabled) {
      await this._tellClan(result.clan, result.setting, `${result.clan.name}: absence rules changed`, 'from now on, ');
    }
    return result.setting;
  }

  /** Stops new charges. What is already owed stays owed. */
  async disable(clanId, user) {
    const done = await ledger._withClan(clanId, async (ctx) => {
      if (!ctx.setting.enabled) return ctx.setting;
      await ctx.setting.update({ enabled: false, updatedBy: user.id }, { transaction: ctx.transaction });
      await ledger._event(ctx, { type: 'turned_off', actor: ledger.actor(user), text: `${ctx.clan.name} turned off. No new charges; what is owed stays.` });
      return ctx.setting;
    });
    if (!done) throw new NotFoundError('This clan does not use absence credits');
    return done;
  }

  /** `values`: { PKR: 100000 }. Refused below a fine some clan already uses. */
  async setLimits(values, user) {
    await require('./organizationService').assertCanManage(user, requireWorkspaceId());
    const entries = Object.entries(values || {});
    for (const [currency, minor] of entries) {
      if (!CURRENCIES[currency]) throw new ValidationError(`Unknown currency ${currency}`);
      if (!Number.isInteger(minor) || minor <= 0 || minor > config.HARD_MAX_MINOR) throw new ValidationError(`Enter a ${currency} limit between ${formatMoney(1, currency)} and ${formatMoney(config.HARD_MAX_MINOR, currency)}`);
    }
    await sequelize.transaction(async (transaction) => {
      await this._lockLimits(transaction);
      const before = await this.limits(transaction);
      for (const [currency, minor] of entries) {
        if (before[currency] === minor) continue;
        const over = await models.AbsenceCreditSetting.findOne({
          where: { currency, fineMinor: { [Op.gt]: minor }, clanId: { [Op.ne]: null } }, order: [['fineMinor', 'DESC']],
          include: [{ model: models.Clan, as: 'clan', attributes: ['name'] }], transaction,
        });
        if (over) throw fail('ABSENCE_LIMIT_BELOW_FINE', `${over.clan?.name || 'A clan'} already uses ${formatMoney(over.fineMinor, currency)}, so the ${currency} limit cannot be lower than that`);
        const row = await models.AbsenceCreditLimit.findOne({ where: { currency }, transaction });
        if (row) await row.update({ maxFineMinor: minor, updatedBy: user.id }, { transaction });
        else await models.AbsenceCreditLimit.create({ currency, maxFineMinor: minor, updatedBy: user.id }, { transaction });
        await models.AbsenceEvent.create({
          actorId: user.id, actorName: nameOf(user), type: 'limit_changed', amountMinor: minor, currency,
          text: `Highest fine in ${currency} changed from ${formatMoney(before[currency], currency)} to ${formatMoney(minor, currency)}`,
        }, { transaction });
      }
    });
    return this.limits();
  }
}

module.exports = new AbsenceCreditSettingsService();
