/**
 * Versioned NDIS registration group catalogue used at signup and in NDIS setup.
 *
 * Source of truth is the NDIS Commission registration groups table. Labels here
 * are shortened, owner-facing wording from the R04 developer handoff (sections
 * 13–16). Selecting a group is a setup preference only: it never proves
 * registration, grants permissions, enables restricted work or charges anyone.
 *
 * Release state decides how far a group can progress in the product today:
 * - pilot: can become Active once linked, entitled and scope-reviewed (0120).
 * - planned: selectable; workflow not released yet, stays in Pending review.
 * - specialised_review: needs product, compliance (and clinical) review first.
 * - gated: SIL needs its own gate for support plans, handover and backup staffing.
 * - individual_review: 0127 plan management is routed to a person, never auto-activated.
 *
 * Review the catalogue on a date instead of hard-coding today's count forever.
 */

export const NDIS_CATALOGUE_VERSION = "2026-12-31.r01";
export const NDIS_CATALOGUE_REVIEW_DATE = "2026-12-31";
export const NDIS_REGISTRATION_GROUPS_SOURCE_URL =
  "https://www.ndiscommission.gov.au/provider-registration/apply-registration/registration-groups-or-classes-support";
export const NDIS_PLAN_MANAGEMENT_SOURCE_URL =
  "https://www.ndiscommission.gov.au/provider-registration/about-registration/changes-registration-plan-management-services";

export const NDIS_RELEASE_STATES = [
  "pilot",
  "planned",
  "specialised_review",
  "gated",
  "individual_review",
] as const;
export type NdisReleaseState = (typeof NDIS_RELEASE_STATES)[number];

export type NdisAuditPathway = "verification" | "certification";

export type NdisCatalogueGroup = {
  /** Four-digit Commission registration group code, e.g. "0120". */
  code: string;
  /** Owner-facing signup label. */
  label: string;
  /** Short everyday name owners search for. */
  commonLabel: string;
  /** One plain-language example of the work. */
  example: string;
  /** Proposed operational module and evidence. */
  module: string;
  /** Additional control or boundary that always applies. */
  boundary: string;
  /**
   * What must be validated before this group's workflow can be released
   * (upgrade R01 pages 6–7). Checked in the scope review; never assumed.
   */
  validateWorkflow: string;
  /** Usual audit pathway. Shown for information only. */
  pathway: NdisAuditPathway;
  releaseState: NdisReleaseState;
  /** Module keys the activation engine maps this group to. */
  moduleKeys: readonly string[];
  sourceUrl: string;
};

const CERTIFICATION = new Set([
  "0102", "0104", "0106", "0107", "0110", "0115", "0117", "0118",
  "0125", "0131", "0132", "0133", "0136", "0137", "0138",
]);

const SPECIALISED = new Set([
  "0104", "0110", "0114", "0118", "0128", "0131", "0132", "0137",
]);

type Row = [
  code: string,
  label: string,
  commonLabel: string,
  example: string,
  module: string,
  boundary: string,
  moduleKeys: readonly string[],
];

const ROWS: readonly Row[] = [
  ["0101", "Accommodation and tenancy assistance", "Housing access",
    "Helping someone find a rental or keep their tenancy.",
    "Tenancy goals, housing referrals and support visits",
    "Keep tenancy support separate from housing allocation and SDA.",
    ["support_plan", "referrals", "visit_record"]],
  ["0102", "Employment or higher education access", "Employment access",
    "Supporting a person to apply for work or start a course.",
    "Employment or study goals, placements and progress reviews",
    "Record participant consent for employer contact.",
    ["support_plan", "consent", "progress_review"]],
  ["0103", "Assistive products for personal care and safety", "Personal care aids",
    "Supplying and fitting shower chairs or personal alarms.",
    "Product suitability, supply, handover and servicing",
    "Record a qualified assessment or recommendation where applicable.",
    ["equipment_supply", "handover"]],
  ["0104", "High intensity daily personal activities", "High intensity care",
    "Complex daily care such as catheter or ventilator support.",
    "High-intensity support plan, worker competency and exception escalation",
    "Participant-specific plan and specialist sign-off; medication only if separately authorised.",
    ["support_plan", "worker_competency", "exception_escalation"]],
  ["0105", "Personal mobility equipment", "Mobility equipment",
    "Supplying, fitting and maintaining a wheelchair.",
    "Assessment reference, fitting, handover and maintenance",
    "Do not infer suitability from delivery.",
    ["equipment_supply", "handover", "maintenance"]],
  ["0106", "Life stages, transitions and supports", "Life transitions / coordination",
    "Coordinating supports when someone leaves school or hospital.",
    "Transitions, referrals, goals and coordination actions",
    "Separate coordination from financial or clinical authority.",
    ["coordination", "referrals", "support_plan"]],
  ["0107", "Daily personal activities", "Personal care",
    "Help with showering, dressing or getting ready for the day.",
    "Personal support plan, visit checklist and care notes",
    "Medication, feeding or other sensitive tasks require separate controls.",
    ["support_plan", "visit_checklist", "care_notes"]],
  ["0108", "Travel and transport assistance", "Transport",
    "Driving a participant to appointments or activities.",
    "Participant transport needs, driver/vehicle records and trip exceptions",
    "Track consent, trip evidence and missed pickups.",
    ["trip_record", "vehicle_record", "exceptions"]],
  ["0109", "Vehicle modifications", "Vehicle modifications",
    "Installing a hoist or hand controls in a car.",
    "Requirements, approvals, installation and handover",
    "Store qualified installer and verification records where applicable.",
    ["installation", "approvals", "handover"]],
  ["0110", "Specialist behaviour support", "Behaviour support",
    "Developing and reviewing behaviour support plans.",
    "Restricted plan review, approval history and incident links",
    "No auto-authorisation or instruction to use restrictive practices.",
    ["restricted_plan", "approval_history", "incident_links"]],
  ["0111", "Home modifications", "Home modifications",
    "Installing grab rails or a ramp at a participant's home.",
    "Assessment, scope, changes, installation and handover",
    "Attach approvals and qualified-trade evidence where applicable.",
    ["installation", "approvals", "handover"]],
  ["0112", "Assistive equipment for recreation", "Recreation equipment",
    "Supplying an adapted bike or sports wheelchair.",
    "Suitability, equipment delivery, handover and follow-up",
    "Record safe-use plan and training if applicable.",
    ["equipment_supply", "handover", "follow_up"]],
  ["0113", "Vision equipment", "Vision equipment",
    "Supplying a magnifier or screen reader device.",
    "Equipment order, fitting, handover and maintenance",
    "Protect assessments and preserve service/supply distinction.",
    ["equipment_supply", "handover", "maintenance"]],
  ["0114", "Community nursing care", "Community nursing",
    "A registered nurse providing wound care at home.",
    "Restricted nursing plans, signed clinical entries and escalation",
    "Verify practitioner role and authority; medication separately gated.",
    ["clinical_plan", "signed_entries", "exception_escalation"]],
  ["0115", "Daily life tasks in group or shared living", "Group / shared living daily tasks",
    "Daily support for residents of a shared home.",
    "Shared-living roster, individual support and handover",
    "Check SIL transition and current registration scope separately.",
    ["roster", "support_plan", "handover"]],
  ["0116", "Innovative community participation", "Innovative participation",
    "A new program helping people join community activities.",
    "Activity plan, attendance, outcomes and follow-up",
    "Track individual goals and exceptions.",
    ["activity_plan", "attendance", "outcomes"]],
  ["0117", "Development of daily living and life skills", "Life skills",
    "Teaching cooking, budgeting or travel skills.",
    "Skills goals, sessions and progress reviews",
    "Record outcomes against agreed individual goals.",
    ["skills_goals", "session_record", "progress_review"]],
  ["0118", "Early childhood supports", "Early childhood",
    "Supporting families of young children with developmental delay.",
    "Family goals, sessions and review coordination",
    "Guardianship, child safeguarding and role-scoped access.",
    ["family_goals", "session_record", "review_coordination"]],
  ["0119", "Specialised hearing services", "Specialist hearing",
    "Specialist hearing assessment and follow-up.",
    "Referral, professional assessment reference and follow-up",
    "Check practitioner scope; not a hearing equipment-only workflow.",
    ["referrals", "assessment_reference", "follow_up"]],
  ["0120", "Household tasks", "Household tasks",
    "Regular cleaning, laundry or yard upkeep at a participant's home.",
    "Cleaning and other agreed household visit checklists and sign-off",
    "0120 pilot; ordinary cleaning in the same tenant never transfers.",
    ["visit_checklist", "supervisor_signoff", "missed_visit_follow_up"]],
  ["0121", "Interpreting and translation", "Translation",
    "Interpreting at a participant's planning meeting.",
    "Language access request, session and completion",
    "Least disclosure of sensitive material; track interpreter credentials.",
    ["session_record", "credentials"]],
  ["0122", "Hearing equipment", "Hearing equipment",
    "Supplying and fitting hearing aids.",
    "Device supply, fitting, training and follow-up",
    "No automatic clinical assessment permission.",
    ["equipment_supply", "training", "follow_up"]],
  ["0123", "Assistive products for household tasks", "Household aids",
    "Supplying easy-grip kitchen tools or a perching stool.",
    "Equipment selection, delivery and upkeep",
    "Distinguish equipment supply from a 0120 service visit.",
    ["equipment_supply", "maintenance"]],
  ["0124", "Communication and information equipment", "Communication equipment",
    "Supplying a speech-generating tablet.",
    "Communication device handover, training and review",
    "Protect communication preferences and information access.",
    ["equipment_supply", "training", "review"]],
  ["0125", "Community, social and civic participation", "Community participation",
    "Supporting someone to attend a club or volunteer.",
    "Activity support planning, attendance and exceptions",
    "Apply participant safeguards and transport rules where relevant.",
    ["activity_plan", "attendance", "exceptions"]],
  ["0126", "Exercise physiology and personal training", "Exercise / personal training",
    "Running a supervised exercise program.",
    "Program plan, sessions, check-ins and progress",
    "Distinguish services and verified credentials; no AI prescriptions.",
    ["program_plan", "session_record", "credentials"]],
  ["0127", "Plan management", "Plan management",
    "Paying provider invoices from a participant's NDIS plan.",
    "Restricted budgets, invoice matching, exceptions and approvals",
    "Individual review; distinguish addition from existing re-registration.",
    ["restricted_budget", "invoice_matching", "approvals"]],
  ["0128", "Therapeutic supports", "Therapy",
    "Occupational therapy or speech pathology sessions.",
    "Restricted clinician plans, notes and review outcomes",
    "Verify profession and scope; no implied prescribing authority.",
    ["clinical_plan", "clinical_notes", "review"]],
  ["0129", "Specialised driver training", "Driver training",
    "Driving lessons in a modified vehicle.",
    "Training plan, instructor checks and session notes",
    "Verify relevant instructor, vehicle and safety controls.",
    ["training_plan", "credentials", "session_record"]],
  ["0130", "Assistance animals", "Assistance animals",
    "Training and placing an assistance dog.",
    "Matching, training, handover and follow-up",
    "Maintain animal suitability and welfare evidence where applicable.",
    ["matching", "training", "follow_up"]],
  ["0131", "Specialist disability accommodation", "Specialist accommodation",
    "Owning or managing an enrolled SDA dwelling.",
    "Dwelling records, accessible features, agreements and property incidents",
    "Keep housing decisions and supports distinct; do not infer SIL from SDA.",
    ["dwelling_record", "agreements", "property_incidents"]],
  ["0132", "Specialist support coordination", "Specialist coordination",
    "Coordinating supports for someone with complex needs.",
    "Complex coordination, risk, case actions and conflicts",
    "Review access and protect sensitive case notes.",
    ["coordination", "risk", "case_actions"]],
  ["0133", "Specialised supported employment", "Supported employment",
    "Supported work in a social enterprise.",
    "Placement, supported work, training and outcomes",
    "Record safeguards and separate worker and participant records.",
    ["placement", "training", "outcomes"]],
  ["0134", "Hearing services", "Hearing services",
    "Hearing rehabilitation and ongoing hearing care.",
    "Professional referral, assessment reference and continuity",
    "Check professional scope; distinguish 0119 and equipment 0122.",
    ["referrals", "assessment_reference", "continuity"]],
  ["0135", "Customised prosthetics", "Prosthetics",
    "Fitting and repairing a custom prosthetic limb.",
    "Assessment reference, fitting, approval, handover and repairs",
    "Store qualified professional sign-off; no automatic suitability decision.",
    ["assessment_reference", "fitting", "repairs"]],
  ["0136", "Group and centre-based activities", "Group activities",
    "Running group art or social sessions at a centre.",
    "Sessions, participant attendance, staffing and incident links",
    "Keep individual records separated and record planned adjustments.",
    ["session_record", "attendance", "incident_links"]],
  ["0137", "NDIS digital platform service", "NDIS digital platforms",
    "Running an online platform that matches participants with workers.",
    "Seller/provider verification, marketplace complaints, incidents and audit",
    "Use specific platform rules; selecting this label does not make Trade a marketplace.",
    ["platform_verification", "complaints", "incidents"]],
  ["0138", "Supported independent living (SIL)", "Supported independent living (SIL)",
    "24/7 rostered support for people living in a shared home.",
    "Individual support, overnight roster, handover and backup coverage",
    "Separate 0115 transition review; medication only if specifically approved.",
    ["support_plan", "overnight_roster", "handover", "backup_coverage"]],
];

/**
 * Workflow to validate before release, from the NDIS + Support at Home
 * upgrade R01 (pages 6–7). Selecting a group never validates it.
 */
const VALIDATE_WORKFLOW: Readonly<Record<string, string>> = {
  "0101": "Housing support plan; no assumed eligibility",
  "0102": "Goals and session outcomes",
  "0103": "Approved item and supply evidence",
  "0104": "Clinical plan, competence, escalation",
  "0105": "Specification/approval and delivery",
  "0106": "Coordination and goal plan",
  "0107": "Personal care and signed delivery",
  "0108": "Journey and eligible units",
  "0109": "Approved quote and milestones",
  "0110": "Practitioner authority, plan, safeguards",
  "0111": "Assessment, approvals, milestones",
  "0112": "Approved item and evidence",
  "0113": "Approved item and evidence",
  "0114": "Nursing plan, RN/EN scope, signed chart",
  "0115": "Specific living arrangement and scope",
  "0116": "Goals, activity and review",
  "0117": "Skills plan and measured progress",
  "0118": "Specialist scope and safeguarding",
  "0119": "Professional scope and assessment",
  "0120": "Existing pilot; recurring visit/evidence",
  "0121": "Language, session, consent",
  "0122": "Approved item and receipt",
  "0123": "Approved supply and receipt",
  "0124": "Approved device/setup",
  "0125": "Activity goals and attendance",
  "0126": "Professional scope/session",
  "0127": "Individual review; separately regulated",
  "0128": "Clinician plan and outcomes",
  "0129": "Assessor competence and activity",
  "0130": "Eligibility, training/supply",
  "0131": "Dwelling enrolment, tenancy, pricing",
  "0132": "Restricted scope, referrals and goals",
  "0133": "Activity and work outcomes",
  "0134": "Professional scope/session",
  "0135": "Approved device, quote, delivery",
  "0136": "Separate per-person evidence",
  "0137": "Separate registration/security gate",
  "0138": "Dedicated roster, continuity and care",
};

function releaseStateFor(code: string): NdisReleaseState {
  if (code === "0120") return "pilot";
  if (code === "0127") return "individual_review";
  if (code === "0138") return "gated";
  if (SPECIALISED.has(code)) return "specialised_review";
  return "planned";
}

export const NDIS_GROUPS: readonly NdisCatalogueGroup[] = ROWS.map(
  ([code, label, commonLabel, example, module, boundary, moduleKeys]) => ({
    code,
    label,
    commonLabel,
    example,
    module,
    boundary,
    validateWorkflow: VALIDATE_WORKFLOW[code] ?? "",
    pathway: CERTIFICATION.has(code) ? "certification" : "verification",
    releaseState: releaseStateFor(code),
    moduleKeys,
    sourceUrl:
      code === "0127"
        ? NDIS_PLAN_MANAGEMENT_SOURCE_URL
        : NDIS_REGISTRATION_GROUPS_SOURCE_URL,
  }),
);

const BY_CODE = new Map(NDIS_GROUPS.map((group) => [group.code, group]));

export function getNdisGroup(code: string): NdisCatalogueGroup | null {
  return BY_CODE.get(code) ?? null;
}

export function isNdisGroupCode(code: unknown): code is string {
  return typeof code === "string" && BY_CODE.has(code);
}

/** Case-insensitive search across code, label, common label and example. */
export function searchNdisGroups(query: string): NdisCatalogueGroup[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...NDIS_GROUPS];
  const digits = needle.replace(/\D/g, "");
  return NDIS_GROUPS.filter((group) => {
    if (digits.length >= 2 && group.code.includes(digits)) return true;
    return [group.label, group.commonLabel, group.example]
      .join(" ")
      .toLowerCase()
      .includes(needle);
  });
}

export const NDIS_RELEASE_STATE_LABELS: Record<NdisReleaseState, string> = {
  pilot: "Pilot workflow",
  planned: "Workflow planned",
  specialised_review: "Specialised review",
  gated: "Separate SIL gate",
  individual_review: "Individual review",
};
