"use client";

import { TableScroll } from "@/components/ui/table-scroll";
import { sewingReconciliation, type SewingEncoding } from "@/lib/sewing-payroll";
import {matchesSewingJob,sewingJobStatuses} from "@/lib/sewing-job-filters";
import {activeSewerEmployees} from "@/lib/sewer-employees";
import { SearchableList } from "@/components/ui/searchable-list";
import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { readAllRows } from "@/lib/workspace-loading";
import { buildCompleteSewingExcel, buildSewingReport, printSewingReport } from "@/lib/sewing-report";
import { garmentCategories } from "@/lib/garment-options";
import { getOwnSewingRate } from "@/actions/employees";
import "./sewing.css";
import { AssignmentGarmentPrices } from "./assignment-garment-prices";
import { SewingMonitor } from "./sewing-monitor";
import { manilaToday } from "@/lib/payment-tracking";
import { SewingEarnings } from "./sewing-earnings";
import { SewingMixedEncoding, type MixedEncodingOption } from "./sewing-mixed-encoding";

type Task = { id: string; order_id: string; order_item_id: string; stage: string; status: string };
type Item = { id: string; product_name: string; quantity: number; customization: { names?: string; garment?: string }; notes: string | null };
type Order = { customer_id: string; id: string; order_number: string; status: string; notes: string | null; due_date: string | null };
type Employee = { id: string; full_name: string; role: string; active: boolean };
type Assignment = { payroll_price_confirmed:boolean; pay_on_assignment:boolean;pricing_mode:string;unit_rate:number; id: string; task_id: string | null; employee_id: string; quantity: number; assigned_by: string; notes: string; created_at: string };
type SewingEvent = { id: string; assignment_id: string; kind: string; quantity: number; recorded_by: string; notes: string; created_at: string };
type QueueEntry = { task_id: string; available_quantity: number; claimed_quantity: number };
type GarmentRate = { garment:string; unit_rate:number; promo_rate:number|null };
type Compensation = { employee_id:string; salary_basis:string; piece_rate:number };
const peso=(value:number)=>`PHP ${Number(value).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2})}`;
type Data = { encodings:SewingEncoding[]; prices:GarmentRate[]; compensation:Compensation[]; tasks: Task[]; items: Item[]; orders: Order[]; employees: Employee[]; assignments: Assignment[]; events: SewingEvent[]; queue: QueueEntry[] };
const empty: Data = { encodings:[], prices:[], compensation:[], tasks: [], items: [], orders: [], employees: [], assignments: [], events: [], queue: [] };
const stageNames: Record<string, string> = { layout: "Layout", printing: "Printing", heat_press: "Heat Press", cutting: "Cutting", sewing: "Sewing", qc: "QC" };
const sequence = ["layout", "printing", "heat_press", "cutting", "sewing", "qc"];
const message = (error: unknown) => error instanceof Error ? error.message : (error as { message?: string })?.message ?? "Could not save. Please try again.";

export function SewingManager({ userId, role, initialOrderId = "" }: { userId: string; role: string; initialOrderId?: string }) {
  const [data, setData] = useState<Data>(empty);
  const [customers, setCustomers] = useState<{ id: string; full_name: string }[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter,setStatusFilter]=useState(initialOrderId?"all":"active");
  const [garmentFilter,setGarmentFilter]=useState("");
  const [view,setView]=useState("jobs");
  const [openTask,setOpenTask]=useState("");
  const openedInitial=useRef(false);
  useEffect(()=>{if(initialOrderId&&!openedInitial.current){const task=data.tasks.find(t=>t.order_id===initialOrderId&&t.stage==="sewing");if(task){setOpenTask(task.id);openedInitial.current=true;}}},[data.tasks,initialOrderId]);
  const [rate, setRate] = useState<Awaited<ReturnType<typeof getOwnSewingRate>>>({});
  const [garmentRates, setGarmentRates] = useState<{ garment: string; unit_rate: number; promo_rate?:number|null }[]>([]);
  const [ratesError, setRatesError] = useState("");
  const [ratesLoading, setRatesLoading] = useState(true);
  const [estimateGarment, setEstimateGarment] = useState("Jersey");
  const [estimateQuantity, setEstimateQuantity] = useState("1");
  const [selected, setSelected] = useState(initialOrderId);
  const [reportSewer, setReportSewer] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const exportLock = useRef(false);
  const saving = useRef(false);
  const pending = useRef(new Map<string, string>());
  const version = useRef(0);
  const canAssign = role === "admin" || role === "front_desk";

  const load = useCallback(async (background = false) => {
    const attempt = ++version.current;
    if (!background) setLoading(true);
    try {
      const db = createClient();
      const results = await Promise.all([
        readAllRows((from, to) => db.from("production_tasks").select("id,order_id,order_item_id,stage,status").order("id").range(from, to)),
        readAllRows((from, to) => db.from("order_items").select("id,product_name,quantity,customization,notes").order("id").range(from, to)),
        readAllRows((from, to) => db.from("orders").select("id,customer_id,order_number,status,notes,due_date").order("created_at", { ascending: false }).order("id").range(from, to)),
        readAllRows((from, to) => db.from("profiles").select("id,full_name,role,active").order("id").range(from, to)),
        readAllRows((from, to) => db.from("sewing_assignments").select("*").order("created_at").order("id").range(from, to)),
        readAllRows((from, to) => db.from("sewing_events").select("*").order("created_at").order("id").range(from, to)),
        readAllRows((from, to) => db.rpc("get_sewing_queue").order("task_id").range(from, to)),
        readAllRows((from, to) => db.from("customers").select("id,full_name").order("id").range(from, to)),
        role === "admin" ? readAllRows((from,to)=>db.from("sewing_shared_garment_rates").select("garment,unit_rate,promo_rate").order("garment").range(from,to)) : Promise.resolve([]),
        role === "admin" ? readAllRows((from,to)=>db.from("employee_compensation").select("employee_id,salary_basis,piece_rate").order("employee_id").range(from,to)) : Promise.resolve([]),
        readAllRows((from,to)=>db.from("sewing_encodings").select("*").order("id").range(from,to)),
      ]);
      if (attempt !== version.current) return;
      setData({ encodings:results[10] as SewingEncoding[], prices:results[8] as GarmentRate[], compensation:results[9] as Compensation[], tasks: results[0] as Task[], items: results[1] as Item[], orders: results[2] as Order[], employees: results[3] as Employee[], assignments: results[4] as Assignment[], events: results[5] as SewingEvent[], queue: results[6] as QueueEntry[] });
      setCustomers(results[7] as { id: string; full_name: string }[]);
      setError("");
    } catch (cause) {
      if (attempt === version.current) setError(`Could not load sewing tracking. Apply the sewer assignments and sewer self-claim migrations if needed. ${message(cause)}`);
    } finally { if (attempt === version.current) setLoading(false); }
  }, [role]);
  useEffect(() => { void load(); return () => { version.current++; }; }, [load]);
  useEffect(() => {
    const refresh = () => { if (!saving.current && document.visibilityState === "visible") void load(true); };
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [load]);

  async function save(event: React.FormEvent<HTMLFormElement>, action: string, taskId: string, assignmentId?: string) {
    event.preventDefault();
    if (saving.current) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const quantity = Number(values.get("quantity"));
    if (!Number.isSafeInteger(quantity) || quantity < 1) { setError("Enter a positive whole number of pieces."); return; }
    const args = { p_action: action, p_task_id: taskId, p_assignment_id: assignmentId ?? null, p_employee_id: values.get("employee") || null, p_quantity: quantity, p_notes: String(values.get("notes") ?? "").trim() };
    const mode=String(values.get("pricing_mode")??"regular");
    const workDate=String(values.get("work_date")??manilaToday());
    const signature = JSON.stringify({args,mode,workDate});
    if (!pending.current.has(signature)) pending.current.set(signature, crypto.randomUUID());
    saving.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const db = createClient();
      const { error: saveError } = action === "claim" || action === "assign"
        ? await db.rpc("assign_priced_sewing_pieces",{p_task:taskId,p_employee:action==="claim"?userId:args.p_employee_id,p_quantity:quantity,p_mode:mode,p_notes:args.p_notes,p_id:pending.current.get(signature)!})
        : action === "convert" ? await db.rpc("convert_sewing_assignment_pay",{p_assignment:assignmentId,p_mode:mode,p_reason:args.p_notes})
        : action === "completion" ? await db.rpc("encode_sewing_output", {p_id:pending.current.get(signature)!,p_assignment:assignmentId,p_quantity:quantity,p_mode:mode,p_date:workDate,p_notes:args.p_notes})
        : await db.rpc("record_sewing_action", { ...args, p_request_id: pending.current.get(signature)! });
      if (saveError) throw saveError;
      pending.current.delete(signature);
      form.reset();
      setNotice(action === "claim" ? "Pieces assigned. Your assigned quantity and selected rate are now in payroll Work review." : action === "assign" ? "Assignment saved. The sewer can see it immediately." : action === "handoff" ? "Materials handoff recorded." : "Encoding saved for admin review. Pending quantities and warnings appear in weekly monitoring.");
      await load();
    } catch (cause) { setError(message(cause)); }
    finally { saving.current = false; setBusy(false); }
  }

  async function example() {
    if (saving.current) return;
    saving.current = true; setBusy(true); setError("");
    try {
      const { data: orderId, error: createError } = await createClient().rpc("create_sewing_example_order");
      if (createError) throw createError;
      setSelected(orderId as string);setSearch("");setReportSewer("");setGarmentFilter("");setStatusFilter("active");setView("jobs");
      setNotice("Example order: 24 jerseys, with 10 pieces assigned to one sewer. Sample Regular PHP 50 = PHP 500; Promo PHP 40 = PHP 400. Excluded from payroll.");
      await load();
    } catch (cause) { setError(message(cause)); }
    finally { saving.current = false; setBusy(false); }
  }

  useEffect(() => {
    let cancelled = false;
    if (role !== "sewer") return;
    void Promise.allSettled([
      getOwnSewingRate(),
      readAllRows((from, to) => createClient().from("sewing_shared_garment_rates").select("garment,unit_rate,promo_rate").order("garment").range(from, to)),
    ]).then(([defaultRate, garments]) => {
      if (cancelled) return;
      setRate(defaultRate.status === "fulfilled" ? defaultRate.value : { error: "Could not load your default sewing rate." });
      setGarmentRates(garments.status === "fulfilled" ? garments.value as { garment: string; unit_rate: number; promo_rate?:number|null }[] : []);
      setRatesError(garments.status === "rejected" ? "Could not load garment rates. Press Refresh to try again." : "");
      setRatesLoading(false);
    });
    return () => { cancelled = true; };
  }, [role, userId, data]);
  const pricePerPiece = (garment?: string) => {
    if (ratesLoading) return "Loading rate...";
    if (rate.error) return rate.error;
    if (rate.rate === null) return "Rate not configured. Ask admin to set your sewing pay.";
    if (rate.basis === "fixed") return "Fixed salary (no piece pay)";
    if (ratesError && garment) return "Garment rate unavailable. Press Refresh to try again.";
    const price = garmentRates.find(entry => entry.garment === garment)?.unit_rate ?? rate.rate;
    return price === undefined ? "Rate not configured. Ask admin to set your sewing pay." : `PHP ${Number(price).toFixed(2)} per piece`;
  };
  const estimateRate = ratesLoading || rate.error || rate.rate == null || ratesError ? null
    : rate.basis === "fixed" ? 0 : Number(garmentRates.find(entry => entry.garment === estimateGarment)?.unit_rate ?? rate.rate);
  const estimatePieces = Number(estimateQuantity);
  const validEstimate = estimateQuantity.trim() !== "" && Number.isSafeInteger(estimatePieces) && estimatePieces > 0;
  const teamName = (order: Order) => customers.find(customer => customer.id === order.customer_id)?.full_name ?? "Unnamed team";
  const employeeName = (id: string) => data.employees.find(employee => employee.id === id)?.full_name ?? "Staff";
  const totals = (assignmentId: string, kind: string) => data.events.reduce((sum, entry) => sum + (entry.assignment_id === assignmentId && entry.kind === kind ? entry.quantity : 0), 0);
  const visibleTasks = data.tasks.filter(task => task.stage === "sewing" && (canAssign || data.queue.some(entry => entry.task_id === task.id) || data.assignments.some(a => a.task_id === task.id && a.employee_id === userId)));
  const visibleOrders = data.orders.filter(order => visibleTasks.some(task => task.order_id === order.id));
  const jobSummaries=visibleTasks.map(task=>{
    const order=data.orders.find(o=>o.id===task.order_id),item=data.items.find(i=>i.id===task.order_item_id);
    const own=data.assignments.filter(a=>a.task_id===task.id);
    const handed=own.reduce((n,a)=>n+totals(a.id,"handoff"),0),done=own.reduce((n,a)=>n+totals(a.id,"completion"),0),assigned=own.reduce((n,a)=>n+a.quantity,0);
    const upstreamReady=data.tasks.filter(t=>t.order_item_id===task.order_item_id&&sequence.indexOf(t.stage)<sequence.indexOf("sewing")).every(t=>t.status==="completed");
    return {task,orderId:task.order_id,team:order?teamName(order):"",orderNumber:order?.order_number??"",garment:item?.customization?.garment||item?.product_name||"",sewers:own.map(a=>({id:a.employee_id,name:employeeName(a.employee_id)})),closed:["cancelled","released","ready_for_release"].includes(order?.status??""),completed:task.status==="completed",upstreamReady,unassigned:canAssign?Math.max(0,(item?.quantity??0)-assigned):Number(data.queue.find(q=>q.task_id===task.id)?.available_quantity??0),waitingHandoff:Math.max(0,assigned-handed),readyToSew:Math.max(0,handed-done)};
  });
  const filteredJobs=jobSummaries.filter(job=>matchesSewingJob(job,{search,orderId:selected,sewerId:canAssign?reportSewer:"",garment:garmentFilter,status:statusFilter}));
  const tasks=filteredJobs.map(job=>job.task);
  const filteredTaskIds=new Set(tasks.map(t=>t.id));
  const groupedSewingTasks = new Map<string,{team:string;tasks:Task[]}>();
  tasks.forEach(task => {
    const order=data.orders.find(value=>value.id===task.order_id);
    const team=order?teamName(order):"Unnamed team";
    const group=groupedSewingTasks.get(team)??{team,tasks:[]};
    group.tasks.push(task);
    groupedSewingTasks.set(team,group);
  });
  const sewingTeamGroups=[...groupedSewingTasks.values()].sort((a,b)=>a.team.localeCompare(b.team)).map(group=>({
    ...group,
    quantity:group.tasks.reduce((sum,task)=>sum+(data.items.find(item=>item.id===task.order_item_id)?.quantity??0),0),
    statuses:[...new Set(group.tasks.map(task=>task.status.replaceAll("_"," ")))],
  }));
  const [expandedTeams, setExpandedTeams] = useState<Set<string>>(new Set());
  const setTeamExpanded=(team:string,open:boolean)=>setExpandedTeams(current=>{
    if(current.has(team)===open)return current;
    const next=new Set(current);
    if(open)next.add(team);else next.delete(team);
    return next;
  });
  const report = buildSewingReport({ ...data,assignments:data.assignments.filter(a=>a.task_id&&filteredTaskIds.has(a.task_id)), customers }, selected, canAssign ? reportSewer : userId);
  const clearFilters=()=>{setSearch("");setSelected("");setReportSewer("");setGarmentFilter("");setStatusFilter("active");setOpenTask("");};
  const canReport = !loading && !busy && !error && report.summaries.length > 0;
  const mixedEncodingOptions: MixedEncodingOption[] = data.assignments.filter(assignment => assignment.employee_id === userId).flatMap(assignment => {
    const task = data.tasks.find(value => value.id === assignment.task_id);
    const item = task && data.items.find(value => value.id === task.order_item_id);
    const order = task && data.orders.find(value => value.id === task.order_id);
    if (!task || !item || !order || task.status === "completed" || ["cancelled","released","ready_for_release"].includes(order.status)) return [];
    const upstreamReady = data.tasks.filter(value => value.order_item_id === item.id && sequence.indexOf(value.stage) < sequence.indexOf("sewing")).every(value => value.status === "completed");
    const handed = totals(assignment.id, "handoff");
    const completed = totals(assignment.id, "completion");
    const pending = data.encodings.filter(encoding => encoding.assignment_id === assignment.id && encoding.status === "pending").reduce((sum, encoding) => sum + Number(encoding.quantity), 0);
    const available = Math.max(0, handed - completed - pending);
    if (!upstreamReady || available < 1) return [];
    const garment = item.customization?.garment || item.product_name;
    return [{
      assignmentId: assignment.id,
      garment,
      available,
      label: `${teamName(order)} · ${order.order_number} · ${garment}`,
    }];
  });
  async function exportComplete() {
    if (exportLock.current || !canReport) return;
    exportLock.current = true; setExporting(true);
    try {
      const buffer = await buildCompleteSewingExcel(report);
      const url = URL.createObjectURL(new Blob([new Uint8Array(buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const anchor = document.createElement("a"); anchor.href = url;
      anchor.download = `sewing-complete-report-${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" })}.xlsx`;
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (cause) { setError(`Could not export sewing details. ${message(cause)}`); }
    finally { exportLock.current = false; setExporting(false); }
  }

  return <div className="sewing-workspace">
    <nav className="sewing-view-tabs" aria-label="Sewing sections">{[{id:"jobs",label:"Assignment jobs"},{id:"reports",label:"Output reports"},...(["admin","sewer"].includes(role)?[{id:"pay",label:"Pay & monitoring"}]:[]),...(role==="sewer"?[{id:"rates",label:"My rates"}]:[])].map(tab=><button key={tab.id} type="button" aria-pressed={view===tab.id} onClick={()=>setView(tab.id)}>{tab.label}</button>)}</nav>
    {(view==="jobs"||view==="reports")&&<section className="sewing-filters" aria-label="Filter sewing jobs">
      <div className="sewing-filter-title"><div><h2>Find sewing work</h2><p>Filter jobs, then open one to assign pieces or record a handoff.</p></div><button type="button" className="quiet-button" onClick={clearFilters}>Clear filters</button></div>
      <div className="sewing-filter-grid">
        <label>Search<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Team, job order, garment or sewer"/></label>
        <label>Team / job order<select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">All teams / job orders</option>{[...visibleOrders].sort((a,b)=>teamName(a).localeCompare(teamName(b))).map(o=><option key={o.id} value={o.id}>{teamName(o)} / {o.order_number}</option>)}</select></label>
        {canAssign&&<label>Sewer<select value={reportSewer} onChange={e=>setReportSewer(e.target.value)}><option value="">All sewers</option>{activeSewerEmployees(data.employees).map(e=><option key={e.id} value={e.id}>{e.full_name}</option>)}</select></label>}
        <label>Garment<select value={garmentFilter} onChange={e=>setGarmentFilter(e.target.value)}><option value="">All garments</option>{Array.from(new Set(jobSummaries.map(j=>j.garment))).filter(Boolean).sort().map(g=><option key={g}>{g}</option>)}</select></label>
        <label>Work status<select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}>{sewingJobStatuses.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
      </div>
      <div className="sewing-filter-footer"><span role="status" aria-live="polite">{tasks.length} of {visibleTasks.length} jobs match</span><button type="button" className="filter-button" disabled={busy||loading} onClick={()=>void load()}>Refresh jobs</button>{canAssign&&<button type="button" className="quiet-button" disabled={busy||loading} onClick={()=>void example()}>Create example order</button>}</div>
    </section>}
    {view==="rates"&&role === "sewer" && <section className="panel sewing-rates" aria-label="Your sewing prices">
      <h2>Your price per tahi</h2>
      <p><b>Default rate:</b> {pricePerPiece()}</p>
      {ratesError && <p role="alert">{ratesError}</p>}
      {!ratesLoading && !rate.error && rate.rate !== null && rate.basis !== "fixed" && garmentRates.length > 0 && <SearchableList recordSelector=":scope > div" className="sewing-rate-list">{garmentRates.map(entry => <div key={entry.garment}><span>{entry.garment}</span><b>Regular: PHP {Number(entry.unit_rate).toFixed(2)} ? Promo: {entry.promo_rate==null?"Not set":`PHP ${Number(entry.promo_rate).toFixed(2)}`} / piece</b></div>)}</SearchableList>}
      {!ratesLoading && !ratesError && !rate.error && rate.rate != null && rate.basis !== "fixed" && garmentRates.length === 0 && <p>No separate garment rates saved. The default rate applies.</p>}
      <div className="sewing-form" role="group" aria-label="Estimate your sewing pay">
        <b>Estimate your sewing pay</b>
        <label>Garment<select value={estimateGarment} onChange={event => setEstimateGarment(event.target.value)}>{garmentCategories.map(group => <optgroup key={group.label} label={group.label}>{group.options.map(option => <option key={option}>{option}</option>)}</optgroup>)}</select></label>
        <label>Pieces<input type="number" min={1} step={1} value={estimateQuantity} onChange={event => setEstimateQuantity(event.target.value)}/></label>
        <p aria-live="polite">{estimateRate === null ? "Load your current rates to calculate an estimate." : !validEstimate ? "Enter a positive whole number of pieces." : `${estimatePieces} pieces ? PHP ${estimateRate.toFixed(2)} = PHP ${(estimatePieces * estimateRate).toFixed(2)} estimated output pay.`}</p>
      </div>
      <p>Estimate only, before deductions and adjustments. Pay uses assigned pieces and the Regular/Promo price approved by admin in Payroll.</p>
      <p>These are your current rates. Admin selects the final payroll price. Completion records do not add a second payment.</p>
    </section>}
    {view==="pay"&&["admin","sewer"].includes(role)&&<SewingMonitor role={role} refreshToken={data} onUpdated={load}/>}
    {view==="pay"&&role === "sewer" && <SewingEarnings userId={userId} refreshToken={data}/>}
    <p>New sewing orders automatically appear in every sewer’s shared queue. Each sewer chooses a quantity and assigns those pieces to themselves. Front Desk records the materials handoff after earlier stages are complete; each sewer records their own output.</p>
    {view==="jobs"&&role==="sewer"&&<SewingMixedEncoding options={mixedEncodingOptions} onSaved={()=>load(true)}/>}
    {notice && <p role="status" className="sewing-notice">{notice}</p>}
    {error && <p role="alert" className="blocked-message">{error}</p>}
    {view==="reports"&&!loading && <section className="panel sewing-order" aria-label="Sewing output report">
      <div className="section-kicker">SEWING DETAILS &amp; REPORTS</div><h2>How many pieces did each sewer finish?</h2>
      <p>The assigned sewer records their own completed pieces. Every assignment, materials handoff, and output entry keeps the recorder’s name and date. Assigned pieces determine pay. Completed output is tracked for production and QC without a second payment.</p>
      <div className="sewing-toolbar">
        <button type="button" className="filter-button" disabled={!canReport || exporting} onClick={() => void exportComplete()}>{exporting ? "Preparing Excel…" : "Excel — complete sewing report"}</button>
        <button type="button" className="filter-button" disabled={!canReport} onClick={() => { try { printSewingReport(report); } catch (cause) { setError(message(cause)); } }}>Print sewing details</button>
      </div>
      <p>Excel includes three sheets: Sewer totals, Order breakdown, and Activity history. Choose All sewing orders and All assigned sewers to include every sewer’s recorded work. Rework does not add to completed pieces. Each sheet is ready to print with repeating headers.</p>
      <div className="sewing-totals"><span>Assigned<b>{report.totals.assigned}</b></span><span>Handed over<b>{report.totals.handed}</b></span><span>Completed<b>{report.totals.completed}</b></span><span>Remaining<b>{report.totals.remaining}</b></span><span>Rework<b>{report.totals.rework}</b></span></div>
      <TableScroll className="table-wrap" aria-label="Sewing production report"><table><thead><tr><th>JOB ORDER / PRODUCT</th><th>ASSIGNED SEWER</th><th>ASSIGNED BY / DATE</th><th>ASSIGNED / PAY</th><th>HANDED OVER</th><th>COMPLETED</th><th>REMAINING</th><th>REWORK</th><th>LAST OUTPUT RECORDER / DATE</th></tr></thead><tbody>{report.summaries.map(row => <tr key={row.id}><td><b>{row.team || row.order}</b><small>{row.order} ? {row.product}</small></td><td>{row.sewer}</td><td>{row.assignedBy}<small>{row.assignedAt}</small></td><td>{row.assigned}</td><td>{row.handed}</td><td><b>{row.completed}</b></td><td>{row.remaining}</td><td>{row.rework}</td><td>{row.recordedBy || "No output yet"}<small>{row.lastOutput}</small></td></tr>)}</tbody></table></TableScroll>
      {report.summaries.length === 0 && <p>No recorded assignments match this report.</p>}
    </section>}
    {view==="jobs"&&<div className="sewing-job-list" aria-label="Filtered sewing jobs">{loading ? <p role="status">Loading sewing work…</p> : tasks.length === 0 ? <p>No jobs match these filters. Try All jobs or clear the filters.</p> : <><div className="sewing-team-toolbar"><span>{sewingTeamGroups.length} teams · collapsed by default</span><div><button type="button" className="filter-button" onClick={()=>setExpandedTeams(new Set(sewingTeamGroups.map(group=>group.team)))}>Expand all</button><button type="button" className="filter-button" onClick={()=>setExpandedTeams(new Set())}>Collapse all</button></div></div>{sewingTeamGroups.map(group=><details className="sewing-team-group" key={group.team} open={expandedTeams.has(group.team)} onToggle={event=>setTeamExpanded(group.team,event.currentTarget.open)}><summary><b>{group.team}</b><span>{group.quantity} pcs</span><span>{group.tasks.length} {group.tasks.length===1?"job":"jobs"} · {group.statuses.join(", ")}</span></summary>{group.tasks.map(task => {
      const item = data.items.find(value => value.id === task.order_item_id);
      const order = data.orders.find(value => value.id === task.order_id);
      if (!item || !order) return null;
      const assignments = data.assignments.filter(value => value.task_id === task.id && (canAssign || value.employee_id === userId));
      const assignedSewers = sewingReconciliation(item.quantity, assignments, data.events, data.encodings)
        .employees.filter(sewer => sewer.assigned > 0 && (!reportSewer || sewer.employeeId === reportSewer));
      const assigned = assignments.reduce((sum, value) => sum + value.quantity, 0);
      const handed = assignments.reduce((sum, value) => sum + totals(value.id, "handoff"), 0);
      const completed = assignments.reduce((sum, value) => sum + totals(value.id, "completion"), 0);
      const upstream = data.tasks.filter(value => value.order_item_id === task.order_item_id && sequence.indexOf(value.stage) < sequence.indexOf("sewing"));
      const ready = upstream.every(value => value.status === "completed");
      const closed = ["cancelled", "released", "ready_for_release"].includes(order.status);
      const availability = data.queue.find(entry => entry.task_id === task.id);
      const available = availability ? Number(availability.available_quantity) : 0;
      const jobGarment=item.customization?.garment||item.product_name;
      const ownPromo=garmentRates.find(entry=>entry.garment===jobGarment)?.promo_rate;
      const history = data.events.filter(entry => assignments.some(a => a.id === entry.assignment_id));
      return <section key={task.id} className="panel sewing-order">
        <div className="panel-heading"><div><div className="section-kicker">{order.order_number}{order.notes?.startsWith("[SEWING EXAMPLE]") ? " · EXAMPLE" : ""}</div><h2>{teamName(order)}</h2><p><b>{item.product_name}</b></p><p>{item.quantity} pieces in order · Due {order.due_date || "not set"}</p></div><span className="pill blue">{closed ? order.status.replaceAll("_", " ") : task.status === "completed" ? "Sewing completed" : ready ? "Ready for handoff / sewing" : "Waiting for materials"}</span><button type="button" className="filter-button" aria-expanded={openTask===task.id} aria-controls={`sewing-job-${task.id}`} onClick={()=>setOpenTask(current=>current===task.id?"":task.id)}>{openTask===task.id?"Close job":"Open job"}</button></div>
        <div className="sewing-job-preview"><span>{item.customization?.garment||item.product_name}</span><span>{assigned} assigned</span><span>{handed} handed over</span><span>{completed} completed</span><span>{canAssign?Math.max(0,item.quantity-assigned):available} available</span></div>
        {openTask===task.id&&<div id={`sewing-job-${task.id}`}>
        {role === "sewer" && <p className="sewing-job-rate"><b>Your price per tahi{item.customization?.garment ? ` (${item.customization.garment})` : ""}:</b> {pricePerPiece(item.customization?.garment)}</p>}
        {role === "sewer" && !ratesLoading && !ratesError && !rate.error && <p className="sewing-job-rate"><b>Your promo price per piece:</b> {ownPromo==null?"Not configured":peso(ownPromo)}. Admin applies the payroll price in Work review.</p>}
        {role === "admin" && <div className="sewing-job-prices sewing-assigned-summary">
          <h3>Assigned sewers</h3>
          {assignedSewers.length > 0 ? <TableScroll className="table-wrap" aria-label="Assigned sewers"><table><thead><tr><th>SEWER</th><th>ASSIGNED PIECES</th></tr></thead><tbody>{assignedSewers.map(sewer => <tr key={sewer.employeeId} className={sewer.over ? "sewing-over-produced" : undefined}><td><b>{employeeName(sewer.employeeId)}</b>{sewer.over && <small>Excess garments: {assignments.filter(a => a.employee_id === sewer.employeeId).reduce((sum,a) => sum + Math.max(0,totals(a.id,"completion") + data.encodings.filter(e => e.assignment_id === a.id && e.status === "pending").reduce((n,e) => n + Number(e.quantity),0) - Number(a.quantity)),0)} over assigned pieces ({sewer.encoded} made / encoded)</small>}</td><td>{sewer.assigned}</td></tr>)}</tbody></table></TableScroll> : <p>No assigned sewers{reportSewer ? " matching the selected filter" : " yet"}.</p>}
        </div>}
        {role === "admin" && <AssignmentGarmentPrices garment={jobGarment} quantities={Object.fromEntries(assignedSewers.map(sewer=>[sewer.employeeId,sewer.assigned]))} onSaved={()=>load(true)}/>}
        <div className="sewing-stages">{sequence.map(stage => { const stageTask = data.tasks.find(value => value.order_item_id === task.order_item_id && value.stage === stage); return stageTask ? <span key={stage} className={stageTask.status === "completed" ? "sewing-stage-done" : ""}>{stageNames[stage]} · {stageTask.status.replaceAll("_", " ")}</span> : null; })}</div>
        {availability && <p><b>{available} pieces available to claim</b> · {Number(availability.claimed_quantity)} pieces already reserved across all sewers.</p>}
        {role === "sewer" && !closed && available > 0 && <form className="sewing-form" onSubmit={event => void save(event, "claim", task.id)}><b>Choose pieces for yourself</b><label>Pieces to take<input name="quantity" type="number" min={1} max={available} step={1} required disabled={busy}/></label><label>Bundle / sizes / notes<input name="notes" maxLength={1000} disabled={busy}/></label><button className="primary-button" disabled={busy}>Assign to me</button><small>Pay is based on the quantity you assign to yourself with the price selected by admin in Payroll. Handoff and completion are tracked separately.</small></form>}
        {!ready && <p><a className="text-button" href="/dashboard?view=Production">Open Production to update earlier stages</a></p>}
        <div className="sewing-totals"><span>{canAssign ? "Assigned" : "Assigned to you"}<b>{assigned}</b></span><span>Handed over<b>{handed}</b></span><span>Completed<b>{completed}</b></span><span>Still to sew<b>{assigned - completed}</b></span>{canAssign && <span>Unassigned<b>{item.quantity - assigned}</b></span>}</div>
        {item.customization?.names && <p><b>Sizes / personalization:</b> {item.customization.names}</p>}{item.notes && <p><b>Instructions:</b> {item.notes}</p>}
        {canAssign && !closed && task.status !== "completed" && assigned < item.quantity && <form className="sewing-form" onSubmit={event => void save(event, "assign", task.id)}><label>Sewer<select name="employee" required disabled={busy}><option value="">Choose sewer</option>{activeSewerEmployees(data.employees).map(employee => <option key={employee.id} value={employee.id}>{employee.full_name}</option>)}</select></label><label>Pieces to assign<input name="quantity" type="number" min={1} max={item.quantity - assigned} step={1} required disabled={busy}/></label><label>Bundle / sizes / instructions<input name="notes" maxLength={1000} disabled={busy}/></label><button className="primary-button" disabled={busy}>Assign pieces</button></form>}
        <TableScroll className="table-wrap" aria-label="Sewer assignments"><table><thead><tr><th>SEWER</th><th>GARMENT</th><th>ASSIGNED PIECES</th><th>PRICE / PIECE</th><th>ASSIGNMENT PAY</th><th>HANDED OVER</th><th>COMPLETED</th><th>WAITING FOR HANDOFF</th><th>READY TO SEW</th></tr></thead><tbody>{assignments.filter(a=>!canAssign||!reportSewer||a.employee_id===reportSewer).map(assignment => <tr key={assignment.id}><td><b>{employeeName(assignment.employee_id)}</b><small>Assigned by {employeeName(assignment.assigned_by)}</small><small>{assignment.notes}</small></td><td>{item.customization?.garment || item.product_name}</td><td>{assignment.quantity}</td><td>{assignment.pay_on_assignment?<>{peso(assignment.unit_rate)}<small>{assignment.payroll_price_confirmed?assignment.pricing_mode:"Regular estimate; awaiting admin price"}</small></>:"Legacy assignment; review pay in Payroll"}</td><td>{assignment.pay_on_assignment?peso(assignment.quantity*Number(assignment.unit_rate)):"See Payroll"}</td><td>{totals(assignment.id, "handoff")}</td><td>{totals(assignment.id, "completion")}</td><td>{assignment.quantity - totals(assignment.id, "handoff")}</td><td>{totals(assignment.id, "handoff") - totals(assignment.id, "completion")}</td></tr>)}</tbody></table></TableScroll>
        {assignments.length === 0 && <p>{canAssign ? "No pieces assigned yet. Sewers can choose their own quantities from the shared queue." : "You have not claimed pieces from this order yet."}</p>}
        {!closed && assignments.filter(a=>!canAssign||!reportSewer||a.employee_id===reportSewer).map(assignment => {
          const toHand = assignment.quantity - totals(assignment.id, "handoff");
          const toSew = totals(assignment.id, "handoff") - totals(assignment.id, "completion");
          return <div key={assignment.id} className="sewing-actions">
            {role==="admin"&&!assignment.pay_on_assignment&&<form className="sewing-form" onSubmit={event=>void save(event,"convert",task.id,assignment.id)}><b>Use assigned pieces for pay</b><p>Convert this unpaid assignment. Existing payroll stays locked.</p><input type="hidden" name="quantity" value={assignment.quantity}/><p>Choose Regular or Promo later in Payroll Work review.</p><label>Conversion reason<input required name="notes" maxLength={1000} disabled={busy}/></label><button disabled={busy} className="filter-button">Use assignment pay</button></form>}
            {canAssign && toHand > 0 && <form className="sewing-form" onSubmit={event => void save(event, "handoff", task.id, assignment.id)}><b>Hand over to {employeeName(assignment.employee_id)}</b><label>Ready-to-sew pieces<input name="quantity" type="number" min={1} max={toHand} step={1} required disabled={busy || !ready}/></label><label>Handoff note<input name="notes" maxLength={1000} disabled={busy || !ready}/></label><button className="filter-button" disabled={busy || !ready}>Record handoff</button>{!ready && <small>Waiting for earlier production stages.</small>}</form>}
            {role === "sewer" && assignment.employee_id === userId && toSew > 0 && <form className="sewing-form" onSubmit={event => void save(event, "completion", task.id, assignment.id)}><b>Your sewing output</b><label>Work date<input name="work_date" type="date" required defaultValue={manilaToday()} max={manilaToday()} disabled={busy}/></label><label>Pieces encoded<input name="quantity" type="number" min={1} max={1000000} step={1} required disabled={busy || !ready}/></label><label>Price tier<select name="pricing_mode" defaultValue="regular" required disabled={busy || !ready}><option value="regular">Regular price</option><option value="promo">Promo price</option></select></label><label>Output note<input name="notes" maxLength={1000} disabled={busy}/></label><button className="primary-button" disabled={busy || !ready}>Submit output for review</button><small>Over-encoded quantities stay visible for correction and cannot enter payroll.</small></form>}
            {role === "sewer" && assignment.employee_id === userId && totals(assignment.id, "completion") > 0 && <details><summary>Record rework (excluded from piece pay by default)</summary><form className="sewing-form" onSubmit={event => void save(event, "rework", task.id, assignment.id)}><label>Pieces corrected<input name="quantity" type="number" min={1} max={totals(assignment.id, "completion")} step={1} required disabled={busy || !ready}/></label><label>Correction reason<input name="notes" maxLength={1000} required disabled={busy}/></label><button className="filter-button" disabled={busy || !ready}>Record rework</button></form></details>}
          </div>;
        })}
        {history.length > 0 && <details className="sewing-history"><summary>Handoff and output history ({history.length})</summary><TableScroll className="table-wrap" aria-label="Handoff and output history"><table><thead><tr><th>DATE</th><th>SEWER</th><th>ACTION</th><th>PIECES</th><th>RECORDED BY</th><th>NOTE</th></tr></thead><tbody>{history.map(entry => <tr key={entry.id}><td>{new Date(entry.created_at).toLocaleString("en-PH", { timeZone: "Asia/Manila" })}</td><td>{employeeName(assignments.find(a => a.id === entry.assignment_id)!.employee_id)}</td><td>{entry.kind}</td><td>{entry.quantity}</td><td>{employeeName(entry.recorded_by)}</td><td>{entry.notes}</td></tr>)}</tbody></table></TableScroll></details>}
        <p className="workflow-hint">Sewing moves to completed when all {item.quantity} pieces are recorded. Admin reviews each sewer’s output separately in Payroll; QC remains a separate inspection.</p>
        </div>}
      </section>;
    })}</details>)}</>}</div>}
  </div>;
}
