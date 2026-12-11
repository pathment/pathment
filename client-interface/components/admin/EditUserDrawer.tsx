'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { KeyRound, Loader2 } from 'lucide-react';
import { Drawer } from '@/components/shared/Drawer';
import { adminApi } from '@/lib/services/admin-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';

export interface EditableUser {
  id: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  role?: 'admin' | 'mentor' | 'mentee';
  twoFactorEnabled?: boolean;
}

/**
 * Shared account identity is read-only for workspace administrators, with one
 * exception: resetting two-step verification for a member who has lost their
 * authenticator. The server allows it only for an account that belongs to this
 * workspace alone (and is not one of its owners or admins); anyone else gets a
 * "ask Pathment support" message, shown as is.
 */
export function EditUserDrawer({ user, onClose, onSaved }: { user: EditableUser; onClose: () => void; onSaved?: () => void }) {
  const name = `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email || 'this member';
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const reset2fa = async () => {
    setBusy(true);
    try {
      await adminApi.users.disable2FA(user.id, reason.trim() || undefined);
      toast.success(`Two-step verification reset for ${name}. They have been signed out and emailed; they now sign in with a code sent to ${user.email || 'their email'}.`, { duration: 8000 });
      setConfirming(false);
      setReason('');
      onSaved?.();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not reset two-step verification'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer open onClose={onClose} title="Account details" subtitle={name}
      footer={<button onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-200 text-slate-700 text-sm">Close</button>}
    >
      <div className="space-y-5">
        <p className="text-sm text-slate-600">
          Account details are shared across workspaces. Workspace admins cannot change names, email, account role or passwords, or send password-reset emails.
          The account owner can manage their profile and security in account settings or use password recovery on the sign-in page.
        </p>
        <dl className="space-y-3 text-sm">
          <div><dt className="font-medium">Name</dt><dd>{`${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || '—'}</dd></div>
          <div><dt className="font-medium">Email</dt><dd>{user.email || '—'}</dd></div>
          <div><dt className="font-medium">Account role</dt><dd>{user.role || '—'}</dd></div>
        </dl>
        <p className="text-sm text-slate-500">Account role is shared across workspaces. It is separate from workspace access roles.</p>

        <section className="rounded-xl border border-slate-200 p-4">
          <h3 className="flex items-center gap-2 text-sm font-medium text-slate-900">
            <KeyRound className="h-4 w-4 text-brand-600" aria-hidden /> Two-step verification
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            For a member locked out because they lost their authenticator app. Resetting signs them out everywhere and emails them.
            They are not left on a password alone: each sign-in then asks for a 6-digit code sent to {user.email || 'their email'}, until they set up an app again.
            Only reset it when the request came from that email address.
          </p>
          {!confirming ? (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-amber-200 px-3 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-50"
            >
              Reset two-step verification
            </button>
          ) : (
            <div className="mt-3 space-y-2">
              <label htmlFor="reset-2fa-reason" className="block text-xs font-medium text-slate-700">Why (kept in the audit log)</label>
              <input
                id="reset-2fa-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Lost phone; asked by email from their address"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={reset2fa}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
                  Reset for {name}
                </button>
                <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="text-xs text-slate-500 hover:text-slate-800">
                  Cancel
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </Drawer>
  );
}
