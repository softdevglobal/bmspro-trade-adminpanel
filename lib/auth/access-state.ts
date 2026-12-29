type Profile = Record<string, unknown> | undefined;

export function accountProfileAllowed(profile: Profile): boolean {
  return !profile || (profile.activationRequired !== true && profile.mustChangePassword !== true &&
    profile.emailVerificationRequired !== true && profile.disabled !== true && profile.suspended !== true &&
    profile.isActive !== false && !["inactive", "disabled", "suspended"].includes(String(profile.status ?? "")));
}

export function businessProfileAllowed(profile: Profile): boolean {
  return !!profile && profile.isActive === true && profile.disabled !== true && profile.suspended !== true &&
    !["inactive", "disabled", "pending_review", "suspended"].includes(String(profile.status ?? ""));
}

export function superAdminProfileAllowed(profile: Profile): boolean {
  return !!profile && profile.isActive === true && profile.disabled !== true && profile.suspended !== true &&
    !["inactive", "disabled", "suspended"].includes(String(profile.status ?? ""));
}

function canonicalBusinessRole(value: unknown): string | null {
  if (value === "business_owner" || value === "salon_owner") return "owner";
  if (value === "salon_staff") return "staff";
  return typeof value === "string" ? value : null;
}

/** Recheck database state for stale tokens; a missing linked tenant fails closed. */
export async function assertAccountAccess(
  claims: { role?: unknown; businessId?: unknown }, profiles: Profile[],
  loadBusiness: (businessId: string) => Promise<Profile>,
) {
  if (claims.role === "pending_owner" || profiles.some(profile => !accountProfileAllowed(profile)))
    throw new Error("Account access is unavailable.");

  const [user, customer] = profiles;
  const claimRole = canonicalBusinessRole(claims.role);
  if (["owner", "admin", "staff"].includes(claimRole ?? "")) {
    if (!user || canonicalBusinessRole(user.role) !== claimRole ||
        typeof claims.businessId !== "string" || user.businessId !== claims.businessId) {
      throw new Error("Current business membership does not match this session.");
    }
  } else if (claimRole === "customer" && !customer) {
    throw new Error("Current customer membership is unavailable.");
  }

  const ids = new Set<unknown>([claims.businessId]);
  for (const profile of profiles) { ids.add(profile?.businessId); ids.add(profile?.registeredBusinessId); }
  for (const id of ids) {
    if (id === undefined || id === null || id === "") continue;
    if (typeof id !== "string" || !/^[^/]{1,128}$/.test(id) || [".", ".."].includes(id) ||
        !businessProfileAllowed(await loadBusiness(id))) throw new Error("Business access is unavailable.");
  }
}

/** AI management tools require current profile membership, never just token claims. */
export function aiMemberProfileAllowed(actor: { businessId: string; role: string }, profile: Profile): boolean {
  const role = profile?.role === "business_owner" ? "owner" : profile?.role;
  return !!profile && accountProfileAllowed(profile) && profile.businessId === actor.businessId && role === actor.role;
}
