const DEFAULT_SUPABASE_URL = 'https://ogswdylqrngluqprtdey.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY =
  'sb_publishable_1zCNiStexQD2IcHLPwt_jA_UR4wLZSa';

const supabaseBaseUrl = (
  import.meta.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL
).replace(/\/+$/, '');

const supabasePublishableKey =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || DEFAULT_SUPABASE_PUBLISHABLE_KEY;

const AUTH_FUNCTION_URL = `${supabaseBaseUrl}/functions/v1/kspace-auth`;

export interface AuthUser {
  id: string;
  username: string;
  role: 'admin' | 'user';
}

export interface ManagedUser {
  id: string;
  username: string;
  role: 'admin' | 'user';
  must_change_password: boolean;
  created_at: string;
  updated_at: string;
}

export type LoginResponse =
  | {
      status: 'AUTHENTICATED';
      sessionToken: string;
      user: AuthUser;
    }
  | {
      status: 'CHANGE_PASSWORD_REQUIRED';
      reason: 'admin_bootstrap' | 'temporary_password';
      user: AuthUser;
      changeToken: string;
    };

export interface ChangePasswordResponse {
  status: 'AUTHENTICATED';
  sessionToken: string;
  user: AuthUser;
}

async function callAuthFunction<T>(payload: Record<string, unknown>): Promise<T> {
  const resp = await fetch(AUTH_FUNCTION_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: supabasePublishableKey,
    },
    body: JSON.stringify(payload),
  });

  let data: Record<string, unknown> = {};
  try {
    data = (await resp.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }

  if (!resp.ok) {
    const message =
      typeof data.error === 'string' && data.error.trim().length > 0
        ? data.error
        : `Authentication service error (HTTP ${resp.status}).`;
    throw new Error(message);
  }

  return data as T;
}

export const loginRequest = (username: string, password: string) =>
  callAuthFunction<LoginResponse>({
    action: 'login',
    username,
    password,
  });

export const changePasswordRequest = (token: string, newPassword: string) =>
  callAuthFunction<ChangePasswordResponse>({
    action: 'change_password',
    token,
    newPassword,
  });

export const meRequest = (token: string) =>
  callAuthFunction<{ user: AuthUser }>({
    action: 'me',
    token,
  });

export const listUsersRequest = (token: string) =>
  callAuthFunction<{ users: ManagedUser[] }>({
    action: 'list_users',
    token,
  });

export const createUserRequest = (token: string, username: string, tempPassword: string) =>
  callAuthFunction<{ user: ManagedUser }>({
    action: 'create_user',
    token,
    username,
    tempPassword,
  });

export const resetUserPasswordRequest = (token: string, userId: string, tempPassword: string) =>
  callAuthFunction<{ ok: true; username: string }>({
    action: 'reset_password',
    token,
    userId,
    tempPassword,
  });

export const deleteUserRequest = (token: string, userId: string) =>
  callAuthFunction<{ ok: true }>({
    action: 'delete_user',
    token,
    userId,
  });
