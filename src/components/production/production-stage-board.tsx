"use client";

import { useMemo, useState } from "react";
import { StageDamageLog } from "./stage-damage-log";
import "./production-stage-board.css";

type ProductionStageJob = {
  id: string;
  dbId: string;
  activeTaskId?: string;
  customer: string;
  item: string;
  qty: number;
  due: string;
  stage: string;
};

type ProductionStageBoardProps = {
  stages: string[];
  orders: ProductionStageJob[];
  onSelect: (id: string) => void;
};

export function ProductionStageBoard({ stages, orders, onSelect }: ProductionStageBoardProps) {
  const [selectedStage, setSelectedStage] = useState(stages[0] ?? "");
  const [search, setSearch] = useState("");
  const [expandedTeams, setExpandedTeams] = useState<Set<string>>(new Set());
  const activeStage = stages.includes(selectedStage) ? selectedStage : stages[0] ?? "";
  const stageOrders = orders.filter(order => order.stage === activeStage
    && `${order.customer} ${order.id} ${order.item}`.toLowerCase().includes(search.trim().toLowerCase()));
  const teamGroups = useMemo(() => {
    const grouped = new Map<string, ProductionStageJob[]>();
    for (const order of stageOrders) {
      const team = order.customer.trim() || "Unnamed team";
      grouped.set(team, [...(grouped.get(team) ?? []), order]);
    }
    return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [stageOrders]);
  const toggleTeam = (team: string, open: boolean) => setExpandedTeams(current => {
    if (current.has(team) === open) return current;
    const next = new Set(current);
    if (open) next.add(team);
    else next.delete(team);
    return next;
  });

  return <section className="production-stage-board">
    <div className="production-stage-pills" role="group" aria-label="Production stages">
      {stages.map(stage => {
        const count = orders.filter(order => order.stage === stage).length;
        return <button
          key={stage}
          type="button"
          className="production-stage-pill"
          aria-pressed={activeStage === stage}
          onClick={() => setSelectedStage(stage)}
        >
          {stage}<span>{count}</span>
        </button>;
      })}
    </div>
    <div className="production-team-toolbar">
      <label>Search teams and jobs<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Team name, job order or garment"/></label>
      <div>
        <button type="button" className="filter-button" onClick={() => setExpandedTeams(new Set(teamGroups.map(([team]) => team)))}>Expand all</button>
        <button type="button" className="filter-button" onClick={() => setExpandedTeams(new Set())}>Collapse all</button>
      </div>
    </div>
    <div className="production-team-groups">
      {teamGroups.length ? teamGroups.map(([team, jobs]) => <details
        className="production-team-group"
        key={team}
        open={expandedTeams.has(team)}
        onToggle={event => toggleTeam(team, event.currentTarget.open)}
      >
        <summary>
          <b>{team}</b>
          <span>{jobs.reduce((sum, order) => sum + order.qty, 0)} pcs</span>
          <span>{jobs.length} {jobs.length === 1 ? "job" : "jobs"} · {activeStage}</span>
        </summary>
        <div className="production-stage-jobs">
          {jobs.map(order => <div className="production-stage-job" key={order.id}>
            <button
              className="job-card"
              onClick={() => onSelect(order.id)}
            >
              <small>{order.id}</small>
              <b>{order.customer}</b>
              <span>{order.item}</span>
              <div>{order.qty} pcs <span>Due {order.due || "not set"}</span></div>
              <em>{order.stage === "Quality check" ? "Inspect & approve" : "Open job"}</em>
            </button>
            {order.activeTaskId && (activeStage === "Cutting" || activeStage === "Heat press") && <details className="production-damage-toggle">
              <summary>Report / view damage</summary>
              <StageDamageLog taskId={order.activeTaskId} orderId={order.dbId} stage={activeStage === "Cutting" ? "cutting" : "heat_press"}/>
            </details>}
          </div>)}
        </div>
      </details>) : <div className="lane-empty">No jobs match this team or job search.</div>}
    </div>
  </section>;
}
