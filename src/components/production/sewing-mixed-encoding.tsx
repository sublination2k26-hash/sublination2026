"use client";

import { useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { manilaToday } from "@/lib/payment-tracking";

export type MixedEncodingOption = {
  assignmentId: string;
  garment: string;
  label: string;
  available: number;
};

type Entry = { assignmentId: string; quantity: string; pricingMode: "regular" | "promo" };
const newEntry = (): Entry => ({ assignmentId: "", quantity: "", pricingMode: "regular" });

export function SewingMixedEncoding({ options, onSaved }: { options: MixedEncodingOption[]; onSaved: () => Promise<void> }) {
  const [entries, setEntries] = useState<Entry[]>([newEntry(), newEntry()]);
  const [workDate, setWorkDate] = useState(manilaToday());
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(new Map<string, string>());
  const optionsById = new Map(options.map(option => [option.assignmentId, option]));
  const distinctGarments = new Set(entries.map(entry => optionsById.get(entry.assignmentId)?.garment).filter(Boolean));
  const canAdd = entries.length < 20 && options.length > entries.length;

  function updateEntry(index: number, patch: Partial<Entry>) {
    setEntries(current => current.map((entry, position) => position === index ? { ...entry, ...patch } : entry));
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setNotice("");
    if (!workDate || workDate > manilaToday()) {
      setError("Choose today or an earlier work date.");
      return;
    }
    if (entries.length < 2 || entries.some(entry => !entry.assignmentId || !entry.quantity.trim())) {
      setError("Choose a sewing assignment and piece count for every garment.");
      return;
    }
    if (new Set(entries.map(entry => entry.assignmentId)).size !== entries.length) {
      setError("Choose a different sewing assignment for each garment.");
      return;
    }
    if (distinctGarments.size < 2) {
      setError("Include at least two different garment types in the mixed entry.");
      return;
    }
    for (const entry of entries) {
      const option = optionsById.get(entry.assignmentId);
      const quantity = Number(entry.quantity);
      if (!Number.isSafeInteger(quantity) || quantity < 1 || !option || quantity > option.available) {
        setError("Each piece count must be a positive whole number within the handed-over quantity.");
        return;
      }
    }
    const payload = {
      p_date: workDate,
      p_notes: notes.trim(),
      p_entries: entries.map(entry => ({
        assignment_id: entry.assignmentId,
        quantity: Number(entry.quantity),
        pricing_mode: entry.pricingMode,
      })),
    };
    const signature = JSON.stringify(payload);
    if (!pending.current.has(signature)) pending.current.set(signature, crypto.randomUUID());
    setBusy(true);
    try {
      const { error: saveError } = await createClient().rpc("encode_sewing_output_batch", {
        p_id: pending.current.get(signature)!,
        ...payload,
      });
      if (saveError) throw saveError;
      pending.current.delete(signature);
      setEntries([newEntry(), newEntry()]);
      setNotes("");
      setNotice("Mixed garment output saved as one entry for admin review.");
      try {
        await onSaved();
      } catch (cause) {
        setError(`Mixed output was saved, but the sewing queue could not refresh. ${cause instanceof Error ? cause.message : ""}`.trim());
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save mixed garment output.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel sewing-mixed-encoding">
    <div><div className="section-kicker">SEWER OUTPUT</div><h2>Encode mixed garment types</h2></div>
    <p>Record pieces for two or more garment types together. Each line keeps its own quantity and Regular / Promo tier; the whole submission is saved atomically.</p>
    {options.length < 2 || new Set(options.map(option => option.garment)).size < 2
      ? <p className="empty-inline">Mixed encoding is available when you have handed-over pieces for at least two garment types.</p>
      : <form onSubmit={event => void submit(event)}>
        <div className="sewing-mixed-date"><label>Work date<input type="date" value={workDate} max={manilaToday()} required disabled={busy} onChange={event => setWorkDate(event.target.value)}/></label></div>
        <div className="sewing-mixed-lines">{entries.map((entry, index) => {
          const option = optionsById.get(entry.assignmentId);
          return <div className="sewing-mixed-line" key={index}>
            <label>Garment / job<select value={entry.assignmentId} required disabled={busy} onChange={event => updateEntry(index, { assignmentId: event.target.value, quantity: "" })}>
              <option value="">Choose garment and job</option>
              {options.map(item => <option key={item.assignmentId} value={item.assignmentId}>{item.label} · {item.available} ready</option>)}
            </select></label>
            <label>Pieces<input type="number" min={1} max={option?.available ?? 1} step={1} value={entry.quantity} required disabled={busy || !option} onChange={event => updateEntry(index, { quantity: event.target.value })}/></label>
            <label>Price tier<select value={entry.pricingMode} disabled={busy} onChange={event => updateEntry(index, { pricingMode: event.target.value as Entry["pricingMode"] })}>
              <option value="regular">Regular price</option><option value="promo">Promo price</option>
            </select></label>
            <small>{option ? `${option.garment} · ${option.available} handed-over pieces available` : "Choose the garment's sewing job."}</small>
          </div>;
        })}</div>
        <div className="sewing-mixed-actions">
          {canAdd && <button type="button" className="filter-button" disabled={busy} onClick={() => setEntries(current => [...current, newEntry()])}>Add garment type</button>}
          {entries.length > 2 && <button type="button" className="quiet-button" disabled={busy} onClick={() => setEntries(current => current.slice(0, -1))}>Remove last line</button>}
        </div>
        <label className="sewing-mixed-notes">Notes (optional)<textarea value={notes} maxLength={1000} rows={2} disabled={busy} onChange={event => setNotes(event.target.value)}/></label>
        {error && <p className="blocked-message" role="alert">{error}</p>}
        {notice && <p className="sewing-notice" role="status">{notice}</p>}
        <button type="submit" className="primary-button" disabled={busy}>{busy ? "Saving…" : "Submit mixed output"}</button>
      </form>}
  </section>;
}
