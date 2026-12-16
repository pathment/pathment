const { catchAsync } = require('../middlewares/errorHandler');
const { successResponse } = require('../utils/responses');
const view = require('../services/absenceCreditViewService');
const ledger = require('../services/absenceCreditLedgerService');
const settings = require('../services/absenceCreditSettingsService');
const access = require('../services/absenceCreditAccessService');
const leave = require('../services/absenceLeaveService');
const payments = require('../services/absencePaymentService');
const authzService = require('../services/authzService');
const { PERMISSIONS } = require('../config/permissions');

const ok = (res, message, data, status = 200) => res.status(status).json(successResponse(message, data));

// ── mentor ──────────────────────────────────────────────────────────────────
/** Runs the action on the clan the mentor asked for, after checking they mentor it. */
const inClan = (action) => catchAsync(async (req, res) => {
  const clanId = await view.mentorClanId(req.user, req.body.clanId || req.query.clanId);
  await action(req, res, clanId);
});

const mentorView = catchAsync(async (req, res) => ok(res, 'Absence credits', await view.forMentor(req.user, req.query.clanId)));
const enable = inClan(async (req, res, clanId) => {
  await settings.enable(clanId, req.user);
  ok(res, 'Absence credits turned on', await view.forMentor(req.user, clanId));
});
const disable = inClan(async (req, res, clanId) => {
  await settings.disable(clanId, req.user);
  ok(res, 'Absence credits turned off', await view.forMentor(req.user, clanId));
});
const updateSettings = inClan(async (req, res, clanId) => {
  await settings.update(clanId, req.body, req.user);
  ok(res, 'Settings saved', await view.forMentor(req.user, clanId));
});
const previewEarlier = inClan(async (req, res, clanId) => ok(res, 'Earlier absences', await ledger.previewEarlier(clanId, req.query.from)));
const addEarlier = inClan(async (req, res, clanId) => ok(res, 'Earlier absences added', await ledger.addEarlier(clanId, req.body, req.user)));
const mentorPerson = inClan(async (req, res, clanId) => ok(res, 'Absence record', await view.person(clanId, req.params.menteeId)));
const mentorSettle = inClan(async (req, res, clanId) => {
  await ledger.settle({ ...req.body, clanId, menteeId: req.params.menteeId }, req.user);
  ok(res, 'Recorded', await view.person(clanId, req.params.menteeId));
});
const mentorWaive = inClan(async (req, res, clanId) => {
  await ledger.waive({ ...req.body, clanId, menteeId: req.params.menteeId }, req.user);
  ok(res, 'Waived', await view.person(clanId, req.params.menteeId));
});
const decideLeave = inClan(async (req, res, clanId) => {
  ok(res, 'Leave answered', { leave: await leave.decide(req.user, { clanId, id: req.params.id, approved: req.body.approved }) });
});
const savePaymentDetails = inClan(async (req, res, clanId) => {
  await payments.saveDetails(clanId, req.body, req.user);
  ok(res, 'Payment details saved', await view.forMentor(req.user, clanId));
});
const paymentProof = inClan(async (req, res, clanId) => ok(res, 'Screenshot', await payments.proofUrl({ id: req.params.id, clanId })));
const confirmPayment = inClan(async (req, res, clanId) => {
  ok(res, 'Payment confirmed', { payment: await payments.confirm({ clanId, paymentId: req.params.id }, req.user) });
});
const rejectPayment = inClan(async (req, res, clanId) => {
  ok(res, 'Payment rejected', { payment: await payments.reject({ clanId, paymentId: req.params.id }, req.body.reason, req.user) });
});

// ── mentee ──────────────────────────────────────────────────────────────────
const menteeView = catchAsync(async (req, res) => ok(res, 'Absence credits', await view.forMentee(req.user)));
const requestLeave = catchAsync(async (req, res) => ok(res, 'Leave requested', { leave: await leave.request(req.user, req.body) }, 201));
const cancelLeave = catchAsync(async (req, res) => ok(res, 'Request withdrawn', await leave.cancel(req.user, req.params.id)));
const sendPayment = catchAsync(async (req, res) => ok(res, 'Payment sent', { payment: await payments.send(req.user, req.body, req.file) }, 201));
const withdrawPayment = catchAsync(async (req, res) => ok(res, 'Payment withdrawn', await payments.withdraw(req.user, req.params.id)));
const myPaymentProof = catchAsync(async (req, res) => ok(res, 'Screenshot', await payments.proofUrl({ id: req.params.id, menteeId: req.user.id })));

// ── admin ───────────────────────────────────────────────────────────────────
// Where they hold THAT permission, not where they are some kind of admin: an
// analyst for the whole workspace who runs one programme collects only there.
const scopeOf = (req, permission = PERMISSIONS.ANALYTICS_VIEW) => authzService.programsWhereCan(req.user, permission);

const adminView = catchAsync(async (req, res) => ok(res, 'Absence credits', await view.forAdmin(await scopeOf(req), req.query, await scopeOf(req, PERMISSIONS.MENTEE_MANAGE))));
const adminActivity = catchAsync(async (req, res) => ok(res, 'Activity', await view.activity(await scopeOf(req), req.query)));
const adminLimits = catchAsync(async (req, res) => ok(res, 'Limits', { limits: await view.limits() }));
const saveLimits = catchAsync(async (req, res) => {
  await settings.setLimits(req.body.limits, req.user);
  ok(res, 'Limits saved', { limits: await view.limits() });
});
/** The clan must be in a programme this admin runs, for reading and for changing. */
const adminClan = (action, permission) => catchAsync(async (req, res) => {
  await view.assertAdminClan(req.params.clanId, await scopeOf(req, permission));
  await action(req);
  ok(res, 'Absence record', await view.person(req.params.clanId, req.params.menteeId));
});
const adminPerson = adminClan(async () => {});
const adminSettle = adminClan((req) => ledger.settle({ ...req.body, ...req.params }, req.user), PERMISSIONS.MENTEE_MANAGE);
const adminWaive = adminClan((req) => ledger.waive({ ...req.body, ...req.params }, req.user), PERMISSIONS.MENTEE_MANAGE);
const adminUndo = adminClan((req) => ledger.undoSettlement(req.params, req.user), PERMISSIONS.MENTEE_MANAGE);
const adminConfirmPayment = adminClan((req) => payments.confirm(req.params, req.user), PERMISSIONS.MENTEE_MANAGE);
const adminRejectPayment = adminClan((req) => payments.reject(req.params, req.body.reason, req.user), PERMISSIONS.MENTEE_MANAGE);
/** A picture of somebody's bank app: for those who handle the money, not for everyone who reads the figures. */
const adminPaymentProof = catchAsync(async (req, res) => {
  const { clanId, menteeId, paymentId } = req.params;
  await view.assertAdminClan(clanId, await scopeOf(req, PERMISSIONS.MENTEE_MANAGE));
  ok(res, 'Screenshot', await payments.proofUrl({ id: paymentId, clanId, menteeId }));
});

const accessStatus = catchAsync(async (req, res) => ok(res, 'Absence credits access', { access: await access.status() }));
const workspacesInUse = catchAsync(async (req, res) => ok(res, 'Workspaces using absence credits', { workspaces: await access.inUse() }));

module.exports = {
  mentorView, enable, disable, updateSettings, previewEarlier, addEarlier, mentorPerson, mentorSettle, mentorWaive, decideLeave,
  savePaymentDetails, paymentProof, confirmPayment, rejectPayment,
  sendPayment, withdrawPayment, myPaymentProof,
  adminConfirmPayment, adminRejectPayment, adminPaymentProof,
  menteeView, requestLeave, cancelLeave,
  adminView, adminActivity, adminLimits, saveLimits, adminPerson, adminSettle, adminWaive, adminUndo,
  accessStatus, workspacesInUse,
};
