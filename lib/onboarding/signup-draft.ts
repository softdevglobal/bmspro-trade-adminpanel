/**
 * A signup draft kept in the owner's own browser, so they can leave the
 * signup wizard and come back to the same step with their answers (R04 QA02).
 * Nothing exists on the server until the account is created; from then on the
 * NDIS setup itself is saved server-side and resumes from NDIS setup.
 *
 * Passwords are never stored. Drafts expire after a week.
 */

export const SIGNUP_DRAFT_KEY = "bms-trade:signup-draft:v1";
/** sessionStorage key: the new account's email, handed from the sign-up form to the login page in the same tab. */
export const SIGNUP_EMAIL_KEY = "bms-trade:signup-email";
export const SIGNUP_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_DRAFT_BYTES = 64 * 1024;

/** Fields that never leave memory. */
export const SIGNUP_DRAFT_SECRET_FIELDS = ["password", "confirmPassword"] as const;

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type StoredSignupDraft = {
  form: Record<string, unknown>;
  stepKey: string;
  savedAt: number;
};

function isSecret(key: string): boolean {
  return (SIGNUP_DRAFT_SECRET_FIELDS as readonly string[]).includes(key);
}

export function withoutSecrets(form: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(form).filter(([key]) => !isSecret(key)));
}

/** Saves the draft. Returns false when the browser refuses (private mode, full). */
export function saveSignupDraft(
  storage: DraftStorage,
  form: Record<string, unknown>,
  stepKey: string,
  now = Date.now(),
): boolean {
  try {
    const raw = JSON.stringify({ v: 1, savedAt: now, stepKey, form: withoutSecrets(form) });
    if (raw.length > MAX_DRAFT_BYTES) return false;
    storage.setItem(SIGNUP_DRAFT_KEY, raw);
    return true;
  } catch {
    return false;
  }
}

export function clearSignupDraft(storage: DraftStorage): void {
  try {
    storage.removeItem(SIGNUP_DRAFT_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** The saved draft, or null when there is none, it is unreadable or it expired. */
export function readSignupDraft(storage: DraftStorage, now = Date.now()): StoredSignupDraft | null {
  let raw: string | null;
  try {
    raw = storage.getItem(SIGNUP_DRAFT_KEY);
  } catch {
    return null;
  }
  if (!raw || raw.length > MAX_DRAFT_BYTES) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const savedAt = typeof parsed.savedAt === "number" ? parsed.savedAt : 0;
    const fresh = savedAt > 0 && now - savedAt <= SIGNUP_DRAFT_TTL_MS && savedAt <= now + 60_000;
    const form = parsed.form;
    if (parsed.v !== 1 || !fresh || !form || typeof form !== "object" || Array.isArray(form)) {
      clearSignupDraft(storage);
      return null;
    }
    return {
      form: form as Record<string, unknown>,
      stepKey: typeof parsed.stepKey === "string" ? parsed.stepKey : "",
      savedAt,
    };
  } catch {
    clearSignupDraft(storage);
    return null;
  }
}

/**
 * Copies saved values over the form's starting values, keeping only fields the
 * form has, with the same kind of value. Objects go through `parsers`; a field
 * that fails keeps its starting value. Secrets always stay empty.
 */
export function mergeSignupDraft<T extends Record<string, unknown>>(
  initial: T,
  saved: Record<string, unknown>,
  parsers: Partial<Record<keyof T, (value: unknown) => unknown>> = {},
): T {
  const out: Record<string, unknown> = { ...initial };
  for (const key of Object.keys(initial)) {
    if (isSecret(key) || !(key in saved)) continue;
    const value = saved[key];
    const base = initial[key];
    const parser = parsers[key as keyof T];
    if (parser) {
      const parsed = parser(value);
      if (parsed !== undefined) out[key] = parsed;
    } else if (Array.isArray(base)) {
      if (Array.isArray(value) && value.every((item) => typeof item === "string")) out[key] = value;
    } else if (base === null || base === undefined) {
      if (value === null || typeof value === "string") out[key] = value;
    } else if (typeof value === typeof base) {
      out[key] = value;
    }
  }
  return out as T;
}
