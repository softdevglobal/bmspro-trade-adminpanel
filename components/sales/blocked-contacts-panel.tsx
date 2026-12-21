"use client";

import { useCallback, useEffect, useState } from "react";
import { Icon, dangerButtonClass, formatDateTime, inputClass, secondaryButtonClass, type SalesApi } from "./sales-shared";

type BlockedContact = { leadId: string; businessName: string; contactName: string; phone: string; reason: string; at: string | null };

const REASON_LABELS: Record<string, string> = {
  opt_out: "Asked not to be called",
  wrong_number: "Wrong number",
  staff: "Recorded by staff",
  refused: "Refused calls",
};

/**
 * Everyone who is blocked from calls, and a way for a super admin to lift a block. Command Center keeps the note saying
 * why. `revision` reloads the list whenever the board refreshes.
 */
export function BlockedContactsPanel({ api, revision, onMessage, onChanged }: { api: SalesApi; revision: number; onMessage: (text: string) => void; onChanged: () => Promise<void> | void }) {
  const [contacts, setContacts] = useState<BlockedContact[] | null>(null), [error, setError] = useState("");
  const [removing, setRemoving] = useState(""), [note, setNote] = useState(""), [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { const body = await api.agent("suppressions"); setContacts(body.contacts); setError(""); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load the blocked contacts."); }
  }, [api]);

  useEffect(() => {
    let active = true;
    void api.agent("suppressions").then(body => { if (active) { setContacts(body.contacts); setError(""); } })
      .catch(caught => { if (active) setError(caught instanceof Error ? caught.message : "Could not load the blocked contacts."); });
    return () => { active = false; };
  }, [api, revision]);

  async function remove(event: React.FormEvent, contact: BlockedContact) {
    event.preventDefault();
    if (note.trim().length < 3) { setError("Say why you are removing the block (at least 3 characters)."); return; }
    setBusy(true);
    try {
      await api.leads(`/${contact.leadId}/unsuppress`, { method: "POST", body: JSON.stringify({ note: note.trim() }) });
      setRemoving(""); setNote("");
      onMessage(`Block removed for ${contact.businessName}. Save a new call plan to call them.`);
      await load(); await onChanged();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not remove the block."); }
    finally { setBusy(false); }
  }

  return (
    <section aria-labelledby="sales-blocked-title" className="mb-4 rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4 sm:p-5">
      <h2 id="sales-blocked-title" className="flex items-center gap-2 font-display text-[15px] font-semibold text-on-surface">
        <Icon name="do_not_disturb_on" className="text-[18px] text-error" />Do not call list{contacts ? ` (${contacts.length})` : ""}
      </h2>
      {error ? <p role="alert" className="mt-2 rounded-lg bg-error/10 px-3 py-2 font-body text-[12px] text-error">{error}</p> : null}
      {!contacts ? (!error ? <p className="mt-2 font-body text-[12px] text-on-surface-variant">Loading…</p> : null)
        : contacts.length === 0 ? <p className="mt-2 font-body text-[12px] text-on-surface-variant">Nobody has asked not to be called.</p>
        : <ul className="mt-3 max-h-80 space-y-2 overflow-y-auto">{contacts.map(contact => (
          <li key={contact.leadId} className="rounded-lg border border-outline-variant/60 p-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="font-body text-[14px] font-semibold text-on-surface">{contact.businessName}</p>
                <p className="font-body text-[12px] text-on-surface-variant">
                  {[contact.contactName, contact.phone, REASON_LABELS[contact.reason] ?? contact.reason, contact.at ? formatDateTime(contact.at) : ""].filter(Boolean).join(" · ")}
                </p>
              </div>
              {removing !== contact.leadId ? <button type="button" className={dangerButtonClass} disabled={busy} onClick={() => { setRemoving(contact.leadId); setNote(""); setError(""); }}>Remove</button> : null}
            </div>
            {removing === contact.leadId ? (
              <form className="mt-2 flex flex-col gap-2 sm:flex-row" onSubmit={event => void remove(event, contact)}>
                <input className={inputClass} aria-label="Why are you removing the block?" placeholder="Why? e.g. they asked us to call again" value={note} maxLength={300} onChange={event => setNote(event.target.value)} />
                <button type="submit" className={dangerButtonClass} disabled={busy}>Yes, remove block</button>
                <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => setRemoving("")}>Cancel</button>
              </form>
            ) : null}
          </li>
        ))}</ul>}
    </section>
  );
}
