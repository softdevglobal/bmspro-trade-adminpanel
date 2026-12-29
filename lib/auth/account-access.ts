import "server-only";

import { adminAuth, adminDb } from "@/lib/firebase/admin";
import { assertAccountAccess, superAdminProfileAllowed } from "./access-state";
import { countReads } from "@/lib/server-timing";

/** Every tenant/customer API must use this verifier, including custom guards. */
export async function verifyAccountIdToken(token: string) {
  return (await verifyAccountWithBusiness(token)).decoded;
}

/** The same checks, also handing back the business record read for them, so callers need not read it again. */
export async function verifyAccountWithBusiness(token: string) {
  const decoded = await adminAuth.verifyIdToken(token, true);
  const loadBusiness = (businessId: string) => adminDb.collection("businesses").doc(businessId).get();
  // The business named in the token is checked in every case below, so read it alongside the profiles.
  const claimed = typeof decoded.businessId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(decoded.businessId)
    ? decoded.businessId : null;
  const [user, customer, claimedBusiness] = await Promise.all([
    adminDb.collection("users").doc(decoded.uid).get(),
    adminDb.collection("customers").doc(decoded.uid).get(),
    claimed ? loadBusiness(claimed) : null,
  ]);
  countReads(claimed ? 3 : 2);
  await assertAccountAccess({ role: decoded.role, businessId: decoded.businessId }, [user.data(), customer.data()], async businessId => {
    if (claimedBusiness && businessId === claimed) return claimedBusiness.data();
    countReads(1);
    return (await loadBusiness(businessId)).data();
  });
  if (decoded.superAdmin === true || decoded.role === "super_admin") {
    countReads(1);
    const superAdmin = await adminDb.collection("super_admins").doc(decoded.uid).get();
    if (!superAdminProfileAllowed(superAdmin.data())) throw new Error("Super-admin access is unavailable.");
  }
  return { decoded, business: claimedBusiness };
}
