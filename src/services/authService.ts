import type { AnatomyId, SequenceParams, SpineScoutType } from '../types/mri';

const DEFAULT_SUPABASE_URL = 'https://ogswdylqrngluqprtdey.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY =
  'sb_publishable_1zCNiStexQD2IcHLPwt_jA_UR4wLZSa';

const supabaseBaseUrl = (
  import.meta.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL
).replace(/\/+$/, '');

const supabasePublishableKey =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || DEFAULT_SUPABASE_PUBLISHABLE_KEY;

const AUTH_FUNCTION_URL = `${supabaseBaseUrl}/functions/v1/kspace-auth`;

export type UserRole = 'admin' | 'teacher' | 'student' | 'user';

export interface AuthUser {
  id: string;
  username: string;
  role: UserRole;
  firstName?: string;
  lastName?: string;
  email?: string;
  expiresAt?: string;
}

export interface ManagedUser {
  id: string;
  username: string;
  role: UserRole;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  expires_at?: string | null;
  failed_login_attempts?: number;
  must_change_password: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProtocolSequencePayload {
  name: string;
  params: SequenceParams;
}

export interface SavedProtocol {
  id: string;
  teacher_id: string;
  name: string;
  anatomy: AnatomyId;
  spine_scout: SpineScoutType | null;
  sequences: ProtocolSequencePayload[];
  created_at: string;
  updated_at: string;
}

export interface TeacherSummary {
  id: string;
  username: string;
  firstName?: string;
  lastName?: string;
  protocolCount: number;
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

export class AuthApiError extends Error {
  status: number;
  failedAttempts?: number;
  showResetPassword?: boolean;
  hasEmail?: boolean;

  constructor(
    message: string,
    status: number,
    meta?: { failedAttempts?: number; showResetPassword?: boolean; hasEmail?: boolean }
  ) {
    super(message);
    this.name = 'AuthApiError';
    this.status = status;
    this.failedAttempts = meta?.failedAttempts;
    this.showResetPassword = meta?.showResetPassword;
    this.hasEmail = meta?.hasEmail;
  }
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
    throw new AuthApiError(message, resp.status, {
      failedAttempts: typeof data.failedAttempts === 'number' ? data.failedAttempts : undefined,
      showResetPassword: Boolean(data.showResetPassword),
      hasEmail: typeof data.hasEmail === 'boolean' ? data.hasEmail : undefined,
    });
  }

  return data as T;
}

export const loginRequest = (username: string, password: string) =>
  callAuthFunction<LoginResponse>({
    action: 'login',
    username,
    password,
  });

export const requestPasswordResetRequest = (username: string) =>
  callAuthFunction<{ ok: true; emailSent: boolean; message: string }>({
    action: 'request_password_reset',
    username,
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

export const createUserRequest = (
  token: string,
  payload: {
    username: string;
    firstName: string;
    lastName: string;
    email: string;
    role: 'student' | 'teacher';
    tempPassword: string;
  }
) =>
  callAuthFunction<{ user: ManagedUser }>({
    action: 'create_user',
    token,
    ...payload,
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

export const listMyProtocolsRequest = (token: string) =>
  callAuthFunction<{ protocols: SavedProtocol[] }>({
    action: 'list_my_protocols',
    token,
  });

export const saveProtocolRequest = (
  token: string,
  payload: {
    protocolId?: string;
    name: string;
    anatomy: AnatomyId;
    spineScout: SpineScoutType | null;
    sequences: ProtocolSequencePayload[];
  }
) =>
  callAuthFunction<{ protocol: SavedProtocol }>({
    action: 'save_protocol',
    token,
    ...payload,
  });

export const deleteProtocolRequest = (token: string, protocolId: string) =>
  callAuthFunction<{ ok: true }>({
    action: 'delete_protocol',
    token,
    protocolId,
  });

export const listTeachersRequest = (token: string) =>
  callAuthFunction<{ teachers: TeacherSummary[] }>({
    action: 'list_teachers',
    token,
  });

export const listTeacherProtocolsRequest = (token: string, teacherId: string) =>
  callAuthFunction<{ protocols: SavedProtocol[] }>({
    action: 'list_teacher_protocols',
    token,
    teacherId,
  });
