type Profile = Record<string, unknown> | undefined;
const memberRole = (value: unknown) => value === "business_owner" ? "owner" : value;

/** Resolve tenant and role from the current user record, never from stale claims. */
export function currentBusinessMember(claims: {role?: unknown; businessId?: unknown}, profile: Profile):
  {businessId: string; role: "owner" | "admin" | "staff"} | null {
  if (!profile || !accountProfileAllowed(profile)) return null;
  const role = memberRole(profile.role);
  const businessId = profile.businessId;
  if ((role !== "owner" && role !== "admin" && role !== "staff") ||
      typeof businessId !== "string" || !/^[^/]{1,128}$/.test(businessId) || [".", ".."].includes(businessId) ||
      (claims.role != null && memberRole(claims.role) !== role) ||
      (claims.businessId != null && claims.businessId !== businessId)) return null;
  return {businessId,role};
}

export function accountProfileAllowed(profile: Profile): boolean {
  return !profile || (profile.activationRequired !== true && profile.mustChangePassword !== true &&
    profile.emailVerificationRequired !== true && profile.disabled !== true && profile.suspended !== true &&
    profile.isActive !== false && !["inactive", "disabled", "suspended"].includes(String(profile.status ?? "")));
}

export function businessProfileAllowed(profile: Profile): boolean {
  return !!profile && profile.isActive !== false && profile.disabled !== true && profile.suspended !== true &&
    !["inactive", "disabled", "suspended"].includes(String(profile.status ?? ""));
}

/** Recheck database state for stale tokens; a missing linked tenant fails closed. */
export async function assertAccountAccess(
  claims: { role?: unknown; businessId?: unknown }, profiles: Profile[],
  loadBusiness: (businessId: string) => Promise<Profile>,
) {
  if (claims.role === "pending_owner" || profiles.some(profile => !accountProfileAllowed(profile)))
    throw new Error("Account access is unavailable.");
  if (["owner", "business_owner", "admin", "staff"].includes(String(claims.role ?? "")) &&
      !currentBusinessMember(claims, profiles[0])) throw new Error("Current business membership is unavailable.");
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
