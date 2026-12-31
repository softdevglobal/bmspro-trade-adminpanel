import {
  NDIS_CATALOGUE_REVIEW_DATE,
  NDIS_CATALOGUE_VERSION,
  NDIS_GROUPS,
  NDIS_PLAN_MANAGEMENT_SOURCE_URL,
  NDIS_REGISTRATION_GROUPS_SOURCE_URL,
  NDIS_RELEASE_STATE_LABELS,
} from "@/lib/ndis/catalogue";
import { PLAN_MANAGEMENT_DISPOSITIONS } from "@/lib/ndis/status";
import {
  groupCoverageNote,
  groupItemCount,
  type NdisItemCoverage,
} from "@/lib/care-funding/catalogue-versions";
import {
  NDIS_GROUP_HOLDING_LABELS,
  NDIS_GROUP_HOLDINGS,
  NDIS_HELP_NOTE_MAX,
  NDIS_REGISTRATION_STATUS_LABELS,
  NDIS_REGISTRATION_STATUSES,
  NDIS_SERVICES_NOTE_MAX,
} from "@/lib/ndis/types";

/**
 * The public catalogue answer: whether NDIS setup is on, and every group
 * with the wording the web picker uses, so the mobile app shows the same
 * catalogue without keeping its own copy. Commission and national catalogue
 * data only (including item coverage per group), nothing about any business.
 */
export function ndisCataloguePayload(enabled: boolean, coverage: NdisItemCoverage | null = null) {
  return {
    ok: true as const,
    enabled,
    catalogueVersion: NDIS_CATALOGUE_VERSION,
    reviewDate: NDIS_CATALOGUE_REVIEW_DATE,
    sourceUrl: NDIS_REGISTRATION_GROUPS_SOURCE_URL,
    planManagementSourceUrl: NDIS_PLAN_MANAGEMENT_SOURCE_URL,
    groupCount: NDIS_GROUPS.length,
    /** The published NDIS support catalogue the item counts come from; null when none is published. */
    itemCatalogue: coverage
      ? { label: coverage.label, effectiveFrom: coverage.effectiveFrom, effectiveTo: coverage.effectiveTo }
      : null,
    groups: NDIS_GROUPS.map((group) => ({
      code: group.code,
      label: group.label,
      commonLabel: group.commonLabel,
      example: group.example,
      module: group.module,
      boundary: group.boundary,
      validateWorkflow: group.validateWorkflow,
      /** Items in the published catalogue: null when none is published, 0 when the group has none. */
      catalogueItems: groupItemCount(coverage, group.code),
      coverageNote: groupCoverageNote(coverage, group.code),
      releaseState: group.releaseState,
      releaseStateLabel: NDIS_RELEASE_STATE_LABELS[group.releaseState],
      sourceUrl: group.sourceUrl,
    })),
    registrationStatuses: NDIS_REGISTRATION_STATUSES.map((value) => ({
      value,
      label: NDIS_REGISTRATION_STATUS_LABELS[value],
    })),
    holdings: NDIS_GROUP_HOLDINGS.map((value) => ({ value, label: NDIS_GROUP_HOLDING_LABELS[value] })),
    planManagementDispositions: PLAN_MANAGEMENT_DISPOSITIONS,
    limits: { servicesNote: NDIS_SERVICES_NOTE_MAX, helpNote: NDIS_HELP_NOTE_MAX },
  };
}
