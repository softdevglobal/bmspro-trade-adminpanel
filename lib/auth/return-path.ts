/**
 * The `next` page to open after sign-in, taken from a login URL's query, such
 * as `/login?next=/dashboard/subscription`. Only dashboard paths qualify, so
 * the parameter can never send someone to another site.
 */
export function loginReturnPath(search: string): string | null {
  let value: string | null;
  try {
    value = new URLSearchParams(search).get("next");
  } catch {
    return null;
  }
  if (!value || value.length > 120) return null;
  return /^\/dashboard(?:\/[a-z0-9-]+)*$/.test(value) ? value : null;
}
