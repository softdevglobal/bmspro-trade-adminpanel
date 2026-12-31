"use client";

import {
  NDIS_GROUPS,
  NDIS_RELEASE_STATE_LABELS,
  NDIS_REGISTRATION_GROUPS_SOURCE_URL,
  searchNdisGroups,
  type NdisCatalogueGroup,
} from "@/lib/ndis/catalogue";
import { planManagementDisposition } from "@/lib/ndis/status";
import { groupCoverageNote, groupItemCount, type NdisItemCoverage } from "@/lib/care-funding/catalogue-versions";
import {
  NDIS_GROUP_HOLDINGS,
  NDIS_GROUP_HOLDING_LABELS,
  NDIS_HELP_NOTE_MAX,
  NDIS_REGISTRATION_STATUSES,
  NDIS_REGISTRATION_STATUS_LABELS,
  NDIS_SERVICES_NOTE_MAX,
  defaultHoldingFor,
  type NdisGroupHolding,
  type NdisRegistrationStatus,
  type NdisServicesInput,
} from "@/lib/ndis/types";
import { useId, useMemo, useState } from "react";

type Props = {
  value: NdisServicesInput;
  onChange: (next: NdisServicesInput) => void;
  /** signup: choose groups only. setup: also confirm the services actually delivered. */
  mode: "signup" | "setup";
  disabled?: boolean;
  /** Items per group in the published NDIS support catalogue; null or missing when none is published. */
  coverage?: NdisItemCoverage | null;
};

const RELEASE_TONE: Record<NdisCatalogueGroup["releaseState"], string> = {
  pilot: "bg-primary-fixed text-primary",
  planned: "bg-surface-container text-on-surface-variant",
  specialised_review: "bg-amber-50 text-amber-900",
  gated: "bg-amber-50 text-amber-900",
  individual_review: "bg-amber-50 text-amber-900",
};

export function NdisGroupPicker({ value, onChange, mode, disabled = false, coverage = null }: Props) {
  const [query, setQuery] = useState("");
  const [onlySelected, setOnlySelected] = useState(false);
  const searchId = useId();
  const selected = useMemo(
    () => new Map(value.selections.map((row) => [row.code, row])),
    [value.selections],
  );
  const showSelectedOnly = onlySelected && selected.size > 0;
  const results = useMemo(() => {
    const matches = searchNdisGroups(query);
    return showSelectedOnly ? matches.filter((group) => selected.has(group.code)) : matches;
  }, [query, showSelectedOnly, selected]);

  function setStatus(status: NdisRegistrationStatus) {
    onChange({
      ...value,
      registrationStatus: status,
      // Fill the default position only where the owner has not chosen one.
      selections: value.selections.map((row) =>
        row.holding === defaultHoldingFor(value.registrationStatus)
          ? { ...row, holding: defaultHoldingFor(status) }
          : row,
      ),
    });
  }

  function toggle(code: string) {
    if (selected.has(code)) {
      onChange({ ...value, selections: value.selections.filter((row) => row.code !== code) });
      return;
    }
    onChange({
      ...value,
      selections: [
        ...value.selections,
        {
          code,
          holding: defaultHoldingFor(value.registrationStatus),
          servicesConfirmed: false,
          servicesNote: "",
        },
      ].sort((a, b) => a.code.localeCompare(b.code)),
    });
  }

  function patch(code: string, next: Partial<NdisServicesInput["selections"][number]>) {
    onChange({
      ...value,
      selections: value.selections.map((row) => (row.code === code ? { ...row, ...next } : row)),
    });
  }

  return (
    <div className="flex flex-col gap-5">
      <fieldset className="flex flex-col gap-2" disabled={disabled}>
        <legend className="mb-1 font-body text-[13px] font-semibold text-on-surface">
          Where are you with NDIS registration?
        </legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {NDIS_REGISTRATION_STATUSES.map((status) => {
            const active = value.registrationStatus === status;
            return (
              <label
                key={status}
                className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 font-body text-[13px] transition-colors ${
                  active
                    ? "border-primary bg-primary-fixed/50 text-on-surface"
                    : "border-outline-variant bg-surface-container-lowest text-on-surface-variant hover:border-primary/40"
                }`}
              >
                <input
                  type="radio"
                  name="ndis-registration-status"
                  className="accent-primary"
                  checked={active}
                  onChange={() => setStatus(status)}
                />
                {NDIS_REGISTRATION_STATUS_LABELS[status]}
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <label htmlFor={searchId} className="font-body text-[13px] font-semibold text-on-surface">
            Which NDIS services do you provide or plan to provide?
          </label>
          <span className="flex items-center gap-3 font-body text-[12px] font-semibold">
            <span className="text-primary" aria-live="polite">
              {value.selections.length} of {NDIS_GROUPS.length} selected
            </span>
            {value.selections.length > 0 ? (
              <button
                type="button"
                disabled={disabled}
                aria-pressed={showSelectedOnly}
                onClick={() => setOnlySelected((current) => !current)}
                className="rounded-full border border-outline-variant px-2.5 py-0.5 text-on-surface-variant transition-colors hover:border-primary/40 hover:text-primary"
              >
                {showSelectedOnly ? "Show all groups" : "Review selected"}
              </button>
            ) : null}
          </span>
        </div>
        <div className="relative">
          <span className="material-symbols-outlined pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-on-surface-variant">
            search
          </span>
          <input
            id={searchId}
            type="search"
            value={query}
            disabled={disabled}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by service or code, e.g. cleaning or 0120"
            className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest py-2.5 pl-10 pr-3 font-body text-[14px] text-on-surface placeholder:text-on-surface-variant/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>
        <p className="font-body text-[12px] text-on-surface-variant">
          Tick every group that matches your services. Selecting a group shows which tools and checks
          apply. It does not prove NDIS registration, enable restricted work, approve access to
          sensitive records or charge you.{" "}
          <a
            href={NDIS_REGISTRATION_GROUPS_SOURCE_URL}
            target="_blank"
            rel="noreferrer"
            className="font-semibold text-primary underline"
          >
            Commission registration groups
          </a>
        </p>
      </div>

      <ul className="flex max-h-[28rem] flex-col gap-2 overflow-y-auto overscroll-contain pr-1" aria-label="NDIS registration groups">
        {results.length === 0 ? (
          <li className="rounded-xl border border-dashed border-outline-variant px-4 py-6 text-center font-body text-[13px] text-on-surface-variant">
            {showSelectedOnly
              ? `None of your selected groups matches “${query}”.`
              : `No group matches “${query}”. Try another word, or ask for help below.`}
          </li>
        ) : null}
        {results.map((group) => {
          const row = selected.get(group.code);
          const checked = Boolean(row);
          return (
            <li
              key={group.code}
              className={`rounded-xl border transition-colors ${
                checked ? "border-primary/50 bg-primary-fixed/20" : "border-outline-variant bg-surface-container-lowest"
              }`}
            >
              <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5">
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 shrink-0 accent-primary"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggle(group.code)}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-body text-[14px] font-semibold text-on-surface">
                      <span className="font-mono text-[13px] text-primary">{group.code}</span> {group.label}
                    </span>
                    <span className={`rounded-full px-2 py-0.5 font-body text-[10px] font-bold uppercase tracking-wide ${RELEASE_TONE[group.releaseState]}`}>
                      {NDIS_RELEASE_STATE_LABELS[group.releaseState]}
                    </span>
                    {groupItemCount(coverage, group.code) === 0 ? (
                      <span className="rounded-full bg-surface-container px-2 py-0.5 font-body text-[10px] font-bold uppercase tracking-wide text-on-surface-variant">
                        No catalogue items
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 block font-body text-[12px] text-on-surface-variant">
                    {group.commonLabel !== group.label ? `${group.commonLabel} · ` : ""}
                    {group.example}
                  </span>
                </span>
              </label>
              {row ? (
                <div className="flex flex-col gap-3 border-t border-outline-variant/60 px-3 py-3 sm:pl-10">
                  <dl className="grid gap-1 font-body text-[12px] text-on-surface-variant">
                    <div>
                      <dt className="inline font-semibold text-on-surface">Sets up: </dt>
                      <dd className="inline">{group.module}</dd>
                    </div>
                    <div>
                      <dt className="inline font-semibold text-on-surface">Always applies: </dt>
                      <dd className="inline">{group.boundary}</dd>
                    </div>
                    <div>
                      <dt className="inline font-semibold text-on-surface">Checked before release: </dt>
                      <dd className="inline">{group.validateWorkflow}</dd>
                    </div>
                    <div>
                      <dt className="inline font-semibold text-on-surface">NDIS price items: </dt>
                      <dd className="inline">{groupCoverageNote(coverage, group.code)}</dd>
                    </div>
                    {group.releaseState !== "individual_review" ? (
                      <div>
                        <dt className="inline font-semibold text-on-surface">Source: </dt>
                        <dd className="inline">
                          <a href={group.sourceUrl} target="_blank" rel="noreferrer" className="font-semibold text-primary underline">
                            NDIS Commission registration groups
                          </a>
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  <label className="flex flex-col gap-1 font-body text-[12px] font-semibold text-on-surface sm:max-w-xs">
                    Your position for this group
                    <select
                      value={row.holding}
                      disabled={disabled}
                      onChange={(event) => patch(group.code, { holding: event.target.value as NdisGroupHolding })}
                      className="rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 font-body text-[13px] font-normal text-on-surface"
                    >
                      {NDIS_GROUP_HOLDINGS.map((holding) => (
                        <option key={holding} value={holding}>
                          {NDIS_GROUP_HOLDING_LABELS[holding]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {group.releaseState === "individual_review" ? (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-body text-[12px] text-amber-900">
                      {planManagementDisposition(row)}{" "}
                      <a href={group.sourceUrl} target="_blank" rel="noreferrer" className="font-semibold underline">
                        Commission guidance
                      </a>
                    </p>
                  ) : null}
                  {mode === "setup" ? (
                    <>
                      <label className="flex flex-col gap-1 font-body text-[12px] font-semibold text-on-surface">
                        What you actually do in this group
                        <input
                          type="text"
                          maxLength={NDIS_SERVICES_NOTE_MAX}
                          value={row.servicesNote}
                          disabled={disabled}
                          onChange={(event) => patch(group.code, { servicesNote: event.target.value })}
                          placeholder="e.g. weekly house cleaning and laundry. No participant details."
                          className="rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 font-body text-[13px] font-normal text-on-surface"
                        />
                      </label>
                      <label className="flex items-start gap-2 font-body text-[13px] text-on-surface">
                        <input
                          type="checkbox"
                          className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                          checked={row.servicesConfirmed}
                          disabled={disabled}
                          onChange={(event) => patch(group.code, { servicesConfirmed: event.target.checked })}
                        />
                        <span>
                          I confirm we deliver, or plan to deliver, these services within our own intended
                          scope. This is our own statement, not a registration decision.
                        </span>
                      </label>
                    </>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      <div className="rounded-xl border border-outline-variant bg-surface-container-low px-3 py-3">
        <label className="flex items-start gap-2 font-body text-[13px] font-semibold text-on-surface">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
            checked={value.helpRequested}
            disabled={disabled}
            onChange={(event) => onChange({ ...value, helpRequested: event.target.checked })}
          />
          Help me find my groups
        </label>
        {value.helpRequested ? (
          <textarea
            rows={2}
            maxLength={NDIS_HELP_NOTE_MAX}
            value={value.helpNote}
            disabled={disabled}
            onChange={(event) => onChange({ ...value, helpNote: event.target.value })}
            placeholder="Describe the services you offer. Do not include participant details."
            className="mt-2 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 font-body text-[13px] text-on-surface"
          />
        ) : null}
      </div>

      <p className="flex items-start gap-2 font-body text-[12px] text-on-surface-variant">
        <span className="material-symbols-outlined mt-0.5 text-[16px] text-primary">privacy_tip</span>
        Do not enter participant, medication or worker details here. Care records stay in CarePlus.
      </p>
    </div>
  );
}
