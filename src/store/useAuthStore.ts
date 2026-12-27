import { create } from 'zustand';
import {
  type AuthUser,
  changePasswordRequest,
  loginRequest,
  meRequest,
} from '../services/authService';
import { useExamStore } from './useExamStore';

const SESSION_STORAGE_KEY = 'kspace_studio_session_v1';

interface PendingPasswordChange {
  reason: 'admin_bootstrap' | 'temporary_password';
  username: string;
  role: 'admin' | 'user';
  changeToken: string;
}

interface AuthState {
  isRestoring: boolean;
  user: AuthUser | null;
  sessionToken: string | null;
  pendingPasswordChange: PendingPasswordChange | null;
  isSubmitting: boolean;
  error: string | null;
  showAdminUsersModal: boolean;

  restoreSession: () => Promise<void>;
  signIn: (username: string, password: string) => Promise<void>;
  submitPasswordChange: (newPassword: string) => Promise<void>;
  cancelPasswordChange: () => void;
  signOut: () => void;
  setShowAdminUsersModal: (open: boolean) => void;
  clearError: () => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  isRestoring: true,
  user: null,
  sessionToken: null,
  pendingPasswordChange: null,
  isSubmitting: false,
  error: null,
  showAdminUsersModal: false,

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

    set({ isSubmitting: true, error: null });
    try {
      const res = await loginRequest(trimmed, password);
      if (res.status === 'CHANGE_PASSWORD_REQUIRED') {
        set({
          isSubmitting: false,
          user: null,
          sessionToken: null,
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
        error: null,
        showAdminUsersModal: false,
      });
    } catch (err) {
      set({
        isSubmitting: false,
        error: err instanceof Error ? err.message : 'Unable to sign in. Please try again.',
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
      error: null,
      isSubmitting: false,
    });
    useExamStore.getState().resetExam();
  },

  setShowAdminUsersModal: (open: boolean) => set({ showAdminUsersModal: open }),
  clearError: () => set({ error: null }),
}));
