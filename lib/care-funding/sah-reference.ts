import type { CatalogueRow } from "@/lib/care-funding/catalogue-import";

export type SahServiceReference = {
  businessServiceId: string;
  serviceName: string;
  serviceType: string;
  businessServiceTypeId: string;
  classificationType: string;
  classification: string;
  contributionCategory: string;
  unitTypes: string[];
};

const serviceIdPattern = /^SERV-\d{4}$/i;

function clean(value: string | undefined): string {
  return (value ?? "").replace(/\r\n?/g, "\n").trim();
}

function value(row: CatalogueRow, headers: string[], header: string): string {
  const index = headers.indexOf(header);
  return index < 0 ? "" : clean(row.cells[index]);
}

function addDistinct(values: string[], candidate: string) {
  const normalized = clean(candidate);
  if (normalized && !values.some((entry) => entry.toLocaleLowerCase("en-AU") === normalized.toLocaleLowerCase("en-AU"))) {
    values.push(normalized);
  }
}

/** Rebuild coded services and their allowed units from the published eKit source rows. */
export function sahServicesFromRows(
  sheetHeaders: Record<string, string[]>,
  rows: CatalogueRow[],
): SahServiceReference[] {
  const headers = sheetHeaders["SaH Service List"] ?? [];
  if (!headers.length) return [];
  const services = new Map<string, SahServiceReference>();
  const attributesByService = new Map<string, Map<string, string[]>>();
  let currentServiceId = "";
  const context = { serviceType: "", businessServiceTypeId: "", classificationType: "", classification: "" };

  for (const row of rows.filter((entry) => entry.sheet === "SaH Service List").sort((a, b) => a.sourceRow - b.sourceRow)) {
    for (const key of ["serviceType", "businessServiceTypeId", "classificationType", "classification"] as const) {
      const header = key === "serviceType" ? "Service Type"
        : key === "businessServiceTypeId" ? "Business Service Type ID"
          : key === "classificationType" ? "Classification Type" : "Classification";
      const next = value(row, headers, header);
      if (next) context[key] = next;
    }
    const id = value(row, headers, "Business Service ID").toUpperCase();
    const name = value(row, headers, "Service");
    if (id && name && serviceIdPattern.test(id)) {
      const existing = services.get(id);
      if (existing && existing.serviceName !== name) {
        throw new Error(`The eKit gives ${id} more than one service name.`);
      }
      services.set(id, existing ?? {
        businessServiceId: id,
        serviceName: name,
        serviceType: context.serviceType,
        businessServiceTypeId: context.businessServiceTypeId,
        classificationType: context.classificationType,
        classification: context.classification,
        contributionCategory: "",
        unitTypes: [],
      });
      currentServiceId = id;
    }

    const attribute = value(row, headers, "Service Attributes");
    const attributeValue = value(row, headers, "Attribute Value");
    if (currentServiceId && attribute && attributeValue) {
      const attributes = attributesByService.get(currentServiceId) ?? new Map<string, string[]>();
      const values = attributes.get(attribute) ?? [];
      addDistinct(values, attributeValue);
      attributes.set(attribute, values);
      attributesByService.set(currentServiceId, attributes);
    }
  }

  // Some official units live in linked item sheets instead of the service row.
  const itemHeaders = sheetHeaders["Home Support Item List"] ?? [];
  currentServiceId = "";
  for (const row of rows.filter((entry) => entry.sheet === "Home Support Item List").sort((a, b) => a.sourceRow - b.sourceRow)) {
    const linkedId = value(row, itemHeaders, "Business Service ID").toUpperCase();
    if (linkedId) currentServiceId = linkedId;
    const unit = value(row, itemHeaders, "Unit Type");
    const service = services.get(currentServiceId);
    if (service && unit) addDistinct(service.unitTypes, unit);
  }

  const atHmHeaders = sheetHeaders["AT-HM Item List"] ?? [];
  currentServiceId = "";
  for (const row of rows.filter((entry) => entry.sheet === "AT-HM Item List").sort((a, b) => a.sourceRow - b.sourceRow)) {
    const linkedIds = value(row, atHmHeaders, "Service").match(/SERV-\d{4}/gi) ?? [];
    const linkedId = linkedIds[0];
    if (linkedId) currentServiceId = linkedId.toUpperCase();
    const unit = value(row, atHmHeaders, "Unit Type");
    const service = services.get(currentServiceId);
    if (service && unit) addDistinct(service.unitTypes, unit);
  }

  for (const [id, attributes] of attributesByService) {
    const service = services.get(id);
    if (!service) continue;
    service.contributionCategory = attributes.get("Participant contribution category")?.[0] ?? "";
    for (const unit of attributes.get("Unit Type") ?? []) addDistinct(service.unitTypes, unit);
  }

  return [...services.values()].sort((a, b) => a.businessServiceId.localeCompare(b.businessServiceId));
}

/** References in other official sheets must point at a service in the service list. */
export function sahRelationshipIssues(
  sheetHeaders: Record<string, string[]>,
  rows: CatalogueRow[],
): string[] {
  const issues: string[] = [];
  const serviceHeaders = sheetHeaders["SaH Service List"] ?? [];
  const ids = new Set<string>();
  for (const row of rows.filter((entry) => entry.sheet === "SaH Service List")) {
    const id = value(row, serviceHeaders, "Business Service ID").toUpperCase();
    if (!id) continue;
    if (!serviceIdPattern.test(id)) issues.push(`SaH Service List row ${row.sourceRow} has invalid Business Service ID ${id}.`);
    else if (value(row, serviceHeaders, "Service")) ids.add(id);
  }
  if (!ids.size) issues.push("SaH Service List has no coded services.");

  const checkSheetLinks = (sheet: string, header: string) => {
    const headers = sheetHeaders[sheet] ?? [];
    if (!headers.includes(header)) return;
    for (const row of rows.filter((entry) => entry.sheet === sheet)) {
      const linkedId = value(row, headers, header).toUpperCase();
      if (linkedId && serviceIdPattern.test(linkedId) && !ids.has(linkedId)) {
        issues.push(`${sheet} row ${row.sourceRow} refers to missing service ${linkedId}.`);
      }
    }
  };
  checkSheetLinks("Home Support Item List", "Business Service ID");
  checkSheetLinks("Health Professional Type", "Business Service ID");

  const atHmHeaders = sheetHeaders["AT-HM Item List"] ?? [];
  if (atHmHeaders.includes("Service")) {
    for (const row of rows.filter((entry) => entry.sheet === "AT-HM Item List")) {
      for (const id of value(row, atHmHeaders, "Service").match(/SERV-\d{4}/gi) ?? []) {
        if (!ids.has(id.toUpperCase())) issues.push(`AT-HM Item List row ${row.sourceRow} refers to missing service ${id}.`);
      }
    }
  }
  return [...new Set(issues)];
}
