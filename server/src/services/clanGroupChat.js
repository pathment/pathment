/**
 * Tell a mentee how to join their clan's group chat, the moment they are added.
 *
 * The link was already there. Mentors set it on their own clan (Clan team),
 * admins set it on any clan, and somebody INVITED from scratch already got it
 * in their registration email. The person who fell through was the one who
 * already had an account: `clanService.addMember` sent nothing at all, so
 * being placed in a clan was silent, and the group everyone talks in was
 * whatever somebody remembered to paste to them afterwards.
 *
 * Only sent when the clan HAS a link — with no link there is nothing to say,
 * and a "you were added" email the product never promised is not this change's
 * job. It is a preference-gated, unsubscribable notification like any other.
 *
 * Never throws. Being added to a clan is the thing that must succeed; an email
 * that did not go out is recoverable and must not roll back a placement.
 */
const { models } = require('../db');
const logger = require('../utils/logger');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

/** A link we are willing to put in an email and tell somebody to click. */
function safeLink(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    // http(s) only: a stored `javascript:` or `data:` must never reach a
    // mail client as an anchor, however it got into the column.
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * @param {object} args
 * @param {string} args.clanId        the clan they joined
 * @param {string} args.userId        the mentee
 * @param {string} [args.membershipId] dedupe key — one welcome per membership
 */
async function notifyMenteeJoinedClan({ clanId, userId, membershipId = null }) {
  try {
    if (!clanId || !userId) return { sent: false, reason: 'missing clan or user' };

    const clan = await models.Clan.findByPk(clanId, {
      attributes: ['id', 'name', 'kind', 'whatsappGroupLink'],
      include: [{ model: models.Program, as: 'program', attributes: ['name'], required: false }],
    });
    const link = safeLink(clan?.whatsappGroupLink);
    if (!link) return { sent: false, reason: 'no group link on this clan' };

    const clanName = clan.name || 'your clan';
    const programName = clan.program?.name || null;
    const where = programName ? `${clanName} (${programName})` : clanName;

    const message = `You have been added to ${where}. Join the clan's WhatsApp group to meet everyone and keep up with the day to day.`;

    await require('./notificationOrchestrator').dispatch({
      eventKey: NOTIFICATION_EVENTS.CLAN_GROUP_CHAT,
      recipients: [{ userId }],
      payload: {
        title: `Join the ${clanName} group chat`,
        message,
        // In-app goes to My clan, where the same link now lives. The EMAIL
        // button goes straight to WhatsApp: somebody reading mail on a phone
        // should be one tap from the group, not one tap from a login screen.
        actionUrl: '/mentee/clan',
        actionLabel: 'Open my clan',
        emailSubject: `Join the ${clanName} WhatsApp group`,
        emailActionLabel: 'Join the WhatsApp group',
        // The button goes to the group itself, not to a Pathment page.
        emailActionUrl: link,
        emailBodyHtml: [
          `<p style="margin:0 0 14px;">You have been added to <strong>${esc(where)}</strong>.</p>`,
          `<p style="margin:0 0 14px;">This is where the clan talks day to day. Introduce yourself when you join.</p>`,
          `<p style="margin:0 0 14px;">If the button does not work, copy this link:<br>`,
          `<a href="${esc(link)}" style="color:#00796b;word-break:break-all;">${esc(link)}</a></p>`,
        ].join(''),
        emailPlainBody: `${message}\n\n${link}`,
        relatedEntityType: 'clan_group_chat',
        ...(membershipId ? { relatedEntityId: membershipId } : {}),
      },
      // One welcome per membership, so re-saving a roster cannot send it twice.
      ...(membershipId
        ? { dedupe: { relatedEntityType: 'clan_group_chat', relatedEntityId: membershipId } }
        : {}),
    });
    return { sent: true };
  } catch (error) {
    logger.warn('Clan group-chat invite not sent', { clanId, userId, message: error.message });
    return { sent: false, reason: error.message };
  }
}

/**
 * Why clans are merged, said to the people being moved. The admin can write
 * their own on the Move clans screen; this is what goes when they do not.
 */
const DEFAULT_MOVE_REASON = 'Some of our clans have become quite small, so we are bringing them together into one. '
  + 'A single, fuller clan lets our mentors give each of you more of their time, keeps reviews and sessions '
  + 'running on schedule, and gives you more people to learn alongside.';

/**
 * Tell a mentee they have moved to another clan, with their work.
 *
 * Says where, why (`reason`, or DEFAULT_MOVE_REASON), that their tasks,
 * submissions, feedback and progress came with them, and, when the new clan
 * has a WhatsApp group, puts the button to it first. Without a link the button
 * opens My clan. One per membership. Never throws: the move is what must
 * succeed.
 *
 * @param {object} args
 * @param {string} args.clanId         the clan they moved into
 * @param {string} args.userId         the mentee
 * @param {string[]} [args.fromClanNames] the clans they left
 * @param {string} [args.reason]       why, in the admin's words
 * @param {string} [args.membershipId] dedupe key
 */
async function notifyMenteeMovedClan({ clanId, userId, fromClanNames = [], reason = null, membershipId = null }) {
  try {
    if (!clanId || !userId) return { sent: false, reason: 'missing clan or user' };
    const [clan, user] = await Promise.all([
      models.Clan.findByPk(clanId, {
        attributes: ['id', 'name', 'whatsappGroupLink'],
        include: [{ model: models.Program, as: 'program', attributes: ['name'], required: false }],
      }),
      models.User.findByPk(userId, { attributes: ['id', 'firstName'] }),
    ]);
    if (!clan || !user) return { sent: false, reason: 'clan or mentee not found' };

    const link = safeLink(clan.whatsappGroupLink);
    const clanName = clan.name || 'your new clan';
    const where = clan.program?.name ? `${clanName} (${clan.program.name})` : clanName;
    const from = fromClanNames.filter(Boolean);
    const fromText = from.length ? ` from ${from.join(', ')}` : '';
    const why = String(reason || '').trim() || DEFAULT_MOVE_REASON;
    const kept = 'Nothing you have done is lost. Your tasks, submissions, feedback and progress have all come with you, and your mentors can see them in your new clan.';
    const join = link
      ? "Join your new clan's WhatsApp group to meet your clanmates and keep up with the day to day."
      : 'Open your clan in Pathment to see your mentors and clanmates.';

    const message = `You have moved to ${where}${fromText}. ${why}`;
    const p = (html) => `<p style="margin:0 0 14px;">${html}</p>`;

    await require('./notificationOrchestrator').dispatch({
      eventKey: NOTIFICATION_EVENTS.CLAN_MOVED,
      recipients: [{ userId }],
      payload: {
        title: `You have moved to ${clanName}`,
        message,
        actionUrl: '/mentee/clan',
        actionLabel: 'Open my clan',
        emailSubject: `You have moved to ${clanName}`,
        ...(link ? { emailActionLabel: 'Join the WhatsApp group', emailActionUrl: link } : { emailActionLabel: 'Open my clan' }),
        emailBodyHtml: [
          p(`Hi ${esc(user.firstName || 'there')},`),
          p(`You have moved to <strong>${esc(where)}</strong>${esc(fromText)}.`),
          p(`<strong>Why:</strong> ${esc(why)}`),
          p(esc(kept)),
          p(esc(join)),
          link ? p(`If the button does not work, copy this link:<br><a href="${esc(link)}" style="color:#00796b;word-break:break-all;">${esc(link)}</a>`) : '',
        ].join(''),
        emailPlainBody: [`Hi ${user.firstName || 'there'},`, `You have moved to ${where}${fromText}.`, `Why: ${why}`, kept, join, link || '']
          .filter(Boolean).join('\n\n'),
        relatedEntityType: 'clan_moved',
        ...(membershipId ? { relatedEntityId: membershipId } : {}),
      },
      ...(membershipId ? { dedupe: { relatedEntityType: 'clan_moved', relatedEntityId: membershipId } } : {}),
    });
    return { sent: true, withLink: !!link };
  } catch (error) {
    logger.warn('Clan move email not sent', { clanId, userId, message: error.message });
    return { sent: false, reason: error.message };
  }
}

module.exports = { notifyMenteeJoinedClan, notifyMenteeMovedClan, safeLink, DEFAULT_MOVE_REASON };
