/**
 * C05 Support at Home display taxonomy from the R01 developer handover.
 *
 * These names describe the service list only. They are not eKit item codes,
 * billing identifiers, or proof that a service is claimable. Government
 * exports remain blocked until official eKit reference data is imported and
 * independently approved.
 */

export type SahServiceType = {
  id: string;
  label: string;
  services: readonly string[];
};

export type SahContributionCategory = {
  id: "clinical" | "independence" | "everyday_living";
  label: string;
  serviceTypes: readonly SahServiceType[];
};

export const SAH_SERVICE_LIST_SOURCE =
  "https://www.health.gov.au/resources/publications/support-at-home-service-list";
export const SAH_EKIT_SOURCE_PAGE =
  "https://www.servicesaustralia.gov.au/support-home-invoicing-and-home-care-account-adjustments?context=20";

export const SAH_SERVICE_LIST_PUBLICATION_DATE = "2026-09-24";
export const SAH_EKIT_V1_4_EFFECTIVE_FROM = "2026-10-01";
export const SAH_EKIT_V1_4_ARCHIVE_SHA256 = "8392561353727d62dd76267a74a1406bd8d884423046d428724fdede7eadb3b6";
export const SAH_EKIT_V1_4_WORKBOOK_SHA256 = "8845f09313cb7205ac9304d2f7bd6dc6d4f57ad0a74ed7280b3470f12052b47f";
export const SAH_EKIT_V1_4_SCHEMA_VERSION = "support-at-home-ekit.v1.4";
export const SAH_EKIT_V1_4_SHEET_COUNTS: Record<string, number> = {
  "Claim Validation Data": 57,
  "SaH Service List": 192,
  "Home Support Item List": 14,
  "AT-HM Item List": 415,
  "Wraparound List": 10,
  "Health Professional Type": 16,
};
export const SAH_EKIT_V1_4_ROW_COUNT = Object.values(SAH_EKIT_V1_4_SHEET_COUNTS).reduce((sum, count) => sum + count, 0);

export const SAH_TAXONOMY: readonly SahContributionCategory[] = [
  {
    id: "clinical",
    label: "Clinical supports",
    serviceTypes: [
      {
        id: "nursing",
        label: "Nursing care",
        services: ["Registered nurse", "Enrolled nurse", "Nursing assistant", "Nursing care consumables"],
      },
      {
        id: "allied-health-other-therapies",
        label: "Allied health and other therapeutic services",
        services: [
          "Aboriginal and Torres Strait Islander health practitioner",
          "Aboriginal and Torres Strait Islander health worker",
          "Allied health assistant",
          "Counsellor or psychotherapist",
          "Dietitian or nutritionist",
          "Exercise physiologist",
          "Music therapist",
          "Occupational therapist",
          "Physiotherapist",
          "Podiatrist",
          "Psychologist",
          "Social worker",
          "Speech pathologist",
        ],
      },
      {
        id: "personal-care",
        label: "Personal care",
        services: [
          "Assistance with self-care and activities of daily living",
          "Assistance with the self-administration of medication",
          "Continence management (non-clinical)",
        ],
      },
      {
        id: "nutrition",
        label: "Nutrition",
        services: ["Prescribed nutrition"],
      },
      {
        id: "care-management",
        label: "Care management",
        services: ["Home support care management"],
      },
      {
        id: "restorative-care-management",
        label: "Restorative care management",
        services: ["Home support restorative care management"],
      },
    ],
  },
  {
    id: "independence",
    label: "Independence",
    serviceTypes: [
      {
        id: "social-community",
        label: "Social support and community engagement",
        services: [
          "Group social support",
          "Individual social support",
          "Accompanied activities",
          "Cultural support",
          "Digital education and support",
          "Assistance to maintain personal affairs",
          "Expenses to maintain personal affairs",
        ],
      },
      {
        id: "independent-living-therapies",
        label: "Therapeutic services for independent living",
        services: [
          "Acupuncturist",
          "Chiropractor",
          "Diversional therapist",
          "Remedial massage therapist",
          "Art therapist",
          "Osteopath",
        ],
      },
      {
        id: "respite",
        label: "Respite",
        services: ["Respite care"],
      },
      {
        id: "transport",
        label: "Transport",
        services: ["Direct transport (driver and car provided)", "Indirect transport (taxi or rideshare service vouchers)"],
      },
      {
        id: "assistive-technology-home-modifications",
        label: "Assistive technology and home modifications",
        services: ["Assistive technology", "Home modifications"],
      },
    ],
  },
  {
    id: "everyday_living",
    label: "Everyday living",
    serviceTypes: [
      {
        id: "domestic-assistance",
        label: "Domestic assistance",
        services: ["General house cleaning", "Laundry services", "Shopping assistance"],
      },
      {
        id: "maintenance",
        label: "Home maintenance and repairs",
        services: ["Gardening", "Assistance with home maintenance and repairs", "Expenses for home maintenance and repairs"],
      },
      {
        id: "meals",
        label: "Meals",
        services: ["Meal preparation", "Meal delivery"],
      },
    ],
  },
] as const;

export const SAH_TAXONOMY_COUNTS = SAH_TAXONOMY.reduce(
  (counts, category) => ({
    categories: counts.categories + 1,
    serviceTypes: counts.serviceTypes + category.serviceTypes.length,
    services: counts.services + category.serviceTypes.reduce((sum, type) => sum + type.services.length, 0),
  }),
  { categories: 0, serviceTypes: 0, services: 0 },
);
