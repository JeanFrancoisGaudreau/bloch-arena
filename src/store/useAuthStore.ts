import { create } from 'zustand';
import {
  AuthApiError,
  type AuthUser,
  type UserRole,
  changePasswordRequest,
  loginRequest,
  meRequest,
  requestPasswordResetRequest,
} from '../services/authService';
import { useExamStore } from './useExamStore';

const SESSION_STORAGE_KEY = 'kspace_studio_session_v1';

interface PendingPasswordChange {
  reason: 'admin_bootstrap' | 'temporary_password';
  username: string;
  role: UserRole;
  changeToken: string;
}

interface AuthState {
  isRestoring: boolean;
  user: AuthUser | null;
  sessionToken: string | null;
  pendingPasswordChange: PendingPasswordChange | null;
  isSubmitting: boolean;
  error: string | null;
  failedAttempts: number;
  showResetPasswordOption: boolean;
  resetNotice: string | null;
  showAdminUsersModal: boolean;
  showTeacherProtocolsModal: boolean;
  showStudentImportModal: boolean;

  restoreSession: () => Promise<void>;
  signIn: (username: string, password: string) => Promise<void>;
  requestPasswordReset: (username: string) => Promise<void>;
  submitPasswordChange: (newPassword: string) => Promise<void>;
  cancelPasswordChange: () => void;
  signOut: () => void;
  setShowAdminUsersModal: (open: boolean) => void;
  setShowTeacherProtocolsModal: (open: boolean) => void;
  setShowStudentImportModal: (open: boolean) => void;
  clearError: () => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  isRestoring: true,
  user: null,
  sessionToken: null,
  pendingPasswordChange: null,
  isSubmitting: false,
  error: null,
  failedAttempts: 0,
  showResetPasswordOption: false,
  resetNotice: null,
  showAdminUsersModal: false,
  showTeacherProtocolsModal: false,
  showStudentImportModal: false,

  restoreSession: async () => {
    let savedToken: string | null = null;
    try {
      savedToken = sessionStorage.getItem(SESSION_STORAGE_KEY);
    } catch {
      savedToken = null;
    }

    if (!savedToken) {
      set({ isRestoring: false, user: null, sessionToken: null });
      return;
    }

    try {
      const { user } = await meRequest(savedToken);
      set({
        isRestoring: false,
        user,
        sessionToken: savedToken,
        pendingPasswordChange: null,
        error: null,
      });
    } catch {
      try {
        sessionStorage.removeItem(SESSION_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      set({
        isRestoring: false,
        user: null,
        sessionToken: null,
        pendingPasswordChange: null,
      });
    }
  },

  signIn: async (username: string, password: string) => {
    const trimmed = username.trim();
    if (!trimmed) {
      set({ error: 'Please enter your username.' });
      return;
    }

    set({ isSubmitting: true, error: null, resetNotice: null });
    try {
      const res = await loginRequest(trimmed, password);
      if (res.status === 'CHANGE_PASSWORD_REQUIRED') {
        set({
          isSubmitting: false,
          user: null,
          sessionToken: null,
          failedAttempts: 0,
          showResetPasswordOption: false,
          pendingPasswordChange: {
            reason: res.reason,
            username: res.user.username,
            role: res.user.role,
            changeToken: res.changeToken,
          },
          error: null,
        });
        return;
      }

      try {
        sessionStorage.setItem(SESSION_STORAGE_KEY, res.sessionToken);
      } catch {
        // Ignore storage errors
      }
      set({
        isSubmitting: false,
        user: res.user,
        sessionToken: res.sessionToken,
        pendingPasswordChange: null,
        failedAttempts: 0,
        showResetPasswordOption: false,
        error: null,
        resetNotice: null,
        showAdminUsersModal: false,
        showTeacherProtocolsModal: false,
        showStudentImportModal: false,
      });
    } catch (err) {
      const failedAttempts = err instanceof AuthApiError ? (err.failedAttempts ?? 0) : 0;
      const showResetPasswordOption = err instanceof AuthApiError ? Boolean(err.showResetPassword) : false;
      set({
        isSubmitting: false,
        failedAttempts,
        showResetPasswordOption,
        error: err instanceof Error ? err.message : 'Unable to sign in. Please try again.',
      });
    }
  },

  requestPasswordReset: async (username: string) => {
    const trimmed = username.trim();
    if (!trimmed) {
      set({ error: 'Please enter your username first.' });
      return;
    }
    set({ isSubmitting: true, error: null, resetNotice: null });
    try {
      const res = await requestPasswordResetRequest(trimmed);
      set({
        isSubmitting: false,
        resetNotice: res.message,
        showResetPasswordOption: false,
        failedAttempts: 0,
      });
    } catch (err) {
      set({
        isSubmitting: false,
        error: err instanceof Error ? err.message : 'Failed to request password reset.',
      });
    }
  },

  submitPasswordChange: async (newPassword: string) => {
    const pending = get().pendingPasswordChange;
    if (!pending) return;

    set({ isSubmitting: true, error: null });
    try {
      const res = await changePasswordRequest(pending.changeToken, newPassword);
      try {
        sessionStorage.setItem(SESSION_STORAGE_KEY, res.sessionToken);
      } catch {
        // Ignore storage errors
      }
      set({
        isSubmitting: false,
        user: res.user,
        sessionToken: res.sessionToken,
        pendingPasswordChange: null,
        error: null,
        showAdminUsersModal: false,
      });
    } catch (err) {
      set({
        isSubmitting: false,
        error: err instanceof Error ? err.message : 'Unable to update password.',
      });
    }
  },

  cancelPasswordChange: () => {
    set({ pendingPasswordChange: null, error: null, isSubmitting: false });
  },

  signOut: () => {
    try {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    set({
      user: null,
      sessionToken: null,
      pendingPasswordChange: null,
      showAdminUsersModal: false,
      showTeacherProtocolsModal: false,
      showStudentImportModal: false,
      failedAttempts: 0,
      showResetPasswordOption: false,
      resetNotice: null,
      error: null,
      isSubmitting: false,
    });
    useExamStore.getState().resetExam();
  },

  setShowAdminUsersModal: (open: boolean) => set({ showAdminUsersModal: open }),
  setShowTeacherProtocolsModal: (open: boolean) => set({ showTeacherProtocolsModal: open }),
  setShowStudentImportModal: (open: boolean) => set({ showStudentImportModal: open }),
  clearError: () => set({ error: null, resetNotice: null }),
}));
