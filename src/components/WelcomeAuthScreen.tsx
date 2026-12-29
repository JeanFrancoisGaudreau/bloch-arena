import { useState } from 'react';
import { AlertCircle, ArrowLeft, KeyRound, Loader2, LogIn, ShieldCheck } from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore';
import { assetUrl } from '../utils/assetUrl';

export function WelcomeAuthScreen() {
  const pendingPasswordChange = useAuthStore((s) => s.pendingPasswordChange);
  const isSubmitting = useAuthStore((s) => s.isSubmitting);
  const error = useAuthStore((s) => s.error);
  const showResetPasswordOption = useAuthStore((s) => s.showResetPasswordOption);
  const resetNotice = useAuthStore((s) => s.resetNotice);
  const signIn = useAuthStore((s) => s.signIn);
  const requestPasswordReset = useAuthStore((s) => s.requestPasswordReset);
  const submitPasswordChange = useAuthStore((s) => s.submitPasswordChange);
  const cancelPasswordChange = useAuthStore((s) => s.cancelPasswordChange);
  const clearError = useAuthStore((s) => s.clearError);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const displayError = localError || error;

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    await signIn(username, password);
  };

  const handlePasswordChangeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearError();

    if (newPassword.length < 4) {
      setLocalError('Password must be at least 4 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setLocalError('Passwords do not match.');
      return;
    }

    await submitPasswordChange(newPassword);
  };

  const handleBackToLogin = () => {
    setLocalError(null);
    setNewPassword('');
    setConfirmPassword('');
    setPassword('');
    cancelPasswordChange();
  };

  return (
    <div
      className="h-screen w-screen overflow-hidden flex items-center justify-center p-6 select-text"
      style={{
        backgroundColor: '#0b0f17',
        backgroundImage: 'radial-gradient(circle at 50% 38%, #13203a 0%, #0b0f17 68%)',
      }}
    >
      <div className="w-full max-w-[440px] flex flex-col items-center gap-7">
        {/* Centered K-Space Studio Brand Header + BETA Badge */}
        <div className="flex flex-col items-center gap-3">
          <div className="flex items-center justify-center gap-3.5">
            <img
              src={assetUrl('kspace-studio-icon.png')}
              alt="K-Space Studio icon"
              className="w-16 h-16 rounded-2xl object-contain drop-shadow-xl select-none"
            />
            <img
              src={assetUrl('kspace-studio-wordmark.png')}
              alt="K-Space Studio"
              className="h-14 w-auto object-contain drop-shadow-lg select-none"
            />
          </div>
          <span className="px-4 py-1 rounded-full bg-cyan-500/15 border border-cyan-400/45 text-cyan-300 text-[11px] font-mono font-bold uppercase tracking-[0.34em] shadow-sm select-none">
            BETA
          </span>
        </div>

        {/* Auth Card */}
        <div className="w-full bg-[#0e1420]/95 backdrop-blur-md border border-[#243247] rounded-2xl shadow-2xl p-7">
          {!pendingPasswordChange ? (
            <form onSubmit={(e) => void handleLoginSubmit(e)} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="login-username"
                  className="text-[11px] font-mono uppercase tracking-wider text-slate-300"
                >
                  Username
                </label>
                <input
                  id="login-username"
                  type="text"
                  autoFocus
                  autoComplete="username"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (displayError) {
                      setLocalError(null);
                      clearError();
                    }
                  }}
                  placeholder="Enter username"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-[#243247] focus:border-cyan-400 focus:outline-none text-sm text-white placeholder:text-slate-500 transition-colors"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="login-password"
                  className="text-[11px] font-mono uppercase tracking-wider text-slate-300"
                >
                  Password
                </label>
                <input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (displayError) {
                      setLocalError(null);
                      clearError();
                    }
                  }}
                  placeholder="Enter password"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-[#243247] focus:border-cyan-400 focus:outline-none text-sm text-white placeholder:text-slate-500 transition-colors"
                />
              </div>

              {resetNotice && (
                <div
                  role="status"
                  className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-emerald-500/12 border border-emerald-500/40 text-emerald-200 text-xs"
                >
                  <KeyRound className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
                  <span>{resetNotice}</span>
                </div>
              )}

              {displayError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-rose-500/12 border border-rose-500/40 text-rose-200 text-xs"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                  <span>{displayError}</span>
                </div>
              )}

              {showResetPasswordOption && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void requestPasswordReset(username)}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/55 text-amber-200 font-semibold text-xs transition-colors disabled:opacity-60"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Reset Password (Send Temporary Password by Email)</span>
                </button>
              )}

              <button
                type="submit"
                disabled={isSubmitting}
                className="mt-1 w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-sm transition-colors disabled:opacity-60"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Signing In...</span>
                  </>
                ) : (
                  <>
                    <LogIn className="w-4 h-4" />
                    <span>Sign In</span>
                  </>
                )}
              </button>
            </form>
          ) : (
            <form
              onSubmit={(e) => void handlePasswordChangeSubmit(e)}
              className="flex flex-col gap-4"
            >
              <div className="flex flex-col items-center text-center gap-2 mb-1">
                <div className="w-10 h-10 rounded-full bg-amber-500/15 border border-amber-400/40 flex items-center justify-center text-amber-300">
                  {pendingPasswordChange.reason === 'admin_bootstrap' ? (
                    <ShieldCheck className="w-5 h-5" />
                  ) : (
                    <KeyRound className="w-5 h-5" />
                  )}
                </div>
                <h1 className="text-base font-semibold text-white tracking-wide">
                  {pendingPasswordChange.reason === 'admin_bootstrap'
                    ? 'Change Your Password'
                    : 'Choose Your Password'}
                </h1>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {pendingPasswordChange.reason === 'admin_bootstrap' ? (
                    <>
                      Welcome, <span className="font-mono text-cyan-300">admin</span>! Please set
                      your administrator password to secure K-Space Studio and continue.
                    </>
                  ) : (
                    <>
                      Welcome,{' '}
                      <span className="font-mono text-cyan-300">
                        {pendingPasswordChange.username}
                      </span>
                      ! You signed in with a temporary password. Please choose your personal
                      password to access the simulator.
                    </>
                  )}
                </p>
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="new-password"
                  className="text-[11px] font-mono uppercase tracking-wider text-slate-300"
                >
                  New Password
                </label>
                <input
                  id="new-password"
                  type="password"
                  autoFocus
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    if (displayError) {
                      setLocalError(null);
                      clearError();
                    }
                  }}
                  placeholder="Minimum 4 characters"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-[#243247] focus:border-amber-400 focus:outline-none text-sm text-white placeholder:text-slate-500 transition-colors"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="confirm-password"
                  className="text-[11px] font-mono uppercase tracking-wider text-slate-300"
                >
                  Confirm Password
                </label>
                <input
                  id="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (displayError) {
                      setLocalError(null);
                      clearError();
                    }
                  }}
                  placeholder="Re-enter your new password"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-[#243247] focus:border-amber-400 focus:outline-none text-sm text-white placeholder:text-slate-500 transition-colors"
                />
              </div>

              {resetNotice && (
                <div
                  role="status"
                  className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-emerald-500/12 border border-emerald-500/40 text-emerald-200 text-xs"
                >
                  <KeyRound className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
                  <span>{resetNotice}</span>
                </div>
              )}

              {displayError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-rose-500/12 border border-rose-500/40 text-rose-200 text-xs"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                  <span>{displayError}</span>
                </div>
              )}

              {showResetPasswordOption && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void requestPasswordReset(username)}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/55 text-amber-200 font-semibold text-xs transition-colors disabled:opacity-60"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Reset Password (Send Temporary Password by Email)</span>
                </button>
              )}

              <button
                type="submit"
                disabled={isSubmitting}
                className="mt-1 w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition-colors disabled:opacity-60"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Saving Password...</span>
                  </>
                ) : (
                  <>
                    <KeyRound className="w-4 h-4" />
                    <span>Save Password &amp; Continue</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleBackToLogin}
                disabled={isSubmitting}
                className="flex items-center justify-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 transition-colors pt-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Sign In</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
