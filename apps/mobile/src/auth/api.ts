export type ApiErrorCode =
  | 'INVALID_PHONE'
  | 'RATE_LIMITED'
  | 'LOCKED'
  | 'INVALID'
  | 'DELIVERY_FAILED'
  | 'AGE_GATE'
  | 'CORE_CONSENT_REQUIRED'
  | 'ALREADY_REGISTERED'
  | 'INVALID_SIGNUP_TOKEN'
  | 'REFRESH_REUSED'
  | 'INVALID_TOKEN'
  | 'EXPIRED'
  | 'UNAUTHENTICATED'
  | 'INVALID_REQUEST'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'INVALID_TRANSITION'
  | 'CONFLICT'
  | 'PLAN_LIMIT'
  | 'NETWORK'
  | 'UNKNOWN';

export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    readonly retryAfterSeconds?: number,
    readonly details?: unknown,
  ) {
    super(code);
  }
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
}

export type VerifyResult = { status: 'SIGNED_IN' } & Tokens | { status: 'NEEDS_SIGNUP'; signupToken: string };

export interface ConsentNotice {
  version: string;
  language: 'en' | 'hi';
  purposes: { code: string; required: boolean; preTicked: boolean; title: string; description: string }[];
}

export interface SignupPayload {
  signupToken: string;
  dob: string; // YYYY-MM-DD
  stageName?: string;
  language: 'en' | 'hi';
  consents: Record<string, boolean>;
}

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export type { FetchLike };

/** Small JSON-over-HTTP helper shared by every API client. Maps error bodies to ApiError. */
export function createHttp(baseUrl: string, fetchImpl: FetchLike = fetch as unknown as FetchLike, getToken?: () => Promise<string | null>) {
  async function call<T>(method: string, path: string, body?: unknown, tokenOverride?: string): Promise<T> {
    const token = tokenOverride ?? (getToken ? await getToken() : null);
    let res;
    try {
      res = await fetchImpl(baseUrl + path, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError('NETWORK');
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      /* empty body */
    }
    if (res.status >= 200 && res.status < 300) return json as T;
    const code = ((json as { error?: string } | null)?.error ?? 'UNKNOWN') as ApiErrorCode;
    const retry = Number(res.headers.get('retry-after'));
    throw new ApiError(code, Number.isFinite(retry) && retry > 0 ? retry : undefined, json);
  }
  return call;
}

export function createAuthApi(baseUrl: string, fetchImpl: FetchLike = fetch as unknown as FetchLike) {
  const call = createHttp(baseUrl, fetchImpl);
  return {
    requestOtp: (phone: string) => call<{ channel: 'WHATSAPP' | 'SMS'; expiresInSeconds: number }>('POST', '/auth/otp/request', { phone }),
    verifyOtp: (phone: string, code: string) => call<VerifyResult>('POST', '/auth/otp/verify', { phone, code }),
    signup: (p: SignupPayload) => call<{ status: 'SIGNED_IN' } & Tokens>('POST', '/auth/signup', p),
    refresh: (refreshToken: string) => call<Tokens>('POST', '/auth/refresh', { refreshToken }),
    notice: (lang: 'en' | 'hi') => call<ConsentNotice>('GET', `/consent-notice?lang=${lang}`),
  };
}

export type AuthApi = ReturnType<typeof createAuthApi>;
