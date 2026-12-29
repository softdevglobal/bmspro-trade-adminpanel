import "server-only";

import { adminAuth, adminDb } from "@/lib/firebase/admin";
import { assertAccountAccess, superAdminProfileAllowed } from "./access-state";

/** Every tenant/customer API must use this verifier, including custom guards. */
export async function verifyAccountIdToken(token: string) {
  const decoded = await adminAuth.verifyIdToken(token, true);
  const [user, customer] = await Promise.all([
    adminDb.collection("users").doc(decoded.uid).get(),
    adminDb.collection("customers").doc(decoded.uid).get(),
  ]);
  await assertAccountAccess({ role: decoded.role, businessId: decoded.businessId }, [user.data(), customer.data()], async businessId =>
    (await adminDb.collection("businesses").doc(businessId).get()).data());
  if (decoded.superAdmin === true || decoded.role === "super_admin") {
    const superAdmin = await adminDb.collection("super_admins").doc(decoded.uid).get();
    if (!superAdminProfileAllowed(superAdmin.data())) throw new Error("Super-admin access is unavailable.");
  }
  return decoded;
}
