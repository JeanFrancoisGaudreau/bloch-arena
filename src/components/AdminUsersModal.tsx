import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Loader2,
  RefreshCw,
  Shield,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  type ManagedUser,
  createUserRequest,
  deleteUserRequest,
  listUsersRequest,
  resetUserPasswordRequest,
} from '../services/authService';
import { useAuthStore } from '../store/useAuthStore';

const generateTempPassword = (): string => {
  const num = Math.floor(1000 + Math.random() * 9000);
  return `Ksp-${num}`;
};

const formatTimeLeft = (expiresAt?: string | null): { label: string; tone: 'ok' | 'warn' | 'expired' } | null => {
  if (!expiresAt) return null;
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (diffMs <= 0) return { label: 'Expired', tone: 'expired' };
  const totalDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  if (totalDays >= 30) {
    const months = Math.floor(totalDays / 30);
    const remDays = totalDays % 30;
    const label = remDays > 0 ? `${months} mo ${remDays} d left` : `${months} mo left`;
    return { label, tone: 'ok' };
  }
  return { label: `${totalDays} d left`, tone: 'warn' };
};

export function AdminUsersModal() {
  const sessionToken = useAuthStore((s) => s.sessionToken);
  const currentUser = useAuthStore((s) => s.user);
  const setShowAdminUsersModal = useAuthStore((s) => s.setShowAdminUsersModal);

  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newFirstName, setNewFirstName] = useState('');
  const [newLastName, setNewLastName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<'student' | 'teacher'>('student');
  const [newUsername, setNewUsername] = useState('');
  const [newTempPassword, setNewTempPassword] = useState(generateTempPassword());
  const [isCreating, setIsCreating] = useState(false);

  const [resetTargetId, setResetTargetId] = useState<string | null>(null);
  const [resetTempPassword, setResetTempPassword] = useState('');
  const [isResetting, setIsResetting] = useState(false);

  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    if (!sessionToken) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await listUsersRequest(sessionToken);
      setUsers(res.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load users.');
    } finally {
      setIsLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionToken) return;

    const firstName = newFirstName.trim();
    const lastName = newLastName.trim();
    const email = newEmail.trim();
    const trimmed = newUsername.trim();
    if (!firstName) {
      setError('First Name is required.');
      return;
    }
    if (!lastName) {
      setError('Last Name is required.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError('Please enter a valid Email Address.');
      return;
    }
    if (!trimmed) {
      setError('Please enter a username.');
      return;
    }
    if (newTempPassword.length < 4) {
      setError('Temporary password must be at least 4 characters.');
      return;
    }

    setIsCreating(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createUserRequest(sessionToken, {
        username: trimmed,
        firstName,
        lastName,
        email,
        role: newRole,
        tempPassword: newTempPassword,
      });
      setNotice(
        `Created ${newRole} "${created.user.username}" (${firstName} ${lastName}) with temporary password "${newTempPassword}".${
          newRole === 'student' ? ' Account expires in 10 months.' : ''
        }`
      );
      setNewFirstName('');
      setNewLastName('');
      setNewEmail('');
      setNewUsername('');
      setNewRole('student');
      setNewTempPassword(generateTempPassword());
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user.');
    } finally {
      setIsCreating(false);
    }
  };

  const openResetForm = (u: ManagedUser) => {
    setResetTargetId(u.id);
    setResetTempPassword(generateTempPassword());
    setError(null);
    setNotice(null);
  };

  const handleConfirmReset = async (u: ManagedUser) => {
    if (!sessionToken) return;
    if (resetTempPassword.length < 4) {
      setError('Temporary password must be at least 4 characters.');
      return;
    }

    setIsResetting(true);
    setError(null);
    setNotice(null);
    try {
      await resetUserPasswordRequest(sessionToken, u.id, resetTempPassword);
      setNotice(
        `Reset password for "${u.username}" to temporary password "${resetTempPassword}". They will be prompted to choose a new password on next sign-in.`
      );
      setResetTargetId(null);
      setResetTempPassword('');
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset password.');
    } finally {
      setIsResetting(false);
    }
  };

  const handleDeleteUser = async (u: ManagedUser) => {
    if (!sessionToken) return;
    setDeletingId(u.id);
    setError(null);
    setNotice(null);
    try {
      await deleteUserRequest(sessionToken, u.id);
      setNotice(`Deleted user "${u.username}".`);
      if (resetTargetId === u.id) setResetTargetId(null);
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete user.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-[#06090f]/85 backdrop-blur-sm flex items-center justify-center p-6 select-text">
      <div className="w-full max-w-[760px] max-h-[88vh] flex flex-col bg-[#0e1420] border border-[#243247] rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-[#0d121d] border-b border-[#1f2937] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-cyan-500/15 border border-cyan-500/35 flex items-center justify-center text-cyan-300">
              <Users className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white tracking-wide">User Management</h2>
              <p className="text-[11px] font-mono text-slate-400">
                Create accounts, assign temporary passwords, and reset access
              </p>
            </div>
          </div>

          <button
            onClick={() => setShowAdminUsersModal(false)}
            title="Close User Management"
            className="p-1.5 rounded-lg bg-[#111827] hover:bg-[#1e293b] border border-[#263449] text-slate-300 hover:text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-5">
          {/* Create User Card */}
          <form
            onSubmit={(e) => void handleCreateUser(e)}
            className="bg-[#090d14] border border-[#1f2937] rounded-xl p-4 flex flex-col gap-3"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-cyan-300 uppercase tracking-wider font-mono">
              <UserPlus className="w-3.5 h-3.5" />
              <span>Create New User</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="admin-new-firstname"
                  className="text-[10.5px] font-mono uppercase text-slate-400"
                >
                  First Name *
                </label>
                <input
                  id="admin-new-firstname"
                  type="text"
                  required
                  value={newFirstName}
                  onChange={(e) => setNewFirstName(e.target.value)}
                  placeholder="e.g. Alex"
                  className="px-3 py-2 rounded-lg bg-[#0e1420] border border-[#243247] focus:border-cyan-400 focus:outline-none text-xs text-white placeholder:text-slate-500"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="admin-new-lastname"
                  className="text-[10.5px] font-mono uppercase text-slate-400"
                >
                  Last Name *
                </label>
                <input
                  id="admin-new-lastname"
                  type="text"
                  required
                  value={newLastName}
                  onChange={(e) => setNewLastName(e.target.value)}
                  placeholder="e.g. Martin"
                  className="px-3 py-2 rounded-lg bg-[#0e1420] border border-[#243247] focus:border-cyan-400 focus:outline-none text-xs text-white placeholder:text-slate-500"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="admin-new-role"
                  className="text-[10.5px] font-mono uppercase text-slate-400"
                >
                  Category *
                </label>
                <select
                  id="admin-new-role"
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value === 'teacher' ? 'teacher' : 'student')}
                  className="px-3 py-2 rounded-lg bg-[#0e1420] border border-[#243247] focus:border-cyan-400 focus:outline-none text-xs text-white"
                >
                  <option value="student">Student (10-month expiry)</option>
                  <option value="teacher">Teacher (Protocols)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-[1.2fr_1fr_1.1fr_auto] gap-2.5 items-end">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="admin-new-email"
                  className="text-[10.5px] font-mono uppercase text-slate-400"
                >
                  Email Address *
                </label>
                <input
                  id="admin-new-email"
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="student@college.edu"
                  className="px-3 py-2 rounded-lg bg-[#0e1420] border border-[#243247] focus:border-cyan-400 focus:outline-none text-xs text-white placeholder:text-slate-500"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="admin-new-username"
                  className="text-[10.5px] font-mono uppercase text-slate-400"
                >
                  Username *
                </label>
                <input
                  id="admin-new-username"
                  type="text"
                  required
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="e.g. amartin"
                  className="px-3 py-2 rounded-lg bg-[#0e1420] border border-[#243247] focus:border-cyan-400 focus:outline-none text-xs text-white placeholder:text-slate-500"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="admin-new-temp-pass"
                  className="text-[10.5px] font-mono uppercase text-slate-400"
                >
                  Temp Password
                </label>
                <div className="flex gap-1.5">
                  <input
                    id="admin-new-temp-pass"
                    type="text"
                    value={newTempPassword}
                    onChange={(e) => setNewTempPassword(e.target.value)}
                    placeholder="Temp password"
                    className="flex-1 min-w-0 px-2.5 py-2 rounded-lg bg-[#0e1420] border border-[#243247] focus:border-cyan-400 focus:outline-none text-xs font-mono text-white placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    onClick={() => setNewTempPassword(generateTempPassword())}
                    title="Generate a random temporary password"
                    className="px-2 py-2 rounded-lg bg-[#111827] hover:bg-[#1a2538] border border-[#263449] text-slate-300 text-[10px] font-mono transition-colors shrink-0"
                  >
                    Gen
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={isCreating}
                className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs transition-colors whitespace-nowrap disabled:opacity-60"
              >
                {isCreating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <UserPlus className="w-3.5 h-3.5" />
                )}
                <span>Create User</span>
              </button>
            </div>
            <p className="text-[10.5px] text-slate-400">
              New users must replace their temporary password on first sign-in. Student accounts automatically expire and are removed 10 months after creation.
            </p>
          </form>

          {/* Status Messages */}
          {notice && (
            <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-lg bg-emerald-500/12 border border-emerald-500/40 text-emerald-200 text-xs">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
              <span>{notice}</span>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-lg bg-rose-500/12 border border-rose-500/40 text-rose-200 text-xs">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {/* Existing Users Table */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-200 uppercase tracking-wider font-mono">
                Registered Accounts ({users.length})
              </span>
              <button
                type="button"
                onClick={() => void loadUsers()}
                disabled={isLoading}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#111827] hover:bg-[#1a2538] border border-[#263449] text-[10.5px] font-mono text-slate-300 transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            <div className="bg-[#090d14] border border-[#1f2937] rounded-xl overflow-hidden">
              {isLoading && users.length === 0 ? (
                <div className="p-6 flex items-center justify-center gap-2 text-xs text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
                  <span>Loading accounts...</span>
                </div>
              ) : (
                <div className="divide-y divide-[#1f2937]">
                  {users.map((u) => {
                    const isSelfAdmin = u.role === 'admin' && u.id === currentUser?.id;
                    const isResetOpen = resetTargetId === u.id;
                    const fullName = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
                    const timeLeft = u.role === 'student' ? formatTimeLeft(u.expires_at) : null;
                    return (
                      <div key={u.id} className="px-4 py-3 flex flex-col gap-2.5">
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                          <div className="flex flex-col gap-0.5 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-mono font-semibold text-white truncate">
                                {fullName ? `${fullName} (${u.username})` : u.username}
                              </span>
                              {u.role === 'admin' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-[10px] font-mono uppercase text-cyan-300">
                                  <Shield className="w-2.5 h-2.5" />
                                  Admin
                                </span>
                              ) : u.role === 'teacher' ? (
                                <span className="px-2 py-0.5 rounded bg-violet-500/15 border border-violet-500/40 text-[10px] font-mono uppercase text-violet-300">
                                  Teacher
                                </span>
                              ) : u.role === 'student' ? (
                                <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 text-[10px] font-mono uppercase text-sky-300">
                                  Student
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded bg-slate-800 border border-[#334155] text-[10px] font-mono uppercase text-slate-300">
                                  User
                                </span>
                              )}
                              {timeLeft && (
                                <span
                                  className={`px-2 py-0.5 rounded border text-[10px] font-mono font-semibold ${
                                    timeLeft.tone === 'expired'
                                      ? 'bg-rose-500/20 border-rose-500/50 text-rose-300'
                                      : timeLeft.tone === 'warn'
                                      ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                      : 'bg-sky-950/50 border-sky-500/35 text-sky-200'
                                  }`}
                                >
                                  Time Left: {timeLeft.label}
                                </span>
                              )}
                              {u.must_change_password ? (
                                <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-[10px] font-mono text-amber-300">
                                  Temp Password Pending
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded bg-emerald-500/12 border border-emerald-500/35 text-[10px] font-mono text-emerald-300">
                                  Active
                                </span>
                              )}
                            </div>
                            {u.email && (
                              <span className="text-[11px] font-mono text-slate-400">
                                {u.email}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => openResetForm(u)}
                              className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#111827] hover:bg-amber-500/20 border border-[#263449] hover:border-amber-500/50 text-amber-200 text-[11px] font-medium transition-colors"
                            >
                              <KeyRound className="w-3 h-3" />
                              <span>Reset Password</span>
                            </button>

                            {u.role !== 'admin' && !isSelfAdmin && (
                              <button
                                type="button"
                                disabled={deletingId === u.id}
                                onClick={() => void handleDeleteUser(u)}
                                title={`Delete ${u.username}`}
                                className="flex items-center gap-1 px-2 py-1 rounded-md bg-[#111827] hover:bg-rose-500/20 border border-[#263449] hover:border-rose-500/50 text-rose-300 text-[11px] font-medium transition-colors disabled:opacity-50"
                              >
                                {deletingId === u.id ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Trash2 className="w-3 h-3" />
                                )}
                              </button>
                            )}
                          </div>
                        </div>

                        {isResetOpen && (
                          <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-[#0e1420] border border-amber-500/35">
                            <span className="text-[10.5px] font-mono text-amber-300">
                              New temp password:
                            </span>
                            <input
                              type="text"
                              autoFocus
                              value={resetTempPassword}
                              onChange={(e) => setResetTempPassword(e.target.value)}
                              className="w-40 px-2.5 py-1 rounded bg-[#090d14] border border-[#243247] focus:border-amber-400 focus:outline-none text-xs font-mono text-white"
                            />
                            <button
                              type="button"
                              onClick={() => setResetTempPassword(generateTempPassword())}
                              className="px-2 py-1 rounded bg-[#111827] hover:bg-[#1a2538] border border-[#263449] text-[10.5px] font-mono text-slate-300"
                            >
                              Generate
                            </button>
                            <button
                              type="button"
                              disabled={isResetting}
                              onClick={() => void handleConfirmReset(u)}
                              className="flex items-center gap-1 px-3 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-[11px] disabled:opacity-60"
                            >
                              {isResetting && <Loader2 className="w-3 h-3 animate-spin" />}
                              <span>Confirm Reset</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setResetTargetId(null);
                                setResetTempPassword('');
                              }}
                              className="px-2 py-1 rounded text-[11px] text-slate-400 hover:text-slate-200"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
