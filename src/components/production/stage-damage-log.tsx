"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import "./stage-damage-log.css";

type DamageStage = "cutting" | "heat_press";
type DamageReport = {
  id: string;
  player_surname: string;
  size: string;
  jersey_number: string;
  quantity: number;
  notes: string;
  reported_at: string;
};

export function StageDamageLog({ taskId, orderId, stage }: { taskId: string; orderId: string; stage: DamageStage }) {
  const [reports, setReports] = useState<DamageReport[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [canReport, setCanReport] = useState(false);

  const load = useCallback(async () => {
    const db = createClient();
    const { data: { user }, error: authError } = await db.auth.getUser();
    if (authError) throw authError;
    if (!user) throw new Error("Sign in to view damage reports.");
    const { data: profile, error: profileError } = await db.from("profiles").select("role,active").eq("id", user.id).single();
    if (profileError) throw profileError;
    const authorized = profile.active && (profile.role === "admin" || profile.role === (stage === "cutting" ? "cutter" : "heat_press"));
    setCanReport(authorized);
    if (!authorized) {
      setReports([]);
      return;
    }
    const { data, error: loadError } = await db
      .from("production_damage_reports")
      .select("id,player_surname,size,jersey_number,quantity,notes,reported_at")
      .eq("task_id", taskId)
      .order("reported_at", { ascending: false });
    if (loadError) throw loadError;
    setReports((data ?? []) as DamageReport[]);
  }, [stage, taskId]);

  useEffect(() => {
    setError("");
    void load().catch(cause => setError(cause instanceof Error ? cause.message : "Could not load damage reports."));
  }, [load]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!canReport) {
      setError("Only the Cutter or Heat Press role assigned to this stage can report damage.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const form = event.currentTarget;
      const values = new FormData(form);
      const db = createClient();
      const { data: { user }, error: authError } = await db.auth.getUser();
      if (authError) throw authError;
      if (!user) throw new Error("Sign in again before reporting damage.");
      const { error: saveError } = await db.from("production_damage_reports").insert({
        order_id: orderId,
        task_id: taskId,
        stage,
        player_surname: String(values.get("player_surname") ?? "").trim(),
        size: String(values.get("size") ?? "").trim(),
        jersey_number: String(values.get("jersey_number") ?? "").trim(),
        quantity: Number(values.get("quantity") || 1),
        notes: String(values.get("notes") ?? "").trim(),
        reported_by: user.id,
      });
      if (saveError) throw saveError;
      form.reset();
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the damage report.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel stage-damage-panel">
    <div className="panel-heading"><div><div className="section-kicker">{stage === "cutting" ? "CUTTING" : "HEAT PRESS"}</div><h2>Damage reports</h2></div></div>
    {!canReport && !error ? <p className="empty-inline">Damage reports are available to admins and the role assigned to this stage.</p> : <form className="stage-damage-form" onSubmit={event => void submit(event)}>
      <label>Player surname<input name="player_surname" required maxLength={100} disabled={busy}/></label>
      <label>Size<input name="size" required maxLength={30} disabled={busy}/></label>
      <label>Jersey number<input name="jersey_number" required maxLength={10} disabled={busy}/></label>
      <label>Quantity affected<input name="quantity" type="number" min={1} max={100000} step={1} defaultValue={1} required disabled={busy}/></label>
      <label className="stage-damage-notes">Reason / notes <span>(optional)</span><textarea name="notes" maxLength={1000} rows={2} disabled={busy}/></label>
      <button className="filter-button" type="submit" disabled={busy}>{busy ? "Saving…" : "Report damage"}</button>
    </form>}
    {error && <p className="blocked-message" role="alert">{error}</p>}
    {canReport && (reports.length ? <ul className="stage-damage-list">{reports.map(report => <li key={report.id}>
      <span><b>{report.player_surname}</b><small>Size {report.size} · #{report.jersey_number} · {report.quantity} affected</small>{report.notes && <small>{report.notes}</small>}</span>
      <time dateTime={report.reported_at}>{new Date(report.reported_at).toLocaleString("en-PH", { timeZone: "Asia/Manila" })}</time>
    </li>)}</ul> : <p className="empty-inline">No damage reported for this stage.</p>)}
  </section>;
}
