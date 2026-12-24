const crypto = require('crypto');
const { models, sequelize } = require('../db');

/**
 * Resend delivery webhooks. The send call returning 200 only means Resend
 * accepted the message — whether it was actually delivered (or hard-bounced, or
 * marked spam) arrives LATER, here. This is the real answer to "why did a mail
 * fail." On a hard bounce or complaint we suppress the address so we stop
 * mailing it; repeatedly hitting dead addresses is what wrecks domain
 * deliverability for everyone else.
 *
 * POST /webhooks/resend
 *
 * Auth: Resend signs with Svix (headers svix-id / svix-timestamp / svix-signature,
 * an HMAC-SHA256 over the RAW body). Set RESEND_WEBHOOK_SECRET to the dashboard
 * "Signing Secret" (the `whsec_…` value) and we verify the signature. If the env
 * value is NOT a whsec secret we treat it as a legacy shared secret (header
 * `x-webhook-secret` or `?secret=`) for backward compatibility. If unset (dev),
 * we accept unauthenticated.
 *
 * NOTE: the previous version only did the shared-secret check — Resend never
 * sends that header, so a set secret rejected every real event (401) and Resend
 * disabled the endpoint. Verifying the Svix signature is the actual fix.
 */

/** Verify a Svix-signed webhook against the raw body. */
function verifySvixSignature(req, signingSecret) {
  const id = req.headers['svix-id'];
  const timestamp = req.headers['svix-timestamp'];
  const signatureHeader = req.headers['svix-signature'];
  if (!id || !timestamp || !signatureHeader) return false;

  // Replay guard: reject timestamps more than 5 minutes from now.
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;

  const body = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {});
  const signedContent = `${id}.${timestamp}.${body}`;
  const key = Buffer.from(signingSecret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(signedContent).digest('base64');

  // Header is a space-separated list of "v1,<base64sig>"; any match passes.
  return signatureHeader.split(' ').some((part) => {
    const sig = part.split(',')[1];
    if (!sig || sig.length !== expected.length) return false;
    try { return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)); }
    catch { return false; }
  });
}
async function suppress(email, reason, detail) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return;
  const [row, created] = await models.SuppressedEmail.findOrCreate({
    where: { email: normalized },
    defaults: { email: normalized, reason, detail: detail || null, source: 'resend_webhook' },
  });
  if (!created) {
    await row.update({ reason, detail: detail || row.detail, source: 'resend_webhook' });
  }
}

function verifySharedSecret(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

exports.handleResendWebhook = async (req, res) => {
  // Auth gate. whsec_… → verify the Svix signature; anything else → legacy
  // shared secret header; unset → allowed only in local development/test.
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  const allowUnconfigured = ['development', 'test'].includes(process.env.NODE_ENV);
  if (!secret && !allowUnconfigured) {
    return res.status(503).json({ ok: false, error: 'webhook_not_configured' });
  }
  if (secret) {
    const ok = secret.startsWith('whsec_')
      ? verifySvixSignature(req, secret)
      : verifySharedSecret(req.headers['x-webhook-secret'], secret);
    if (!ok) return res.status(401).json({ ok: false, error: 'unauthorized' });
  }

  const event = req.body || {};
  const type = event.type || event.event;
  const data = event.data || {};
  const recipients = Array.isArray(data.to) ? data.to : (data.to ? [data.to] : []);
  const messageId = data.email_id || data.id || null;

  try {
    switch (type) {
      case 'email.bounced': {
        // Only HARD bounces are permanent. Soft bounces (mailbox full, greylist)
        // are transient — let the queue's normal retry handle them.
        const bounceType = (data.bounce?.type || data.bounce_type || '').toLowerCase();
        const isHard = !bounceType || /hard|permanent|undetermined|suppress|invalid/.test(bounceType);
        if (isHard) {
          for (const r of recipients) await suppress(r, 'bounce', `hard bounce${bounceType ? `: ${bounceType}` : ''}`);
        }
        break;
      }
      case 'email.complained': {
        for (const r of recipients) await suppress(r, 'complaint', 'marked as spam');
        break;
      }
      case 'email.delivered': {
        // Best-effort: stamp the matching queue row as confirmed-delivered.
        if (messageId) {
          await models.EmailQueue.update(
            { metadata: sequelize.literal(`COALESCE(metadata,'{}'::jsonb) || '{"delivered":true}'::jsonb`) },
            // A verified provider callback is account-wide and resolves an
            // opaque provider id, not a caller-selected workspace or queue id.
            { where: { providerMessageId: messageId }, skipOrganizationScope: true }
          );
        }
        break;
      }
      /**
       * Mail sent TO us. Resend holds a copy either way, so a failure here
       * delays a message rather than losing it.
       */
      case 'email.received': {
        const result = await require('../services/inboundMailService').forward(data);
        if (!result.forwarded && result.reason !== 'not_configured') {
          console.error('[resend-webhook] inbound not forwarded:', result.reason);
        }
        break;
      }
      default:
        // Other events (email.sent, email.opened, …) — ignore for now.
        break;
    }
  } catch (e) {
    // Never make Resend retry the webhook for our internal error; just log it.
    console.error('[resend-webhook] processing error:', e?.message);
  }

  // Always 200 so Resend doesn't hammer retries.
  res.status(200).json({ ok: true });
};
