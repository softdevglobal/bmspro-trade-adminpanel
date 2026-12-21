export type SoftwareUpgrade = {
  planId: string; name: string; priceLabel: string; staff: number;
  subscriptionId: string; status: string; periodStart: number; periodEnd: number;
};

/** A paid software tier replaces the bundled seat allowance; seats never add. */
export function activeSoftwareUpgrade(data: Record<string, unknown>, now = Date.now()): SoftwareUpgrade | null {
  const value = data.softwareUpgrade as SoftwareUpgrade | undefined;
  return value && typeof value.planId === "string" && Number.isFinite(value.staff) &&
    Number.isFinite(value.periodStart) && value.periodStart <= now && value.periodEnd > now ? value : null;
}

export function softwareUpgradeStaff(base: number, upgrade: SoftwareUpgrade | null): number {
  if (!upgrade) return base;
  return base < 0 || upgrade.staff < 0 ? -1 : Math.max(base, upgrade.staff);
}
