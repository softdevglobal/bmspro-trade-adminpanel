/** Businesses that may use Stripe test payments on the live site: AI_SANDBOX_BUSINESS_IDS, comma separated.
 * Test cards are free, so an empty or missing setting means nobody. */
export function sandboxBusinessListed(businessId: string): boolean {
  return (process.env.AI_SANDBOX_BUSINESS_IDS ?? "").split(",").map(id => id.trim()).filter(Boolean).includes(businessId);
}

/** Local development counts every test payment; the live site only those of listed businesses. */
export function testPaymentsCount(businessId: string): boolean {
  return process.env.NODE_ENV !== "production" || sandboxBusinessListed(businessId);
}
