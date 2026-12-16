const { esc } = require('./emailTemplate');

const STEPS = [
  'Send the amount to the account above, from your own bank or wallet app.',
  'Take a screenshot of the payment and note its transaction ID.',
  'Press the button below, choose "I have paid", and send both.',
];
const AFTER = 'Your fine is marked as paid once your mentor confirms that the money arrived.';
/** An account number in an email is easy to fake, so every email says where the real one is. */
const CHECK = 'These details are always on your Absence credits page in Pathment. If an email ever shows a different number, use the one on that page.';

/**
 * The email about a fine, with where and how to pay it. Null when the clan has
 * no account saved, so the plain email is sent instead.
 */
function absencePayEmail({ message, owed, setting }) {
  const accounts = setting.paymentAccounts || [];
  if (!accounts.length) return null;
  const note = setting.paymentNote || '';
  const row = (label, value, big = false) => `<tr>
      <td style="padding:6px 12px 6px 0;color:#64748b;font-size:14px;vertical-align:top;white-space:nowrap;">${label}</td>
      <td style="padding:6px 0;color:#0f172a;font-weight:700;font-size:${big ? '18px' : '15px'};word-break:break-word;">${esc(value)}</td>
    </tr>`;
  const box = (a) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">
    <tr><td style="padding:12px 18px;"><table role="presentation" cellpadding="0" cellspacing="0">
      ${row('Bank or wallet', a.label)}${row('Account name', a.accountName)}${row('Account number', a.accountNumber, true)}
    </table></td></tr></table>`;
  const title = (text) => `<p style="margin:20px 0 8px;color:#0f172a;font-weight:700;font-size:16px;">${text}</p>`;
  const where = accounts.length === 1 ? 'Where to pay' : 'Where to pay (choose one)';

  return {
    emailBodyHtml: `<p style="margin:0 0 14px;">${esc(message)}</p>
      <p style="margin:0;color:#0f172a;">Amount to pay: <strong style="font-size:18px;">${esc(owed)}</strong></p>
      ${title(where)}${accounts.map(box).join('')}
      ${note ? `<p style="margin:0 0 14px;">Note from your mentor: ${esc(note)}</p>` : ''}
      ${title('How to pay')}
      <ol style="margin:0 0 14px;padding-left:22px;">${STEPS.map((s) => `<li style="margin:0 0 6px;">${esc(s)}</li>`).join('')}</ol>
      <p style="margin:0 0 14px;">${AFTER}</p>
      <p style="margin:0 0 14px;font-size:13px;color:#64748b;">${CHECK}</p>`,
    emailPlainBody: [
      message, '', `Amount to pay: ${owed}`, '', where,
      ...accounts.flatMap((a) => [`Bank or wallet: ${a.label}`, `Account name: ${a.accountName}`, `Account number: ${a.accountNumber}`, '']),
      ...(note ? [`Note from your mentor: ${note}`, ''] : []),
      'How to pay', ...STEPS.map((s, i) => `${i + 1}. ${s}`), '', AFTER, '', CHECK,
    ].join('\n'),
    emailActionLabel: 'I have paid',
  };
}

module.exports = { absencePayEmail };
