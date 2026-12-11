'use client';

import '@/styles/public-appearance.css';

import { useState, useRef, useEffect } from 'react';
import { AlertCircle, Loader2, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import * as Dialog from '@radix-ui/react-dialog';
import { extractApiErrorMessage } from '@/lib/utils/api-error';

interface TwoFactorCodeInputProps {
  isOpen: boolean;
  onVerify: (code: string) => Promise<void>;
  onCancel: () => void;
  userEmail?: string;
  /** 'email' after an admin reset their 2FA: we emailed the code instead. */
  method?: 'app' | 'email';
  /** Email another code (email method only). */
  onResend?: () => Promise<{ sent: boolean; throttled: boolean }>;
}

export function TwoFactorCodeInput({
  isOpen,
  onVerify,
  onCancel,
  userEmail,
  method = 'app',
  onResend,
}: TwoFactorCodeInputProps) {
  const byEmail = method === 'email';
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [resendCountdown, setResendCountdown] = useState(0);
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  // Handle automatic focus on digit input
  const handleDigitInput = (index: number, value: string) => {
    // Only allow digits
    if (!/^\d*$/.test(value)) return;

    const newCode = code.split('');
    newCode[index] = value;
    const newCodeStr = newCode.join('');
    setCode(newCodeStr);

    // Auto-focus next input
    if (value && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !code[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (code.length !== 6) {
      setError('Please enter all 6 digits');
      return;
    }

    setLoading(true);
    try {
      await onVerify(code);
      toast.success('Two-factor authentication verified!');
      setCode('');
    } catch (err: any) {
      const errorMsg = extractApiErrorMessage(err, 'Could not verify code. Please try again.');
      setError(errorMsg);
      toast.error('Verification failed');
      setCode('');
      // Focus back to first input
      inputRefs.current[0]?.focus();
    } finally {
      setLoading(false);
    }
  };

  // One resend a minute, so the button cannot flood their inbox.
  useEffect(() => {
    if (resendCountdown <= 0) return;
    const t = setTimeout(() => setResendCountdown((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCountdown]);

  const resend = async () => {
    if (!onResend || resendCountdown > 0) return;
    try {
      const out = await onResend();
      toast.success(out.sent ? 'A new code is on its way' : 'Please use the code we already sent: check your inbox and spam folder');
      setResendCountdown(60);
    } catch (err: unknown) {
      toast.error(extractApiErrorMessage(err, 'Could not send a new code'));
    }
  };

  // Reset form when dialog closes
  useEffect(() => {
    if (!isOpen) {
      setCode('');
      setError('');
      setResendCountdown(0);
    } else {
      // The first code was sent with the challenge: wait before offering another.
      if (byEmail) setResendCountdown(60);
      // Focus first input when opened
      setTimeout(() => inputRefs.current[0]?.focus(), 100);
    }
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Dialog.Root open={isOpen} onOpenChange={onCancel}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content data-public-appearance className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-card shadow-2xl">
          <div className="p-8">
            {/* Header */}
            <div className="mb-6 text-center">
              <div className="mb-4 flex justify-center">
                <div className="inline-flex items-center justify-center w-12 h-12 bg-brand-100 rounded-full">
                  <ShieldAlert className="w-6 h-6 text-brand-600" />
                </div>
              </div>
              <Dialog.Title className="text-xl font-semibold text-slate-900">
                Two-Factor Authentication
              </Dialog.Title>
              <p className="mt-2 text-sm text-slate-600">
                {byEmail
                  ? 'We emailed you a 6-digit code. Enter it below.'
                  : 'Enter the 6-digit code from your authenticator app'}
              </p>
              {userEmail && (
                <p className="mt-1 text-xs text-slate-500">{userEmail}</p>
              )}
            </div>

            {/* Error Message */}
            {error && (
              <div className="mb-6 rounded-lg bg-red-50 border border-red-200 p-3 flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <p className="text-sm text-red-700">{error}</p>
              </div>
            )}

            {/* Code Input Form */}
            <form onSubmit={handleSubmit} className="space-y-6">
              {/* 6-Digit Code Input */}
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-3">
                  Authentication Code
                </label>
                <div className="flex gap-2 justify-center">
                  {[...Array(6)].map((_, index) => (
                    <input
                      key={index}
                      ref={(el) => {
                        inputRefs.current[index] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      maxLength={1}
                      value={code[index] || ''}
                      onChange={(e) => handleDigitInput(index, e.target.value)}
                      onKeyDown={(e) => handleKeyDown(index, e)}
                      className="w-12 h-12 text-center text-xl font-semibold border-2 border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-transparent transition-all"
                      disabled={loading}
                    />
                  ))}
                </div>
              </div>

              {/* Submit Button */}
              <button
                type="submit"
                disabled={loading || code.length !== 6}
                className="w-full bg-brand-600 hover:bg-brand-700 disabled:bg-brand-400 text-white py-3 rounded-lg font-medium transition-colors flex items-center justify-center gap-2"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Verifying...
                  </>
                ) : (
                  'Verify Code'
                )}
              </button>
            </form>

            {/* Info Text */}
            <div className="mt-6 p-4 bg-brand-50 border border-brand-200 rounded-lg">
              <p className="text-xs text-brand-700">
                {byEmail ? (
                  <>
                    <strong>Your two-step verification was reset.</strong> Until you set up an authenticator app again (Settings → Security), we email you a code each time you sign in. It expires in 10 minutes; check your spam folder if it has not arrived.
                  </>
                ) : (
                  <>
                    <strong>Tip:</strong> Check your authenticator app (Google Authenticator, Microsoft Authenticator, Authy, etc.) for the 6-digit code.
                  </>
                )}
              </p>
              {byEmail && onResend && (
                <button
                  type="button"
                  onClick={resend}
                  disabled={resendCountdown > 0}
                  className="mt-2 text-xs font-medium text-brand-700 hover:underline disabled:text-slate-400 disabled:no-underline"
                >
                  {resendCountdown > 0 ? `Send a new code in ${resendCountdown}s` : 'Send a new code'}
                </button>
              )}
            </div>

            {/* Cancel Button */}
            <button
              onClick={onCancel}
              disabled={loading}
              className="mt-6 w-full text-slate-700 hover:text-slate-900 font-medium py-2 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
