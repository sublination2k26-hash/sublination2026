"use client";

import { SearchableList } from "@/components/ui/searchable-list";
import { isWaitingForCutting } from "@/lib/cutting-queue";
import { createWorkspaceHistory } from "@/lib/workspace-navigation";
import { useRouter } from "next/navigation";
import { facebookAccountOptions } from "@/lib/facebook-account-options";
import { pricingServices } from "@/lib/product-pricing";
import { groupByOrder, readAllRows, withWorkspaceTimeout } from "@/lib/workspace-loading";
import { PlayerList } from "@/components/orders/player-list";
import { DeletedOrderBackups } from "@/components/orders/deleted-order-backups";
import { MarkReady } from "@/components/orders/mark-ready";
import { PieceReleases } from "@/components/orders/piece-releases";
import { PaymentForm, type PaymentInput } from "@/components/payments/payment-form";
import { ArtistWorkTracking } from "@/components/payroll/artist-work-tracking";
import { SewerPayReport } from "@/components/payroll/sewer-pay-report";
import { CustomerPaymentHistory } from "@/components/payments/customer-payment-history";
import { PaymentDueDate } from "@/components/payments/payment-due-date";
import { customerPaymentSummaries, paymentTracking, paymentRecordGroup, downPayment } from "@/lib/payment-tracking";
import { BrandLogo } from "@/components/ui/brand-logo";
import { useAppDialogs } from "@/components/ui/app-dialog-provider";
import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, ArrowRight, Bell, Check, ChevronDown, CircleDollarSign, Clock3, FileText, Layers3, LogOut, MessageSquare, Package, Pencil, Plus, Search, Shirt, Sparkles, Trash2, Users, WandSparkles, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { ExcelExport } from "@/components/ui/excel-export";
import "@/components/orders/artwork-attachments.css";
import "@/components/orders/grouped-orders.css";
import { MobileNavigation } from "@/components/layout/mobile-navigation";
import { ProductionStageBoard } from "@/components/production/production-stage-board";
import { StageDamageLog } from "@/components/production/stage-damage-log";
import { workspaceNavigation } from "@/components/layout/navigation";
import { ActivityCalendar } from "@/components/orders/activity-calendar";
import { OrderForm, type OrderData } from "@/components/orders/order-form";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import type { AppRole } from "@/lib/auth/permissions";
import { defectComponents, getDefectOptions } from "@/lib/defect-options";
import { saveDefectReturn, type DefectReturnProgress } from "@/lib/defect-return";
import { createOrderOnce, saveOrderSewerAssignments, type OrderSubmissionProgress } from "@/lib/order-submission";

type Stage = "Cancelled" | "Layout" | "Printing" | "Heat press" | "Cutting" | "Sewing" | "Quality check" | "Ready for release" | "Released";
const allProductionStages: Stage[] = ["Layout","Printing","Heat press","Cutting","Sewing","Quality check","Ready for release","Released"];
const stagesByRole: Record<AppRole,Stage[]> = { admin:allProductionStages, front_desk:allProductionStages, artist:["Layout"], printing:["Printing"], heat_press:["Heat press"], cutter:["Cutting"], sewer:["Sewing"], qc:["Quality check"] };
function canManageProductionStage(role:AppRole,stage:Stage){return role==="admin"||(stage==="Layout"&&role==="artist")||(stage==="Printing"&&role==="printing")||(stage==="Heat press"&&role==="heat_press")||(stage==="Cutting"&&role==="cutter")||(stage==="Sewing"&&role==="sewer")||(stage==="Quality check"&&role==="qc");}
type Payment = { id: string; amount: number; date: string; method: string; note: string; kind: string; recordedAt: string };
type ProductionTaskStatus = "pending" | "in_progress" | "completed" | "returned_for_correction" | "blocked";
type Defect = {id:string;category:string;description:string;status:"Open"|"Corrected";date:string;returnStage?:string|null;destination?:string|null;action?:string|null;component?:string|null;approved?:boolean};
type QcChecks = { quantity: boolean; sizes: boolean; personalization: boolean; printQuality: boolean; condition: boolean };
type ProductType = "full_garment" | "print_only" | "service";
type CatalogProduct = { id: string; name: string; category: string; production_type: ProductType; production_service?: string | null; base_price: number; active: boolean };
type Order = { teamRoot?: string; teamSource?: string; priceItems: {name:string;quantity:number;unitPrice:number}[]; itemCount: number; productionService?: string; customerId: string; paymentDue: string; status: string; id: string; dbId: string; productId?: string; itemId?: string; activeTaskId?: string; activeTaskStatus?: ProductionTaskStatus; activeTaskStartedAt?: string | null; productionTasks: { id: string; stage: string; status: ProductionTaskStatus; startedAt: string | null; completedAt: string | null }[]; qcId?: string; customer: string; phone: string; item: string; productType: string; qty: number; due: string; stage: Stage; total: number; payments: Payment[]; names: string; notes: string; qcApproved: boolean; qcChecks: QcChecks; defects: Defect[]; releaseException?: string; created: string };

type AppNotification = { id:string; order_id:string; title:string; message:string; created_at:string; read_at:string|null };
const roleLabels: Record<AppRole,string> = { admin:"Admin / Owner", front_desk:"Front Desk", artist:"Artist / Layout Designer", printing:"Printing Staff", heat_press:"Heat Press Staff", cutter:"Cutter", sewer:"Sewer", qc:"Quality Control (QC)" };
const money = (n: number) => `₱${n.toLocaleString("en-PH", { maximumFractionDigits: 2 })}`;
const stages: Stage[] = ["Layout", "Printing", "Heat press", "Cutting", "Sewing", "Quality check", "Ready for release", "Released"];
const stageOrder = ["layout","printing","heat_press","cutting","sewing","qc"];
const stageLabels: Record<string,Stage> = {layout:"Layout",printing:"Printing",heat_press:"Heat press",cutting:"Cutting",sewing:"Sewing",qc:"Quality check"};
const productionReportStages=[{key:"layout",label:"Layout"},{key:"printing",label:"Printing"},{key:"heat_press",label:"Heat press"},{key:"cutting",label:"Cutting"},{key:"sewing",label:"Sewing"}];
const productionTaskStatuses:ProductionTaskStatus[]=["pending","in_progress","completed","returned_for_correction","blocked"];
const productionTaskStatusLabels:Record<ProductionTaskStatus,string>={pending:"Pending",in_progress:"In progress",completed:"Completed",returned_for_correction:"Returned for correction",blocked:"Blocked"};
const dbMethod: Record<string,string> = { Cash:"cash", GCash:"gcash", "Bank transfer":"bank_transfer", Card:"card", Other:"other" };
const uiMethod: Record<string,string> = { cash:"Cash", gcash:"GCash", bank_transfer:"Bank transfer", card:"Card", other:"Other" };
const defectKeys: Record<string,string> = { "Order information":"order_information", "Wrong name / text":"wrong_name", "Design / artwork":"design", Printing:"printing", Pressing:"pressing", Cutting:"cutting", "Wrong size":"wrong_size", Sewing:"sewing", Billing:"billing", Material:"material", "Customer design change":"customer_change", "Missing piece":"missing_piece", Other:"other" };

async function loadSharedDashboard(supabase: ReturnType<typeof createClient>) {
  const [orderResult, customerResult, productResult] = await Promise.all([
    supabase.from("orders").select("id,order_number,customer_id,order_date,due_date,status,total,notes,created_at,release_exception_reason").order("created_at", { ascending: false }),
    supabase.from("customers").select("id,full_name,phone,facebook_account").order("full_name"),
    supabase.from("products").select("id,name,category,production_type,production_service,base_price,active").eq("active", true).order("name"),
  ]);
  const { data: orderRows, error: orderError } = orderResult;
  if (orderError) throw orderError;
  const orderIds = (orderRows ?? []).map(row => row.id);
  const [itemResult, paymentResult, taskResult, defectResult, qcResult] = await Promise.all([
    orderIds.length ? supabase.from("order_items").select("id,order_id,product_id,product_name,production_type,quantity,unit_price,customization,notes,created_at").in("order_id", orderIds) : Promise.resolve({data:[],error:null}),
    orderIds.length ? readAllRows((from,to)=>supabase.from("payments").select("id,order_id,amount,method,reference_number,notes,received_at,payment_on,payment_kind").in("order_id", orderIds).order("payment_on").order("received_at").order("id").range(from,to)).then(data=>({data,error:null})) : Promise.resolve({data:[],error:null}),
    orderIds.length ? supabase.from("production_tasks").select("id,order_id,order_item_id,stage,status,started_at,completed_at,created_at").in("order_id", orderIds) : Promise.resolve({data:[],error:null}),
    orderIds.length ? supabase.from("defects").select("id,order_id,category,description,correction_status,created_at,return_stage,return_destination,required_action,affected_component,approval_to_resume").in("order_id", orderIds).order("created_at") : Promise.resolve({data:[],error:null}),
    orderIds.length ? supabase.from("qc_inspections").select("id,order_id,status,quantity_verified,sizes_verified,personalization_verified,print_quality_verified,condition_verified,notes,inspected_at").in("order_id", orderIds).order("inspected_at", {ascending:false}) : Promise.resolve({data:[],error:null}),
  ]);
  const missingReturnDestination = Boolean(defectResult.error?.message?.includes("return_destination"));
  const defectFallback = missingReturnDestination && orderIds.length
    ? await supabase.from("defects").select("id,order_id,category,description,correction_status,created_at,return_stage,required_action,affected_component,approval_to_resume").in("order_id", orderIds).order("created_at")
    : null;
  for (const result of [customerResult,productResult,itemResult,paymentResult,taskResult,qcResult]) if (result.error) throw result.error;
  if (defectFallback?.error) throw defectFallback.error;
  if (defectResult.error && !missingReturnDestination) throw defectResult.error;
  const customers = customerResult.data ?? [];
  const products = (productResult.data ?? []) as CatalogProduct[];
  const items = itemResult.data ?? [];
  const payments = paymentResult.data ?? [];
  const tasks = taskResult.data ?? [];
  const defects = defectFallback?.data ?? defectResult.data ?? [];
  const inspections = qcResult.data ?? [];
  const customerById = new Map(customers.map(row => [row.id, row]));
  const itemsByOrder = groupByOrder(items);
  const tasksByOrder = groupByOrder(tasks);
  const paymentsByOrder = groupByOrder(payments);
  const defectsByOrder = groupByOrder(defects);
  const inspectionsByOrder = groupByOrder(inspections);
  const mapped: Order[] = (orderRows ?? []).map(row => {
    const customer = customerById.get(row.customer_id);
    const orderItems = (itemsByOrder.get(row.id) ?? []).sort((a,b) => Number((a.customization as Record<string, unknown>)?.intake_index ?? 0) - Number((b.customization as Record<string, unknown>)?.intake_index ?? 0) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    const item = orderItems[0];
    const orderTasks = (tasksByOrder.get(row.id) ?? []).sort((a,b) => stageOrder.indexOf(a.stage)-stageOrder.indexOf(b.stage));
    const inspection = inspectionsByOrder.get(row.id)?.[0];
    const customization = item?.customization && typeof item.customization === "object" ? item.customization as Record<string,string> : {};
    const activeTask = orderTasks.find(value => value.status !== "completed");
    const stage: Stage = row.status === "cancelled" ? "Cancelled" : row.status === "released" ? "Released" : row.status === "ready_for_release" || (!activeTask && inspection?.status === "approved") ? "Ready for release" : row.status === "quality_check" || activeTask?.stage === "qc" ? "Quality check" : stageLabels[activeTask?.stage ?? "layout"] ?? "Layout";
    return {
      teamRoot: customization.team_root_order_number, teamSource: customization.team_source_order_number, priceItems: orderItems.map(entry=>({name:entry.product_name,quantity:entry.quantity,unitPrice:Number(entry.unit_price)})), itemCount: orderItems.length, id: row.order_number, dbId: row.id, customerId:row.customer_id,status:row.status,paymentDue:customization.payment_due_date??"", productId:item?.product_id ?? undefined, itemId: item?.id, activeTaskId: activeTask?.id, activeTaskStatus: activeTask?.status as ProductionTaskStatus | undefined, activeTaskStartedAt: activeTask?.started_at ?? null, productionTasks: orderTasks.map(value=>({id:value.id,stage:value.stage,status:value.status as ProductionTaskStatus,startedAt:value.started_at,completedAt:value.completed_at})), qcId: inspection?.id,
      customer: customer?.full_name ?? "Unknown customer", phone: customer?.phone ?? "", item: orderItems.map(entry => {
        const details = entry.customization as Record<string, string>;
        return `${orderItems.length > 1 ? `${entry.quantity} × ` : ""}${details?.garment ? `${details.garment} · ` : ""}${entry.product_name}`;
      }).join(" + "),
      productionService: customization.production_service, productType: item?.production_type ?? "full_garment", qty: (itemsByOrder.get(row.id) ?? []).reduce((sum, entry) => sum + entry.quantity, 0), due: row.due_date ?? "", stage,
      total: Number(row.total), payments: (paymentsByOrder.get(row.id) ?? []).map(value => ({id:value.id,amount:Number(value.amount),date:value.payment_on,kind:value.payment_kind,recordedAt:value.received_at,method:uiMethod[value.method] ?? value.method,note:value.notes ?? value.reference_number ?? "Payment"})),
      names: customization.names ?? "", notes: row.notes ?? item?.notes ?? "", qcApproved: inspection?.status === "approved",
      qcChecks: {quantity:inspection?.quantity_verified ?? false,sizes:inspection?.sizes_verified ?? false,personalization:inspection?.personalization_verified ?? false,printQuality:inspection?.print_quality_verified ?? false,condition:inspection?.condition_verified ?? false},
      defects: (defectsByOrder.get(row.id) ?? []).map(value => ({id:value.id,category:value.category.replaceAll("_"," "),description:value.description,status:value.correction_status === "completed" ? "Corrected" : "Open",date:value.created_at.slice(0,10),returnStage:value.return_stage,destination:"return_destination" in value?value.return_destination:value.return_stage,action:value.required_action,component:value.affected_component,approved:value.approval_to_resume})),
      releaseException: row.release_exception_reason ?? undefined, created: row.order_date,
    };
  });
  return {orders:mapped,customers:customers.map(value=>({id:value.id,name:value.full_name,phone:value.phone ?? "",facebook:value.facebook_account ?? "",orders:0,spent:0})),products};
}
async function loadWorkspace() {
  const supabase = createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!user) return null;
  const { data: account, error: profileError } = await supabase.from("profiles").select("full_name,role,active").eq("id", user.id).maybeSingle();
  if (profileError) throw profileError;
  if (!account?.active) throw new Error("Your employee profile is inactive.");
  const data = await loadSharedDashboard(supabase);
  return { account: { full_name: account.full_name, role: account.role as AppRole }, data };
}
export default function Home() {
  const { alert: showAlert, confirm } = useAppDialogs();
  const router = useRouter();
  const workspaceRequest = useRef<{ attempt: number; promise: Promise<Awaited<ReturnType<typeof loadWorkspace>>> } | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [workspaceError, setWorkspaceError] = useState("");
  const savePaymentDue=async(order:Order,value:string)=>{
    if(profile?.role!=="admin"&&profile?.role!=="front_desk")throw new Error("Only admin or front desk can set payment due dates.");
    if(!order.itemId)throw new Error("No order item was found for this order.");
    const db=createClient();
    const {data:item,error:readError}=await db.from("order_items").select("customization").eq("id",order.itemId).single();
    if(readError)throw new Error(readError.message);
    const {error}=await db.from("order_items").update({customization:{...(item.customization as Record<string,unknown>),payment_due_date:value||null}}).eq("id",order.itemId).select("id").single();
    if(error)throw new Error(error.message);
    await refreshSharedData();
    flash("Payment due date saved.");
  };
  const orderSubmission=useRef<{requestId:string;progress:OrderSubmissionProgress}|null>(null);
  const defectSubmission = useRef<{requestId:string;progress:DefectReturnProgress}|null>(null);
  const [orders,setOrders]=useState<Order[]>([]); const [extraCustomers,setExtraCustomers]=useState<{id:string;name:string;phone:string;facebook:string;orders:number;spent:number}[]>([]); const [products,setProducts]=useState<CatalogProduct[]>([]); const [view,setView]=useState("Overview"); const [query,setQuery]=useState(""); const [selected,setSelected]=useState<string|null>(null); const [modal,setModal]=useState<"order"|"edit"|"payment"|"customer"|"defect"|null>(null); const [notice,setNotice]=useState(""); const [notifications,setNotifications]=useState<AppNotification[]>([]); const [notificationsOpen,setNotificationsOpen]=useState(false);
  const [paymentCustomer,setPaymentCustomer]=useState("");
  const [profile,setProfile]=useState<{full_name:string;role:AppRole}|null>(null); const [profileLoaded,setProfileLoaded]=useState(false); const [isAdmin,setIsAdmin]=useState(false);
  const [readyFormOpen,setReadyFormOpen]=useState(false);
  const advancePending=useRef(false);
  const [advancing,setAdvancing]=useState(false);
  const refreshSharedData=async()=>{const supabase=createClient();const data=await withWorkspaceTimeout(loadSharedDashboard(supabase));setOrders(data.orders);setExtraCustomers(data.customers);setProducts(data.products);};
  const loadNotifications=async()=>{const {data}=await createClient().from("notifications").select("id,order_id,title,message,created_at,read_at").order("created_at",{ascending:false}).limit(25);if(data)setNotifications(data as AppNotification[]);};
  const markNotificationRead=async(n:AppNotification)=>{if(!n.read_at){const now=new Date().toISOString();await createClient().from("notifications").update({read_at:now}).eq("id",n.id);setNotifications(items=>items.map(item=>item.id===n.id?{...item,read_at:now}:item));}const order=orders.find(item=>item.dbId===n.order_id);if(order)setSelected(order.id);setNotificationsOpen(false);};
  useEffect(() => {
    let active = true;
    setProfileLoaded(false);
    setWorkspaceError("");
    // Reuse the same request during development Strict Mode's effect replay.
    if (!workspaceRequest.current || workspaceRequest.current.attempt !== loadAttempt) {
      workspaceRequest.current = { attempt: loadAttempt, promise: withWorkspaceTimeout(loadWorkspace()) };
    }
    workspaceRequest.current.promise.then(result => {
      if (!active) return;
      if (!result) { router.replace("/login"); return; }
      const { account, data } = result;
      const role = account.role;
      const requestedView = new URLSearchParams(window.location.search).get("view");
      const roleViews = role === "admin" ? ["Overview","Orders","Production","Payments","Customers","Job orders","Reports","Design library"]
        : role === "front_desk" ? ["Overview","Orders","Production","Payments","Customers","Job orders","Reports"]
        : ["Production","Job orders",...(role === "artist" ? ["Design library"] : [])];
      setSelected(new URLSearchParams(window.location.search).get("order"));
      setProfile(account);
      setIsAdmin(role === "admin");
      setView(requestedView && roleViews.includes(requestedView) ? requestedView : (role === "admin" || role === "front_desk" ? "Overview" : "Production"));
      setOrders(data.orders); setExtraCustomers(data.customers); setProducts(data.products);
    }).catch(error => {
      if (active) setWorkspaceError(error instanceof Error ? error.message : typeof error === "object" && error !== null && "message" in error ? String(error.message) : "Could not load shared Supabase data.");
    }).finally(() => { if (active) setProfileLoaded(true); });
    return () => { active = false; };
  }, [loadAttempt, router]);
  useEffect(()=>{if(profileLoaded)void loadNotifications();},[profileLoaded]);
  const scopedOrders=useMemo(()=>profile&&(profile.role==="admin"||profile.role==="front_desk")?orders:profile?orders.filter(order=>stagesByRole[profile.role].includes(order.stage)):[],[orders,profile]);
  const visible=useMemo(()=>(view==="Job orders"?orders:scopedOrders).filter(o=>`${o.id} ${o.customer} ${o.item} ${o.stage}`.toLowerCase().includes(query.toLowerCase())),[scopedOrders,orders,view,query]);
  const unreadNotificationCount=notifications.filter(item=>!item.read_at).length;
  const current=orders.find(o=>o.id===selected); const active=orders.filter(o=>o.stage!=="Released"&&o.status!=="cancelled").length; const collected=orders.reduce((a,o)=>a+o.payments.reduce((b,p)=>b+p.amount,0),0); const dueTotal=orders.reduce((a,o)=>a+Math.max(o.total-o.payments.reduce((b,p)=>b+p.amount,0),0),0);
  const flash=(s:string)=>{setNotice(s);setTimeout(()=>setNotice(""),3000)};
  const signOut=async()=>{const {error}=await createClient().auth.signOut();if(error){flash(`Could not sign out: ${error.message}`);return;}window.location.replace("/login");};
  const reportError=(error:unknown)=>{const detail=error instanceof Error?error.message:typeof error==="object"&&error!==null&&"message" in error&&typeof error.message==="string"?error.message:"Supabase could not save this change.";flash(detail);};
  const updateProductionTaskStatus=async(order:Order,status:ProductionTaskStatus)=>{if(!order.activeTaskId)return;if(!profile||!canManageProductionStage(profile.role,order.stage)){flash("Your account is not assigned to this production stage.");return;}if(status==="completed")return;try{const supabase=createClient();const {data:{user}}=await supabase.auth.getUser();if(!user)throw new Error("Sign in again to record the employee who started this task.");const now=new Date().toISOString();const startedAt=status==="in_progress"?(order.activeTaskStartedAt??now):order.activeTaskStartedAt??null;const {error}=await supabase.from("production_tasks").update({status,started_at:startedAt,...(status==="in_progress"?{started_by:user.id}:{}),completed_at:null,updated_at:now}).eq("id",order.activeTaskId);if(error)throw error;await refreshSharedData();flash(`${order.id} stage status updated to ${status.replaceAll("_"," ")}.`);}catch(error){reportError(error);}};
  const advance=async(o:Order)=>{if(advancePending.current)return "A production update is already in progress.";advancePending.current=true;setAdvancing(true);try{const supabase=createClient();if(o.stage!=="Ready for release"&&o.stage!=="Released"&&(!profile||!canManageProductionStage(profile.role,o.stage))){throw new Error("Your account is not assigned to this production stage.");}if(o.stage==="Quality check"){if(!Object.values(o.qcChecks).every(Boolean)){throw new Error("Complete all five QC checks before approval.");}if(o.defects.some(d=>d.status!=="Corrected"||!d.approved)){throw new Error("Complete correction and approve every defect before QC approval.");}const {error}=await supabase.rpc("approve_dashboard_qc",{p_order_id:o.dbId});if(error)throw error;await refreshSharedData();flash("QC approved. The order is ready for release.");return;}if(["ready_for_release","released","cancelled"].includes(o.status))throw new Error("This order is no longer in production.");if(!o.activeTaskId)throw new Error("No active production task is attached to this order.");const {data:{user}}=await supabase.auth.getUser();if(!user)throw new Error("Sign in again to record the employee who completed this task.");const now=new Date().toISOString();const result=await supabase.from("production_tasks").update({status:"completed",started_at:o.activeTaskStartedAt??now,completed_at:now,completed_by:user.id,updated_at:now}).eq("id",o.activeTaskId).neq("status","completed");if(result.error)throw result.error;await refreshSharedData();if(profile?.role==="artist"){setSelected(null);setView("Production");}flash(`${o.id}: ${o.stage} task completed.`);}catch(error){return typeof error==="object"&&error!==null&&"message" in error&&typeof error.message==="string"?error.message:"Could not complete this production step.";}finally{advancePending.current=false;setAdvancing(false);}};
  const addOrder=async(data:OrderData)=>{try{if(data.files.length&&profile?.role!=="admin"&&profile?.role!=="artist")throw new Error("Only admins and artists can attach artwork.");const supabase=createClient();if(orderSubmission.current?.requestId!==data.requestId)orderSubmission.current={requestId:data.requestId,progress:{}};const dbId=await createOrderOnce(orderSubmission.current.progress,async()=>{const {data:createdId,error}=await supabase.rpc("create_catalog_order_items",{p_customer_name:data.customer,p_phone:data.phone,p_facebook_account:data.facebook,p_items:data.items.map((item,index)=>({product_id:item.productId,quantity:item.qty,garment:item.garment,notes:item.notes,roster:index===0?data.roster:[],names:index===0?data.roster.map(r=>`${r.name} #${r.number} ${r.size}`).filter(Boolean).join("\n"):item.notes})),p_due_date:data.due||null,p_payment_due_date:data.paymentDue||null,p_deposit:data.deposit,p_deposit_date:data.depositDate,p_notes:data.notes});if(error)throw error;if(!createdId)throw new Error("Order creation did not return an ID.");return createdId;});const {data:item,error:itemError}=await supabase.from("order_items").select("id").eq("order_id",dbId).eq("customization->>intake_index","0").single();
    if(itemError)throw itemError;
    await saveOrderSewerAssignments(data.sewingAssignments,async()=>{
      const {data:task,error}=await supabase.from("production_tasks").select("id").eq("order_id",dbId).eq("order_item_id",item.id).eq("stage","sewing").single();
      if(error||!task)throw new Error("Order saved, but no sewing task was found for item 1. Check its production service before assigning sewers.");
      return task.id;
    },async(taskId,assignment)=>{
      const {error}=await supabase.rpc("record_sewing_action",{p_action:"assign",p_task_id:taskId,p_assignment_id:null,p_employee_id:assignment.employeeId,p_quantity:assignment.quantity,p_notes:assignment.notes,p_request_id:assignment.requestId});
      if(error)throw new Error("Order saved, but sewer assignment needs to finish. Retry saving: "+error.message);
    });const {data:{user}}=await supabase.auth.getUser();for(const file of data.files){const path=`${dbId}/${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g,"_")}`;const {error:uploadError}=await supabase.storage.from("design-files").upload(path,file);if(uploadError)throw uploadError;const {error:recordError}=await supabase.from("design_files").insert({order_id:dbId,order_item_id:item.id,storage_path:path,file_name:file.name,file_kind:"reference",uploaded_by:user?.id});if(recordError)throw recordError;}const refreshed=await loadSharedDashboard(supabase);setOrders(refreshed.orders);setExtraCustomers(refreshed.customers);setProducts(refreshed.products);setModal(null);setSelected(refreshed.orders.find(o=>o.dbId===dbId)?.id??null);const savedOrder=refreshed.orders.find(o=>o.dbId===dbId);if(savedOrder?.productionTasks.some(task=>task.stage==="sewing")){router.push(`/sewing?order=${dbId}`);}flash(data.sewingAssignments.length?"Job order saved and assigned to the selected sewers.":"Job order saved. It is available to all sewers in the shared sewing queue.");}catch(error){reportError(error);}};
  const saveOrderEdit=async(id:string,data:{customer:string;phone:string;productId:string;qty:number;due:string;names:string;notes:string})=>{
    if(!isAdmin)throw new Error("Only admins can edit orders.");
    const order=orders.find(item=>item.id===id);
    if(!order)throw new Error("Order not found. Refresh and try again.");
    const {error}=await createClient().rpc("update_catalog_order",{p_order_id:order.dbId,p_customer_name:data.customer,p_phone:data.phone,p_product_id:data.productId||null,p_quantity:data.qty,p_due_date:data.due||null,p_names:data.names,p_notes:data.notes});
    if(error)throw error;
    await refreshSharedData();setModal(null);flash(`Order ${id} updated in Supabase.`);
  };
  const deleteOrder=async(order:Order)=>{
    if(!isAdmin)return;
    if(order.status!=="cancelled"){
      if(!await confirm(`Cancel ${order.id} for ${order.customer}? The order and its history will stay in the Cancelled folder. You can permanently delete it from there later.`, {
        title: "Cancel order",
        confirmLabel: "Cancel order",
        variant: "danger",
      }))return;
      try{
        const {data,error}=await createClient().from("orders").update({status:"cancelled",updated_at:new Date().toISOString()}).eq("id",order.dbId).select("id").single();
        if(error)throw error;
        if(!data)throw new Error("The order was not cancelled. Refresh and try again.");
        setOrders(previous=>previous.map(item=>item.dbId===order.dbId?{...item,status:"cancelled",stage:"Cancelled"}:item));
        await refreshSharedData();
        flash(`Order ${order.id} moved to Cancelled. Its records are preserved.`);
      }catch(error){reportError(error);}
      return;
    }
    if(!await confirm(`Permanently delete cancelled order ${order.id} for ${order.customer}? A backup will be saved before removing the order and its related records.`, {
      title: "Delete cancelled order",
      confirmLabel: "Delete permanently",
      variant: "danger",
    }))return;
    try{
      const {data,error}=await createClient().from("orders").delete().eq("id",order.dbId).select("id");
      if(error)throw error;
      if(!data?.length)throw new Error("Supabase did not delete the order. Check your admin role and migration.");
    }catch(error){
      const detail=error instanceof Error?error.message:typeof error==="object"&&error!==null&&"message" in error?String(error.message):"Supabase could not delete this order.";
      await showAlert(`Order ${order.id} was not deleted.\n\n${detail}`, { title: "Could not delete order" });
      return;
    }
    setOrders(previous=>previous.filter(item=>item.dbId!==order.dbId));
    setSelected(null);
    try{
      await refreshSharedData();
      flash(`Order ${order.id} deleted. Backup saved.`);
    }catch{
      await showAlert(`Order ${order.id} was deleted and backed up, but the workspace could not refresh. Reload the page to update the remaining records.`, {
        title: "Order deleted; refresh required",
      });
    }
  };
  const addPayment=async(payment:PaymentInput)=>{if(profile?.role!=="admin"&&profile?.role!=="front_desk")throw new Error("Only admin or front desk can record payments.");if(!current)throw new Error("Select an order first.");const {error}=await createClient().rpc("record_customer_payment",{p_order_id:current.dbId,p_amount:payment.amount,p_method:dbMethod[payment.method]??"other",p_kind:payment.kind,p_payment_on:payment.date,p_notes:payment.note,p_request_id:payment.requestId});if(error)throw error;await refreshSharedData();setModal(null);flash("Payment recorded. All earlier down payments remain in the customer history.");};
  const addDefect=async(data:{requestId:string;category:string;description:string;originStage:string;destination:string;action:string;component:string})=>{
    if(!current)return;
    if(defectSubmission.current?.requestId!==data.requestId){
      defectSubmission.current={requestId:data.requestId,progress:{inserted:false,routed:false}};
    }
    try{
      const supabase=createClient();
      await saveDefectReturn(defectSubmission.current.progress,{
        insert:async()=>{
          const {data:{user}}=await supabase.auth.getUser();
          if(!user)throw new Error("Sign in again to report this defect.");
          const {error}=await supabase.from("defects").insert({order_id:current.dbId,reported_by:user.id,category:defectKeys[data.category]??"other",description:data.description,origin_stage:data.originStage||null,return_stage:data.destination&&data.destination!=="front_desk"?data.destination:null,...(data.destination==="front_desk"?{return_destination:"front_desk"}:{}),required_action:data.action||null,affected_component:data.component||null});
          if(error)throw error;
        },
        route:async()=>{
          if(data.destination&&data.destination!=="front_desk"){
            const {error}=await supabase.rpc("return_order_to_stage",{p_order_id:current.dbId,p_stage:data.destination});
            if(error)throw error;
          }
        },
      });
      await refreshSharedData();
      setModal(null);
      flash(data.destination?`Defect recorded and routed to ${data.destination==="front_desk"?"Front Desk":stageLabels[data.destination]}.`:"Defect recorded for investigation; the current stage was not changed.");
    }catch(error){reportError(error);}
  };
  const updateDefectStatus=async(order:Order,id:string,status:"Open"|"Corrected")=>{try{const supabase=createClient();const {data:{user}}=await supabase.auth.getUser();const {error}=await supabase.from("defects").update({correction_status:status==="Corrected"?"completed":"pending",corrected_by:status==="Corrected"?user?.id:null,corrected_at:status==="Corrected"?new Date().toISOString():null,approval_to_resume:false}).eq("id",id);if(error)throw error;await refreshSharedData();}catch(error){reportError(error);}};
  const approveDefectToResume=async(id:string)=>{try{const supabase=createClient();const {data:{user}}=await supabase.auth.getUser();const {error}=await supabase.from("defects").update({approval_to_resume:true,qc_verified_by:user?.id,qc_verified_at:new Date().toISOString()}).eq("id",id).eq("correction_status","completed");if(error)throw error;await refreshSharedData();}catch(error){reportError(error);}};
  const updateQcCheck=async(order:Order,key:keyof QcChecks,value:boolean)=>{try{const supabase=createClient();const field={quantity:"quantity_verified",sizes:"sizes_verified",personalization:"personalization_verified",printQuality:"print_quality_verified",condition:"condition_verified"}[key];if(order.qcId){const {error}=await supabase.from("qc_inspections").update({[field]:value,inspected_at:new Date().toISOString()}).eq("id",order.qcId);if(error)throw error;}else{const {data:{user}}=await supabase.auth.getUser();const {error}=await supabase.from("qc_inspections").insert({order_id:order.dbId,inspected_by:user?.id,[field]:value});if(error)throw error;}await refreshSharedData();}catch(error){reportError(error);}};
  const addCustomer=async(name:string,phone:string,facebook:string)=>{try{const supabase=createClient();const {data:{user}}=await supabase.auth.getUser();const {error}=await supabase.from("customers").insert({full_name:name.trim(),phone:phone.trim()||null,facebook_account:facebook.trim()||null,created_by:user?.id});if(error)throw error;await refreshSharedData();setModal(null);flash("Customer saved to Supabase.");}catch(error){reportError(error);}};
  const saveOrderNotes=async(order:Order,notes:string)=>{try{const {error}=await createClient().from("orders").update({notes:notes||null,updated_at:new Date().toISOString()}).eq("id",order.dbId);if(error)throw error;await refreshSharedData();}catch(error){reportError(error);}};  const customers=customerPaymentSummaries(orders,extraCustomers);
  const allowedViews=profile?.role==="admin"?["Overview","Orders","Production","Payments","Customers","Products","Inventory","Document Routing","Employees","Payroll","Job orders","Reports","Design library"]:profile?.role==="front_desk"?["Overview","Orders","Production","Payments","Customers","Job orders","Reports"]:["Production","Job orders",...(profile?.role==="artist"?["Design library"]:[])];
  if(profile&&profile.role!=="admin")allowedViews.push("My Salary");
  if(profile&&["admin","front_desk","sewer"].includes(profile.role))allowedViews.push("Sewing assignments");
  const nav=[{name:"Sewing assignments",icon:Shirt},{name:"My Salary",icon:CircleDollarSign},{name:"Messages",icon:MessageSquare},{name:"Overview",icon:Layers3},{name:"Orders",icon:Shirt},{name:"Production",icon:Activity},{name:"Payments",icon:CircleDollarSign},{name:"Customers",icon:Users},{name:"Products",icon:Package},{name:"Inventory",icon:Package},{name:"Document Routing",icon:FileText},{name:"Employees",icon:Users},{name:"Payroll",icon:CircleDollarSign},{name:"Job orders",icon:FileText},{name:"Reports",icon:Activity}].filter(item=>item.name==="Messages"||allowedViews.includes(item.name)).sort((a,b)=>workspaceNavigation.findIndex(item=>item.label===a.name)-workspaceNavigation.findIndex(item=>item.label===b.name));
  const boardStages=(profile?stagesByRole[profile.role]:[]).filter(stage=>stage!=="Released");
  const productionReport=productionReportStages.map(stage=>{const tasks=orders.flatMap(order=>order.productionTasks).filter(task=>task.stage===stage.key);return {label:stage.label,...Object.fromEntries(productionTaskStatuses.map(status=>[status,tasks.filter(task=>task.status===status).length])) as Record<ProductionTaskStatus,number>};});
  const go=(name:string)=>{if(name==="Sewing assignments"&&allowedViews.includes(name)){router.push("/sewing");return;}if(name==="My Salary"&&profile&&profile.role!=="admin"){router.push("/salary");return;}if(name==="Messages"){router.push("/messages");return;}if(!allowedViews.includes(name))return;if(name==="Employees"){router.push("/employees");return;}if(name==="Payroll"){router.push("/payroll");return;}if(name==="Inventory"){router.push("/inventory");return;}if(name==="Document Routing"){router.push("/document-routing");return;}if(name==="Products"){router.push("/products");return;}setView(name);setSelected(null);};
  const workspaceHistory=useRef<ReturnType<typeof createWorkspaceHistory>|null>(null);
  const allowedHistoryViews=allowedViews.join("|");
  useEffect(()=>{
    if(!profileLoaded||!profile)return;
    const history=createWorkspaceHistory(window,profile.role==="admin"||profile.role==="front_desk"?"Overview":"Production",allowedHistoryViews.split("|"),next=>{
      setView(next.view);setSelected(next.order);setModal(null);setNotificationsOpen(false);
    });
    workspaceHistory.current=history;
    return ()=>{history.dispose();workspaceHistory.current=null;};
  },[profileLoaded,profile,allowedHistoryViews]);
  useEffect(()=>{workspaceHistory.current?.sync(view,selected);},[view,selected,profileLoaded,profile,allowedHistoryViews]);
  if(!profileLoaded)return <main className="login-screen"><div className="login-card">Loading your workspace...</div></main>;
  if(workspaceError)return <main className="login-screen"><div className="login-card"><h1>Workspace could not load</h1><p role="alert">{workspaceError}</p><button className="primary-button" onClick={()=>setLoadAttempt(value=>value+1)}>Try again</button></div></main>;
  if(!profile)return <main className="login-screen"><div className="login-card"><h1>Profile unavailable</h1><p>{notice||"Your active staff profile could not be loaded. Ask an admin to check your account role."}</p></div></main>;
  return <main className="shell"><MobileNavigation items={nav.map(item=>({label:item.name}))} active={selected?"Orders":view} name={profile.full_name} role={roleLabels[profile.role]} onNavigate={go}/><aside className="sidebar"><a className="brand" href="#" onClick={e=>{e.preventDefault();go(profile.role==="admin"||profile.role==="front_desk"?"Overview":"Production")}}><BrandLogo/><span>Subli-nation<br/><span className="brand-light">Printing System</span><small>PRODUCTION DESK</small></span></a><div className="shop-switch"><span className="shop-avatar">S</span><span className="shop-copy"><b>Shared workspace</b><small>Subli-nation Printing System</small></span><ChevronDown size={15}/></div><div className="nav-label">WORKSPACE</div><nav className="nav">{nav.map(({name,icon:Icon})=><button key={name} className={`nav-item ${view===name&&!selected?"active":""}`} onClick={()=>go(name)}><Icon size={17}/>{name}{name==="Orders"&&<span className="nav-count">{active}</span>}</button>)}</nav><div className="sidebar-bottom"><div className="profile"><div className="profile-avatar">{profile?.full_name.slice(0,2).toUpperCase()??".."}</div><div><b>{profile?.full_name??"Loading account"}</b><small>{profile?roleLabels[profile.role]:""}</small></div><button className="logout-button" type="button" onClick={()=>void signOut()} aria-label="Sign out" title="Sign out"><LogOut size={16}/></button></div></div></aside>
  <section className="main-area"><header className="topbar"><div className="breadcrumbs">Workspace <span>/</span> <b>{selected?"Order details":view}</b></div><div className="top-actions"><ThemeToggle/><label className="search"><Search size={15}/><input placeholder="Search orders, customers..." value={query} onChange={e=>setQuery(e.target.value)}/></label><div className="notification-wrap"><button className="icon-button" aria-label="Notifications" aria-expanded={notificationsOpen} onClick={()=>{setNotificationsOpen(value=>!value);void loadNotifications();}}><Bell size={17}/>{unreadNotificationCount>0&&<i className="notification-count">{unreadNotificationCount}</i>}</button>{notificationsOpen&&<section className="notification-popover"><div className="notification-heading"><b>Notifications</b><span>{unreadNotificationCount} unread</span></div>{notifications.length?notifications.map(item=><button type="button" className={`notification-entry ${item.read_at?"":"unread"}`} key={item.id} onClick={()=>void markNotificationRead(item)}><b>{item.title}</b><span>{item.message}</span><small>{new Date(item.created_at).toLocaleString("en-PH")}</small></button>):<p className="empty-inline">No notifications yet.</p>}</section>}</div>{selected&&current&&isAdmin&&<AdminOrderActions cancelled={current.status==="cancelled"} onEdit={()=>setModal("edit")} onDelete={()=>deleteOrder(current)}/>}</div></header><div className="content">{notice&&<div className="toast"><Check size={15}/>{notice}<button onClick={()=>setNotice("")}><X size={14}/></button></div>}
  {selected&&current?<><section className="panel"><div className="panel-heading"><h2>Client order &amp; add-on history</h2><button className="text-button" onClick={()=>go("Job orders")}>Back to job orders</button></div>{orders.filter(order=>{const root=current.teamRoot??current.teamSource??current.id;return order.id===root||(order.teamRoot??order.teamSource)===root;}).map(order=><button key={order.id} type="button" className="filter-button" aria-current={order.id===current.id?"page":undefined} onClick={()=>setSelected(order.id)}>{order.id} ? {order.qty} pcs ? {order.stage}</button>)}</section><PlayerList key={current.dbId} orderId={current.dbId} orderStatus={current.status} refreshToken={current} canAddMembers={["admin","front_desk","artist"].includes(profile.role)} onAdded={async orderNumber=>{await refreshSharedData();setSelected(orderNumber);flash("Additions saved. Extra production items have their own linked job order.");}} namesOnly={profile.role==="front_desk"} editable={profile.role==="admin"||profile.role==="front_desk"} onSaved={refreshSharedData}/><OrderDetails canViewSewing={["admin","front_desk","sewer"].includes(profile.role)} readyFormOpen={readyFormOpen} onReadyFormOpenChange={setReadyFormOpen} onReadySaved={refreshSharedData} order={current} isAdmin={isAdmin} onReleaseSaved={refreshSharedData} canViewPayments={profile.role==="admin"||profile.role==="front_desk"} onBack={()=>{setSelected(null);if(profile.role==="artist")setView("Production");}} onPayment={()=>setModal("payment")} onDefect={()=>setModal("defect")} onDefectStatus={(id,status)=>void updateDefectStatus(current,id,status)} onApproveDefect={id=>void approveDefectToResume(id)} onAdvance={()=>advance(current)} advancing={advancing} canAdvance={current.stage==="Ready for release"?(profile.role==="admin"||profile.role==="front_desk"):current.status!=="cancelled"&&current.stage!=="Released"&&canManageProductionStage(profile.role,current.stage)} onQcChange={(key,value)=>void updateQcCheck(current,key,value)} onPaymentDueChange={value=>savePaymentDue(current,value)} onEditNotes={notes=>void saveOrderNotes(current,notes)} canEditNotes={profile.role==="admin"||profile.role==="front_desk"} canUpdateTask={canManageProductionStage(profile.role,current.stage)} canManageArtwork={profile.role==="admin"||profile.role==="artist"} canUpdateDefects={profile.role!=="front_desk"} onTaskStatusChange={status=>void updateProductionTaskStatus(current,status)}/></>:view==="Overview"?<><div className="welcome"><div><div className="eyebrow"><span className="live-dot"/>SHARED WORKSPACE  ·  {new Date().toLocaleDateString("en-PH",{weekday:"long",month:"long",day:"numeric",year:"numeric"}).toUpperCase()}</div><h1>Your production, <em>in motion.</em></h1><p>Orders, payments and shop-floor work in one place.</p></div><button className="primary-button" onClick={()=>setModal("order")}><Plus size={17}/> New order</button></div><div className="metrics"><Metric title="Active orders" value={String(active).padStart(2,"0")} icon={<Shirt size={17}/>} color="mint" foot="Across all production stages"/><Metric title="Due for release" value={String(orders.filter(o=>o.stage==="Ready for release").length).padStart(2,"0")} icon={<Clock3 size={17}/>} color="peach" foot={`${orders.filter(o=>o.due<=new Date().toISOString().slice(0,10)&&o.stage!=="Released").length} due today or overdue`}/>{isAdmin&&<><Metric title="Payments collected" value={money(collected)} icon={<CircleDollarSign size={17}/>} color="lilac" foot="All recorded transactions"/><Metric title="Outstanding balance" value={money(dueTotal)} icon={<CircleDollarSign size={17}/>} color="blue" foot="Across active orders"/></>}</div><section className="panel production-panel"><div className="panel-heading"><div><div className="section-kicker">THE FLOOR</div><h2>Production pulse <span className="live-tag"><span/> LIVE</span></h2></div><button className="text-button" onClick={()=>go("Production")}>Full production board <ArrowRight size={15}/></button></div><div className="lanes">{["Layout","Printing","Heat press","Cutting","Sewing","Quality check"].map((stage,i)=>{const count=scopedOrders.filter(o=>o.stage===stage).length;return <div className="lane" key={stage}><div className="lane-head"><span>{stage}</span><b>{String(count).padStart(2,"0")}</b></div><div className="lane-track"><span style={{width:`${count?Math.min(100,30+count*23):4}%`,background:["#aa87ef","#ef9d73","#f0c76b","#74c5a6","#74c5a6","#7faae9"][i]}}/></div><small>{count?`${count} job${count>1?"s":""} in this stage`:"No jobs waiting"}</small></div>})}</div><div className="floor-foot"><span><span className="pulse-dot"/>{active} jobs moving across production</span><span>Shared across staff</span></div></section><OrderTable showPayments={profile.role==="admin"||profile.role==="front_desk"} orders={visible.slice(0,5)} onOpen={o=>setSelected(o.id)} isAdmin={isAdmin} onEdit={o=>{setSelected(o.id);setModal("edit")}} onDelete={deleteOrder} onViewAll={()=>go("Orders")} title="Orders to watch"/><div className="bottom-grid">{isAdmin&&<section className="panel collection-panel"><div className="section-kicker">MONEY IN</div><h2>Outstanding balances</h2><div className="collection-total">{money(dueTotal)} <span>across {orders.filter(o=>o.total>o.payments.reduce((n,p)=>n+p.amount,0)).length} orders</span></div><div className="balance-list">{orders.filter(o=>o.total>o.payments.reduce((n,p)=>n+p.amount,0)).slice(0,4).map(o=><button key={o.id} onClick={()=>setSelected(o.id)}><span><b>{o.customer}</b><small>{o.id}</small></span><b>{money(o.total-o.payments.reduce((n,p)=>n+p.amount,0))}</b><ArrowRight size={14}/></button>)}</div></section>}<section className="panel qc-panel"><div className="panel-heading compact-heading"><div><div className="section-kicker">FINAL CHECK</div><h2>QC attention</h2></div><span className="qc-count">{orders.filter(o=>o.stage==="Quality check").length}</span></div>{orders.filter(o=>o.stage==="Quality check"||o.stage==="Ready for release").slice(0,3).map(o=><button className="qc-item clickable" key={o.id} onClick={()=>setSelected(o.id)}><span className="qc-icon qc-ready"><Check size={15}/></span><span><b>{o.stage}: {o.customer}</b><small>{o.id}  ·  {o.qty} pcs</small></span><ArrowRight size={15}/></button>)}{!orders.some(o=>o.stage==="Quality check"||o.stage==="Ready for release")&&<p className="empty-inline">No orders waiting for QC or release.</p>}<div className="qc-note"><span><Check size={14}/></span><p>Orders can be released only after QC approval and full payment.</p></div></section></div></>:view==="Orders"?<>{isAdmin&&<DeletedOrderBackups/>}<PageHeading title="Orders" subtitle="Create, review and track every customer job." action={()=>setModal("order")}/><OrderTable showPayments={profile.role==="admin"||profile.role==="front_desk"} orders={visible} onOpen={o=>setSelected(o.id)} isAdmin={isAdmin} onEdit={o=>{setSelected(o.id);setModal("edit")}} onDelete={deleteOrder} onViewAll={()=>{}} title="All orders"/></>:view==="Production"?<><PageHeading title="Production board" subtitle="Track layout, printing, heat press, cutting, sewing and QC."/>{profile.role==="cutter"&&<section className="panel"><div className="panel-heading"><div><div className="section-kicker">UPCOMING CUTTING WORK</div><h2>Waiting for cutting</h2></div></div><p>These jobs include cutting and are still in earlier production stages. Open a job to view its instructions. Cutting becomes available when earlier stages are complete.</p>{orders.filter(isWaitingForCutting).filter(o=>`${o.id} ${o.customer} ${o.item}`.toLowerCase().includes(query.toLowerCase())).map(o=><button type="button" className="job-card" key={o.id} onClick={()=>setSelected(o.id)}><small>{o.id}</small><b>{o.customer}</b><span>{o.item}</span><div>{o.qty} pcs <span>Due {o.due||"not set"}</span></div><em>Current stage: {o.stage}</em></button>)}{!orders.some(isWaitingForCutting)&&<p>No upcoming cutting jobs.</p>}</section>}<section className="panel correction-queue"><h2>Returned for correction</h2>{scopedOrders.filter(isReturnedJob).map(o=><button className="job-card correction-card" key={o.id} onClick={()=>setSelected(o.id)}><strong>Needs correction ? {o.id}</strong><b>{o.customer}</b><span>{o.item}</span>{o.defects.filter(d=>d.status!=="Corrected"||!d.approved).map(d=><span key={d.id}>{d.description}</span>)}</button>)}{!scopedOrders.some(isReturnedJob)&&<p>No returned jobs.</p>}</section><ProductionStageBoard stages={boardStages} orders={scopedOrders.filter(o=>!isReturnedJob(o))} onSelect={setSelected}/></>:view==="Payments"?<><PageHeading title="Payments" subtitle="Every down payment and follow-up payment keeps its own date and amount."/><CustomerPaymentHistory key={paymentCustomer} orders={orders} initialCustomerId={paymentCustomer} onOpen={setSelected}/></>:view==="Customers"?<><PageHeading title="Customers" subtitle="Customer directory and lifetime order history."/><div style={{display:"flex",justifyContent:"flex-end",marginBottom:16}}><ExcelExport title="Customers" columns={[{header:"Customer",width:30},{header:"Contact number",width:24},{header:"Facebook account",width:36},{header:"Orders",width:12,format:"0"},{header:"Order value (PHP)",width:22,format:"#,##0.00"},{header:"Downpayment (PHP)",width:22,format:"#,##0.00"},{header:"Total paid (PHP)",width:22,format:"#,##0.00"},{header:"Balance (PHP)",width:20,format:"#,##0.00"},{header:"Overdue (PHP)",width:20,format:"#,##0.00"},{header:"Overdue orders",width:16},{header:"Next payment due",width:20}]} rows={customers.map(c=>[c.name,c.phone,c.facebook??"",c.orders,c.spent,c.downpayment,c.paid,c.balance,c.overdue,c.overdueOrders,c.nextPaymentDue])}/></div><section className="panel"><SearchableList className="table-wrap"><table><thead><tr><th>CUSTOMER</th><th>CONTACT NUMBER</th><th>FACEBOOK ACCOUNT</th><th>ORDERS</th><th>ORDER VALUE</th><th>DOWNPAYMENT</th><th>TOTAL PAID</th><th>BALANCE</th><th>OVERDUE</th><th>NEXT PAYMENT DUE</th><th></th></tr></thead><tbody>{customers.map(c=><tr key={c.id}><td><b>{c.name}</b></td><td>{c.phone||"?"}</td><td>{c.facebook||"?"}</td><td>{c.orders}</td><td>{money(c.spent)}</td><td>{money(c.downpayment)}</td><td>{money(c.paid)}</td><td>{money(c.balance)}</td><td><span className={c.overdueOrders?"due-payment":"paid"}>{money(c.overdue)}</span><small>{c.overdueOrders} overdue orders</small></td><td>{c.nextPaymentDue||"—"}</td><td><button className="link-button" onClick={()=>{setPaymentCustomer(c.id);go("Payments")}}>Payment history</button><button className="link-button" onClick={()=>{setQuery(c.name);go("Orders")}}>View orders</button></td></tr>)}</tbody></table></SearchableList>{customers.length===0&&<p className="empty-inline">No customers yet. Create an order to add your first customer.</p>}</section></>:view==="Job orders"?<><PageHeading title="Job orders" subtitle="Production instructions and personalization details for the floor."/><OrderTable showPayments={profile.role==="admin"||profile.role==="front_desk"} orders={visible} onOpen={o=>setSelected(o.id)} isAdmin={isAdmin} onEdit={o=>{setSelected(o.id);setModal("edit")}} onDelete={deleteOrder} onViewAll={()=>{}} title="Job order register"/></>:view==="Reports"?<><PageHeading title="Reports" subtitle="A live summary of orders shared through Supabase."/>{isAdmin&&<><SewerPayReport orders={orders}/><ArtistWorkTracking reportOnly/></>}<div className="metrics"><Metric title="Orders created" value={String(orders.length)} icon={<FileText size={17}/>} color="mint" foot="All time"/><Metric title="Released" value={String(orders.filter(o=>o.stage==="Released").length)} icon={<Check size={17}/>} color="blue" foot="Completed jobs"/><Metric title="Total order value" value={money(orders.reduce((n,o)=>n+o.total,0))} icon={<CircleDollarSign size={17}/>} color="lilac" foot="All listed orders"/><Metric title="Open balance" value={money(dueTotal)} icon={<Clock3 size={17}/>} color="peach" foot="Payments still to collect"/></div><section className="panel production-report"><div className="panel-heading"><div><div className="section-kicker">PRODUCTION TRACKING</div><h2>Stage status report</h2></div></div><SearchableList className="table-wrap"><table><thead><tr><th>STAGE</th>{productionTaskStatuses.map(status=><th key={status}>{productionTaskStatusLabels[status]}</th>)}</tr></thead><tbody>{productionReport.map(row=><tr key={row.label}><td><b>{row.label}</b></td>{productionTaskStatuses.map(status=><td key={status}>{row[status]}</td>)}</tr>)}</tbody></table></SearchableList></section><OrderTable showPayments={profile.role==="admin"||profile.role==="front_desk"} orders={visible} onOpen={o=>setSelected(o.id)} isAdmin={isAdmin} onEdit={o=>{setSelected(o.id);setModal("edit")}} onDelete={deleteOrder} onViewAll={()=>{}} title="Order report"/></>:<><PageHeading title="Design library" subtitle="Artwork files will be attached to orders when cloud storage is connected."/><section className="panel design-placeholder"><WandSparkles size={30}/><h2>Keep each design with its job</h2><p>Use an order's notes and personalization details for now. Supabase Storage uploads can be added after the workflow is finalized.</p></section></>}
  <footer><span>MADE FOR THE THINGS YOU MAKE <Sparkles size={12}/></span><span>SUBLI-NATION PRINTING SYSTEM · SUPABASE WORKSPACE</span></footer></div></section>
  {modal==="order"&&<Modal title="Create a job order" onClose={()=>setModal(null)}><OrderForm products={products} allowArtwork={profile.role==="admin"||profile.role==="artist"} onSave={addOrder} onCancel={()=>setModal(null)}/></Modal>}{modal==="edit"&&current&&<Modal title="Edit order" onClose={()=>setModal(null)}><EditOrderForm order={current} products={products} onSave={data=>saveOrderEdit(current.id,data)} onCancel={()=>setModal(null)}/></Modal>}{modal==="defect"&&current&&<Modal title={`Report defect  ·  ${current.id}`} onClose={()=>setModal(null)}><DefectForm role={profile.role} productType={current.productType} availableStages={current.productionTasks.map(task=>task.stage)} currentStage={stageOrder.find(key=>stageLabels[key]===current.stage)??"layout"} onSave={addDefect} onCancel={()=>setModal(null)}/></Modal>}{modal==="payment"&&current&&(profile.role==="admin"||profile.role==="front_desk")&&<Modal title={`Record payment  ·  ${current.id}`} onClose={()=>setModal(null)}><ItemPrices items={current.priceItems}/><PaymentForm order={current} onSave={addPayment} onCancel={()=>setModal(null)}/></Modal>}{modal==="customer"&&<Modal title="Add customer" onClose={()=>setModal(null)}><CustomerForm onSave={addCustomer} onCancel={()=>setModal(null)}/></Modal>}</main>;
}

function AdminOrderActions({onEdit,onDelete,cancelled}:{onEdit:()=>void;onDelete:()=>void;cancelled:boolean}){return <div className="admin-order-actions"><button type="button" onClick={onEdit}><Pencil size={14}/> Edit order</button><button type="button" className="delete-order-button" onClick={onDelete}><Trash2 size={14}/> {cancelled?"Delete permanently":"Cancel order"}</button></div>}
function EditOrderForm({order,products,onSave,onCancel}:{order:Order;products:CatalogProduct[];onSave:(data:{customer:string;phone:string;productId:string;qty:number;due:string;names:string;notes:string})=>Promise<void>;onCancel:()=>void}){const [saving,setSaving]=useState(false);const pending=useRef(false);const [error,setError]=useState("");const [f,setF]=useState({customer:order.customer,phone:order.phone,productId:order.productId??"",qty:String(order.qty),due:order.due,names:order.names,notes:order.notes});const set=(key:string,value:string)=>setF(current=>({...current,[key]:value}));const product=products.find(value=>value.id===f.productId);const canSave=order.itemCount>1||f.productId===order.productId||Boolean(product);const unitPrice=f.productId===order.productId?order.priceItems[0]?.unitPrice??0:product?.base_price??0;const total=order.itemCount>1?order.total:(Number(f.qty)||0)*unitPrice;return <form className="form" onSubmit={async event=>{event.preventDefault();if(pending.current||!canSave)return;pending.current=true;setSaving(true);setError("");try{await onSave({...f,qty:Number(f.qty)});}catch(cause){setError((cause as {message?:string})?.message??"Could not save order changes.");}finally{pending.current=false;setSaving(false);}}}><fieldset disabled={saving} style={{border:0,padding:0,margin:0,minWidth:0}}><div className="form-grid">{order.itemCount>1&&<p className="full-field">Items: {order.item}. Item quantities and prices are preserved when editing order details.</p>}<label>Customer name *<input required value={f.customer} onChange={event=>set("customer",event.target.value)}/></label><label>Phone / contact<input value={f.phone} onChange={event=>set("phone",event.target.value)}/></label><label className="full-field">Product *<select disabled={order.itemCount>1} required value={f.productId} onChange={event=>set("productId",event.target.value)}><option value="">Choose an active product</option>{order.productId&&!products.some(value=>value.id===order.productId)&&<option value={order.productId}>Current product (archived)</option>}{products.map(value=><option key={value.id} value={value.id}>{value.name} · {value.category}</option>)}</select></label><label>Quantity *<input disabled={order.itemCount>1} type="number" min="1" required value={f.qty} onChange={event=>set("qty",event.target.value)}/></label><label>Due date<input type="date" value={f.due} onChange={event=>set("due",event.target.value)}/></label><div className="total-preview"><span>Updated order total</span><b>{money(total)}</b></div><label className="full-field">Names, numbers & sizes<textarea value={f.names} onChange={event=>set("names",event.target.value)}/></label><label className="full-field">Design / production notes<textarea value={f.notes} onChange={event=>set("notes",event.target.value)}/></label></div></fieldset>{error&&<p role="alert" className="blocked-message">{error}</p>}<div className="form-actions"><button type="button" className="cancel-button" disabled={saving} onClick={onCancel}>Cancel</button><button className="primary-button" type="submit" disabled={saving||!canSave}>{saving?"Saving?":"Save changes"}</button></div></form>}
function Metric({title,value,icon,color,foot}:{title:string;value:string;icon:React.ReactNode;color:string;foot:string}){return <article className="metric-card"><div className="metric-top"><span>{title}</span><span className={`metric-icon ${color}`}>{icon}</span></div><div className="metric-value">{value}</div><div className="metric-foot">{foot}</div></article>}
function PageHeading({title,subtitle,action}:{title:string;subtitle:string;action?:()=>void}){return <div className="page-heading"><div><div className="eyebrow">SUBLI-NATION PRINTING SYSTEM  ·  WORKSPACE</div><h1>{title}</h1><p>{subtitle}</p></div>{action&&<button className="primary-button" onClick={action}><Plus size={17}/> New order</button>}</div>}
function OrderTable({showPayments=true,orders:allOrders,onOpen,onViewAll,title,isAdmin,onEdit,onDelete}:{orders:Order[];onOpen:(o:Order)=>void;onViewAll:()=>void;title:string;showPayments?:boolean;isAdmin:boolean;onEdit:(o:Order)=>void;onDelete:(o:Order)=>void}){
  const [folder, setFolder] = useState("outstanding");
  const [expandedTeams, setExpandedTeams] = useState<Set<string>>(new Set());
  const teamFirst = title === "Job order register";
  const foldersEnabled = showPayments && ["All orders", "Job order register"].includes(title);
  const inFolder = (order: Order, target: string) => {
    const group = paymentRecordGroup(order);
    return target === "paid" ? group === "paid" || group === "completed_paid" : group === target;
  };
  const orders = foldersEnabled ? allOrders.filter(order => inFolder(order, folder)) : allOrders;
  const groupedOrders = new Map<string, Order[]>();
  orders.forEach(order => groupedOrders.set(order.customer || "Unnamed team", [...(groupedOrders.get(order.customer || "Unnamed team") ?? []), order]));
  const teamGroups = [...groupedOrders.entries()].sort(([a],[b]) => a.localeCompare(b));
  const setTeamOpen = (team:string,open:boolean) => setExpandedTeams(current => {
    if(current.has(team)===open)return current;
    const next = new Set(current);
    if (open) next.add(team); else next.delete(team);
    return next;
  });
  return <section className="panel orders-panel"><div className="panel-heading orders-heading"><div><div className="section-kicker">KEEP THINGS MOVING</div><h2>{title} <span className="sub-count">{orders.length}</span></h2></div><div style={{display:"flex",alignItems:"center",gap:12}}>{showPayments&&<ExcelExport title="Orders" columns={[{header:"Job order",width:20},{header:"Customer",width:26},{header:"Contact",width:20},{header:"Product",width:28},{header:"Quantity",width:12,format:"0"},{header:"Due date",width:16},{header:"Payment due",width:16},{header:"Payment status",width:20},{header:"Stage",width:22},{header:"Total (PHP)",width:18,format:"#,##0.00"},{header:"Paid (PHP)",width:18,format:"#,##0.00"},{header:"Balance (PHP)",width:18,format:"#,##0.00"}]} rows={orders.map(o=>{const paid=o.payments.reduce((sum,p)=>sum+p.amount,0);return [o.id,o.customer,o.phone,o.item,o.qty,o.due,o.paymentDue,paymentTracking(o.total,o.payments,o.paymentDue,undefined,o.status==="cancelled").status,o.stage,o.total,paid,Math.max(0,o.total-paid)]})}/>}{onViewAll&&<button className="text-button" onClick={onViewAll}>View all <ArrowRight size={15}/></button>}</div></div>{foldersEnabled && <><div className="order-payment-folders" role="group" aria-label="Order payment folders">{[{id:"outstanding",label:"Pending / May balance"},{id:"paid",label:"Paid orders"},{id:"cancelled",label:"Cancelled"}].map(item => <button type="button" key={item.id} className="filter-button" aria-pressed={folder === item.id} onClick={() => setFolder(item.id)}>{item.label} ({allOrders.filter(order => inFolder(order,item.id)).length})</button>)}</div><p className="empty-inline">Fully paid orders automatically move to Paid orders. Their production status and history remain available there.</p></>}<div className="grouped-order-mobile"><div className="grouped-order-toolbar"><span>Grouped by team</span><div><button type="button" onClick={()=>setExpandedTeams(new Set(teamGroups.map(([team])=>team)))}>Expand all</button><button type="button" onClick={()=>setExpandedTeams(new Set())}>Collapse all</button></div></div>{teamGroups.map(([team,teamOrders])=><details key={team} open={expandedTeams.has(team)} onToggle={event=>setTeamOpen(team,event.currentTarget.open)}><summary><b>{team}</b><span>{teamOrders.reduce((sum,order)=>sum+order.qty,0)} pcs</span><span>{teamOrders.length} {teamOrders.length===1?"job":"jobs"} · {Array.from(new Set(teamOrders.map(order=>order.stage))).join(", ")}</span></summary><div className="grouped-order-cards">{teamOrders.map(order=><article key={order.dbId}><button type="button" className="grouped-order-main" onClick={()=>onOpen(order)}><b>{order.id}</b><span>{order.item}</span><small>{order.qty} pcs · Due {order.due||"not set"}</small><span className={`pill ${order.stage==="Quality check"?"orange":order.stage==="Released"?"green":"blue"}`}>{order.stage}</span></button><div className="grouped-order-actions">{isAdmin&&<><button type="button" onClick={()=>onEdit(order)}>Edit</button><button type="button" onClick={()=>onDelete(order)}>{order.status==="cancelled"?"Delete":"Cancel"}</button></>}</div></article>)}</div></details>)}{orders.length===0&&<p className="empty-inline">No matching orders. Try another search or create a new job order.</p>}</div><SearchableList className="table-wrap grouped-order-desktop"><table><thead><tr><th>{teamFirst ? "TEAM NAME" : "JOB ORDER"}</th><th>{teamFirst ? "PRODUCT" : "CUSTOMER & PRODUCT"}</th><th>QUANTITY</th><th>DUE DATE</th><th>STAGE</th>{showPayments&&<><th>PAYMENT DUE</th><th>PAYMENT</th></>}<th>{isAdmin?"ACTIONS":""}</th></tr></thead><tbody>{orders.map(o=>{const paid=o.payments.reduce((n,p)=>n+p.amount,0),balance=o.total-paid;return <tr key={o.id} className="click-row" onClick={()=>onOpen(o)}><td>{teamFirst ? <><b>{o.customer}</b><small>{o.id}</small></> : <b className="order-id">{o.id}</b>}</td><td>{!teamFirst && <b>{o.customer}</b>}<small>{o.item}</small></td><td>{o.qty} pcs</td><td>{o.due||"-"}</td><td><span className={`pill ${o.stage==="Quality check"?"orange":o.stage==="Released"?"green":"blue"}`}><i/>{o.stage}</span></td>{showPayments&&<><td>{o.paymentDue||"Not set"}<small className={paymentTracking(o.total,o.payments,o.paymentDue).overdue?"due-payment":""}>{paymentTracking(o.total,o.payments,o.paymentDue,undefined,o.status==="cancelled").status}</small></td><td><span className={`payment ${balance<=0?"paid":"due-payment"}`}>{balance<=0?"Paid":`Due ${money(balance)}`}</span></td></>}<td>{isAdmin?<div className="order-row-actions"><button type="button" aria-label={`Edit ${o.id}`} title="Edit order" onClick={event=>{event.stopPropagation();onEdit(o)}}><Pencil size={14}/></button><button type="button" className="delete-order-button" aria-label={`${o.status==="cancelled"?"Delete permanently":"Cancel"} ${o.id}`} title={o.status==="cancelled"?"Delete permanently":"Cancel order"} onClick={event=>{event.stopPropagation();onDelete(o)}}><Trash2 size={14}/></button></div>:<button className="row-more" aria-label={`Open ${o.id}`}><ArrowRight size={15}/></button>}</td></tr>})}</tbody></table>{orders.length===0&&<p className="empty-inline">No matching orders. Try another search or create a new job order.</p>}</SearchableList><div className="table-foot"><span>Showing <b>{orders.length}</b> orders</span></div></section>}
function DesignAttachments({orderId,allowUpload}:{orderId:string;allowUpload:boolean}){const [files,setFiles]=useState<{name:string;url:string}[]>([]);const [busy,setBusy]=useState(false);const [error,setError]=useState("");const load=async()=>{const db=createClient();const {data,error:loadError}=await db.from("design_files").select("file_name,storage_path").eq("order_id",orderId);if(loadError)throw loadError;if(!data)return;const results=await Promise.all(data.map(async f=>{const {data:signed,error:signError}=await db.storage.from("design-files").createSignedUrl(f.storage_path,3600);if(signError)throw signError;return signed?{name:f.file_name,url:signed.signedUrl}:null;}));setFiles(results.filter((f):f is {name:string;url:string}=>f!==null));};useEffect(()=>{setFiles([]);setError("");void load().catch(e=>setError(e instanceof Error?e.message:typeof e==="object"&&e!==null&&"message" in e?String(e.message):"Could not load artwork."));},[orderId]);const upload=async(selected:File[])=>{if(!allowUpload||!selected.length)return;setBusy(true);setError("");try{const db=createClient();const {data:{user}}=await db.auth.getUser();for(const file of Array.from(selected)){const path=`${orderId}/${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g,"_")}`;const {error:uploadError}=await db.storage.from("design-files").upload(path,file);if(uploadError)throw uploadError;const {error:recordError}=await db.from("design_files").insert({order_id:orderId,storage_path:path,file_name:file.name,file_kind:"reference",uploaded_by:user?.id});if(recordError)throw recordError;}await load();}catch(e){setError(e instanceof Error?e.message:typeof e==="object"&&e!==null&&"message" in e?String(e.message):"Could not upload artwork.");}finally{setBusy(false);}};return <section className="panel artwork-panel"><div className="panel-heading"><div><div className="section-kicker">CLIENT ARTWORK</div><h2>Logos & reference files</h2></div></div>{files.length?<div className="artwork-grid">{files.map((f,i)=><a className="artwork-card" href={f.url} target="_blank" rel="noreferrer" key={`${f.name}-${i}`} aria-label={`Open ${f.name} in a new tab`} title={f.name}><div className="artwork-preview">{/\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(f.name)?<img src={f.url} alt={f.name} loading="lazy"/>:<div className="artwork-document"><FileText size={34}/><span>{f.name.split(".").pop()?.toUpperCase()||"FILE"}</span></div>}</div><div className="artwork-caption"><span className="artwork-name">{f.name}</span><span className="artwork-open">Open full size <ArrowRight size={13}/></span></div></a>)}</div>:<p className="empty-inline">No client artwork attached to this order.</p>}{allowUpload&&<label className="file-upload">{busy?"Uploading…":"Attach artwork or logo"}<input type="file" multiple accept="image/*,.pdf,.ai,.eps,.svg,.psd" disabled={busy} onChange={e=>{void upload(Array.from(e.currentTarget.files??[]));e.currentTarget.value="";}}/><small>Select client files for the artist to include in the design.</small></label>}{error&&<p className="blocked-message">{error}</p>}</section>}
function OrderDetails({canViewSewing,readyFormOpen,onReadyFormOpenChange,onReadySaved,canViewPayments,isAdmin,onReleaseSaved,order:o,onBack,onPayment,onAdvance,onEditNotes,onQcChange,onDefect,onDefectStatus,onApproveDefect,canEditNotes,canUpdateTask,canManageArtwork,canAdvance,advancing,canUpdateDefects,onTaskStatusChange,onPaymentDueChange}:{canViewSewing:boolean;readyFormOpen:boolean;onReadyFormOpenChange:(open:boolean)=>void;onReadySaved:()=>Promise<void>;canViewPayments:boolean;isAdmin:boolean;onReleaseSaved:()=>Promise<void>;order:Order;onPaymentDueChange:(value:string)=>Promise<void>;onBack:()=>void;onPayment:()=>void;onAdvance:()=>Promise<string|undefined>;canAdvance:boolean;advancing:boolean;canUpdateDefects:boolean;onApproveDefect:(id:string)=>void;onEditNotes:(s:string)=>void;onQcChange:(key:keyof QcChecks,value:boolean)=>void;onDefect:()=>void;onDefectStatus:(id:string,status:"Open"|"Corrected")=>void;canEditNotes:boolean;canUpdateTask:boolean;canManageArtwork:boolean;onTaskStatusChange:(status:ProductionTaskStatus)=>void}){const [notes,setNotes]=useState(o.notes);useEffect(()=>setNotes(o.notes),[o.id,o.notes]);const paid=o.payments.reduce((n,p)=>n+p.amount,0),balance=o.total-paid;const workflow: Stage[] = [...new Set(o.productionTasks.map(task=>stageLabels[task.stage]).filter((stage):stage is Stage=>Boolean(stage))),"Ready for release","Released"];const currentStageIndex = workflow.indexOf(o.stage);
const [completionTarget, setCompletionTarget] = useState<string | null>(null);
const completionKey = `${o.dbId}:${o.stage}:${o.activeTaskId ?? ""}`;
useEffect(() => setCompletionTarget(null), [completionKey]);
const canComplete = canAdvance && o.stage !== "Ready for release";
const canUpdateCurrentTask = canUpdateTask && o.activeTaskId && o.stage !== "Quality check" && !["Ready for release","Released","Cancelled"].includes(o.stage);
const requestCompletion = () => setCompletionTarget(completionKey);
const completionLabel = o.stage === "Quality check" ? "Approve QC" : `Complete ${o.stage}`;
const showAdminAdvance = isAdmin && canAdvance && Boolean(o.activeTaskId) && o.stage !== "Quality check" && o.stage !== "Ready for release";return <><div className="detail-back"><button className="text-button" onClick={onBack}>Back to menu</button><span>{o.id}</span></div><div className="detail-heading"><div><div className="eyebrow">JOB ORDER  ·  CREATED {o.created}</div><h1>{o.customer}</h1><p>{o.item}  ·  {o.qty} pieces  ·  Due {o.due||"not set"}</p></div>{canAdvance&&o.stage==="Ready for release"&&<a className="primary-button" href="#order-pickup">Record a pickup <ArrowRight size={15}/></a>}{canAdvance&&!showAdminAdvance&&o.stage!=="Ready for release"&&<button className="primary-button" disabled={advancing} onClick={requestCompletion}>{completionLabel} <ArrowRight size={15}/></button>}</div><ActivityCalendar orderId={o.dbId} refreshToken={o}/>{completionTarget===completionKey&&canComplete&&<ProductionCompletionDialog label={completionLabel} orderNumber={o.id} isQc={o.stage==="Quality check"} saving={advancing} onConfirm={onAdvance} onClose={()=>setCompletionTarget(null)}/>}{canViewSewing&&o.productionTasks.some(task=>task.stage==="sewing")&&<p><a className="text-button" href={`/sewing?order=${o.dbId}`}>Sewer assignments, handoffs &amp; output <ArrowRight size={14}/></a></p>}<div className={`detail-grid${o.stage==="Ready for release" ? " detail-grid-release" : ""}`}><div className="detail-main"><section className="panel"><div className="panel-heading"><div><div className="section-kicker">PRODUCTION WORKFLOW</div><h2>{o.stage}</h2></div><span className={`pill ${o.stage==="Quality check"?"orange":"blue"}`}><i/>{o.stage}</span></div><div className="workflow">{workflow.map((stage, index) => {
  const completed = index < currentStageIndex || (index === currentStageIndex && stage === "Ready for release");
  return <div className={`workflow-step ${index <= currentStageIndex ? "done" : ""}`} key={stage}>
    <span>{completed ? <Check size={13} role="img" aria-label="Completed"/> : index + 1}</span>
    <b>{stage}</b>{index < workflow.length - 1 && <i/>}
  </div>;
})}</div><div className="stage-completion-times" aria-label="Production stage completion times">{o.productionTasks.filter(task=>task.status==="completed"&&task.completedAt).map(task=><span key={task.id}><b>{stageLabels[task.stage]??task.stage}</b><time dateTime={task.completedAt!}>{new Date(task.completedAt!).toLocaleString("en-PH",{timeZone:"Asia/Manila"})}</time></span>)}</div><p className="workflow-hint">Use Stage status to update the current task. Admins can complete the current task here or mark the order ready once all remaining work is complete.</p>{(canUpdateCurrentTask||isAdmin&&!["ready_for_release","released","cancelled"].includes(o.status))&&<div className="stage-controls">{canUpdateCurrentTask&&<label className="task-status-control">Stage status<select disabled={advancing} value={o.activeTaskStatus??"pending"} onChange={event=>{const status=event.target.value as ProductionTaskStatus;if(status==="completed")requestCompletion();else onTaskStatusChange(status);}}><option value="pending">Pending</option><option value="in_progress">In progress</option><option value="blocked">Blocked</option><option value="returned_for_correction">Returned for correction</option><option value="completed">Completed</option></select></label>}{showAdminAdvance&&<button type="button" className="primary-button mark-ready-button" disabled={advancing} onClick={requestCompletion}>{completionLabel} <ArrowRight size={15}/></button>}{isAdmin&&!["ready_for_release","released","cancelled"].includes(o.status)&&<button type="button" disabled={advancing} className={showAdminAdvance?"cancel-button":"primary-button mark-ready-button"} onClick={()=>onReadyFormOpenChange(true)}>Mark as ready</button>}</div>}{o.stage==="Quality check"&&canUpdateTask&&<div className="qc-checks"><b>Inspection checklist</b>{([["quantity","Quantity verified"],["sizes","Sizes verified"],["personalization","Names and numbers verified"],["printQuality","Print quality verified"],["condition","Garment condition verified"]] as [keyof QcChecks,string][]).map(([key,label])=><label key={key}><input type="checkbox" checked={o.qcChecks?.[key]??false} onChange={e=>onQcChange(key,e.target.checked)}/>{label}</label>)}</div>}{isAdmin&&!["ready_for_release","released","cancelled"].includes(o.status)&&<MarkReady key={o.dbId} orderId={o.dbId} onSaved={onReadySaved} open={readyFormOpen} onOpenChange={onReadyFormOpenChange}/>}</section><section className="panel"><div className="panel-heading"><div><div className="section-kicker">JOB ORDER DETAILS</div><h2>Production instructions</h2></div><span className="pill green"><i/>{pricingServices.find(service=>service.id===o.productionService)?.label ?? (o.productType==="print_only"?"Print only":"Full garment")}</span></div><div className="detail-facts"><div><small>Customer contact</small><b>{o.phone||"-"}</b></div><div><small>Quantity</small><b>{o.qty} pieces</b></div><div><small>Due date</small><b>{o.due||"-"}</b></div><div><small>Personalization</small><b>{o.names||"No personalization notes"}</b></div></div><label className="notes-label">Design & production notes<textarea value={notes} onChange={e=>setNotes(e.target.value)} onBlur={()=>{if(canEditNotes&&notes!==o.notes)onEditNotes(notes)}} readOnly={!canEditNotes} placeholder="Colors, sizes, fabric, special instructions..."/></label></section><DesignAttachments orderId={o.dbId} allowUpload={canManageArtwork}/><section className="panel"><div className="panel-heading"><div><div className="section-kicker">DEFECTS & CORRECTIONS</div><h2>{(o.defects??[]).filter(d=>d.status!=="Corrected").length} open issues</h2></div><button className="filter-button" onClick={onDefect}><Plus size={14}/> Report defect</button></div>{(o.defects??[]).length===0?<p className="empty-inline">No defects reported for this job.</p>:<div className="defect-list">{o.defects.map(d=><div className="defect-row" key={d.id}><span className={d.status==="Corrected"?"defect-done":"defect-open"}>{d.status}</span><span><b>{d.category}</b><small>{d.description}{d.component&&" · "+d.component}  ·  {d.date}</small></span>{canUpdateDefects&&d.status!=="Corrected"?<button className="link-button" onClick={()=>onDefectStatus(d.id,"Corrected")}>Mark corrected</button>:canUpdateDefects&&!d.approved?<button className="link-button" onClick={()=>onApproveDefect(d.id)}>Approve to resume</button>:d.status==="Corrected"&&d.approved?<span className="defect-done">Approved to resume</span>:null}</div>)}</div>}</section>{canViewPayments&&<section className="panel"><div className="panel-heading"><div><div className="section-kicker">PAYMENT HISTORY</div><h2>{money(paid)} <span className="sub-count">collected</span></h2></div><button className="filter-button" onClick={onPayment}><Plus size={14}/> Add payment</button></div><ItemPrices items={o.priceItems}/><PaymentDueDate key={o.dbId} due={o.paymentDue} total={o.total} payments={o.payments} cancelled={o.status==="cancelled"} editable={canEditNotes} onSave={onPaymentDueChange}/><div className="balance-strip"><span>Order total <b>{money(o.total)}</b></span><span>Downpayment <b>{money(downPayment(o.payments))}</b></span><span>Remaining balance <b className={balance?"due-payment":"paid"}>{money(balance)}</b></span></div>{o.payments.length?<SearchableList className="table-wrap"><table><thead><tr><th>PAYMENT DATE</th><th>TYPE</th><th>METHOD</th><th>NOTE</th><th>AMOUNT</th></tr></thead><tbody>{o.payments.map(p=><tr key={p.id}><td>{p.date}</td><td>{p.kind==="down_payment"?"Down payment":"Balance / payment"}</td><td>{p.method}</td><td>{p.note}</td><td><b>{money(p.amount)}</b></td></tr>)}</tbody></table></SearchableList>:<p className="empty-inline">No payments recorded yet.</p>}</section>}</div><aside className="detail-side">{canViewPayments&&<><PieceReleases key={o.dbId} orderId={o.dbId} quantity={o.qty} status={o.status} canRelease={canEditNotes} isAdmin={isAdmin} onSaved={onReleaseSaved}/><section className="panel qc-panel"><div className="section-kicker">RELEASE CHECKLIST</div><h2>Before handoff</h2><Checklist label="Production completed" done={o.stage==="Quality check"||o.stage==="Ready for release"||o.stage==="Released"}/><Checklist label="QC inspection approved" done={o.qcApproved}/><Checklist label="Balance paid in full" done={balance<=0}/>{o.releaseException&&<p className="exception-message">Owner exception recorded: {o.releaseException}</p>}{o.stage==="Ready for release"&&balance>0&&<p className="blocked-message">Release blocked  ·  {money(balance)} balance due</p>}</section><section className="panel"><div className="section-kicker">ORDER SUMMARY</div><div className="summary-line"><span>Quantity</span><b>{o.qty} pcs</b></div><div className="summary-line"><span>Total</span><b>{money(o.total)}</b></div><div className="summary-line"><span>Paid</span><b className="paid">{money(paid)}</b></div><div className="summary-line"><span>Balance</span><b className={balance?"due-payment":"paid"}>{money(balance)}</b></div></section></>}</aside></div></>}
function Checklist({label,done}:{label:string;done:boolean}){return <div className="checklist"><span className={done?"checked":""}>{done?<Check size={12}/>:null}</span>{label}</div>}
function ProductionCompletionDialog({label, orderNumber, isQc, saving, onConfirm, onClose}: {
  label: string;
  orderNumber: string;
  isQc: boolean;
  saving: boolean;
  onConfirm: () => Promise<string | undefined>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    cancelButton.current?.focus();
    return () => element.close();
  }, []);

  function dismiss() {
    if (!saving) onClose();
  }

  return <dialog ref={dialog} className="ready-dialog" aria-labelledby="production-completion-title"
    aria-describedby="production-completion-description"
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <section className="modal ready-modal">
      <div className="modal-heading">
        <h2 id="production-completion-title">{label}</h2>
        <button type="button" aria-label="Close" disabled={saving} onClick={dismiss}><X size={18}/></button>
      </div>
      <p id="production-completion-description" className="ready-modal-copy">
        {isQc ? <>Approve the inspection and move order <strong>{orderNumber}</strong> to Ready for release?</>
          : <>Mark the current task for order <strong>{orderNumber}</strong> complete?</>}
      </p>
      <form className="form" onSubmit={async event => {
        event.preventDefault();
        if (saving) return;
        setError("");
        const failure = await onConfirm();
        if (failure) setError(failure);
        else onClose();
      }}>
        {error && <p className="blocked-message" role="alert">{error}</p>}
        <div className="form-actions">
          <button ref={cancelButton} type="button" className="cancel-button" disabled={saving} onClick={dismiss}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Confirm"}</button>
        </div>
      </form>
    </section>
  </dialog>;
}

function Modal({title,children,onClose}:{title:string;children:React.ReactNode;onClose:()=>void}){return <div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}><section className="modal"><div className="modal-heading"><h2>{title}</h2><button onClick={onClose} aria-label="Close"><X size={18}/></button></div>{children}</section></div>}
function CustomerForm({onSave,onCancel}:{onSave:(n:string,p:string,f:string)=>void;onCancel:()=>void}){const [n,setN]=useState(""),[p,setP]=useState(""),[f,setF]=useState("");return <form className="form" onSubmit={e=>{e.preventDefault();onSave(n,p,f)}}><label>Customer name *<input required value={n} onChange={e=>setN(e.target.value)}/></label><label>Contact number<input type="tel" value={p} onChange={e=>setP(e.target.value)}/></label><label>Facebook account<select value={f} onChange={e=>setF(e.target.value)}><option value="">Choose account</option>{facebookAccountOptions.map(account=><option key={account} value={account}>{account}</option>)}</select></label><p className="empty-inline">Customer details are saved to your shared Supabase database.</p><div className="form-actions"><button type="button" className="cancel-button" onClick={onCancel}>Cancel</button><button className="primary-button" type="submit">Add customer</button></div></form>}

function DefectForm({role,productType,availableStages,currentStage,onSave,onCancel}:{role:AppRole;productType:string;availableStages:string[];currentStage:string;onSave:(data:{requestId:string;category:string;description:string;originStage:string;destination:string;action:string;component:string})=>Promise<void>;onCancel:()=>void}){
  const requestId=useRef<string|null>(null);
  const submitting=useRef(false);
  const [saving,setSaving]=useState(false);
  const [submitted,setSubmitted]=useState(false);
  const payload=useRef<{requestId:string;category:string;description:string;originStage:string;destination:string;action:string;component:string}|null>(null);
  const options=getDefectOptions(role);
  const categoryForStage:Record<string,string>={layout:"Design / artwork",printing:"Printing",heat_press:"Pressing",cutting:"Cutting",sewing:"Sewing",qc:"Missing piece"};
  const initialCategory=categoryForStage[currentStage];
  const [category,setCategory]=useState(options.some(item=>item.category===initialCategory)?initialCategory:options[0]?.category??"Other");
  const selected=options.find(item=>item.category===category)??options[0];
  const [issue,setIssue]=useState(selected?.issues[0]??"Other issue (ask a supervisor to review)");
  const [destination,setDestination]=useState("");
  const [action,setAction]=useState("");
  const [component,setComponent]=useState("");
  const recommendations:Record<string,string>={"Order information":"","Design / artwork":"layout",Printing:"printing",Pressing:"heat_press",Cutting:"cutting",Sewing:"sewing","Missing piece":""};
  const suggestion=recommendations[category]??"";
  const onCategoryChange=(value:string)=>{const next=options.find(item=>item.category===value);setCategory(value);setIssue(next?.issues[0]??"");setDestination("");setAction("");};
  return <form className="form" onSubmit={async e=>{
    e.preventDefault();
    if(submitting.current)return;
    submitting.current=true;setSaving(true);setSubmitted(true);
    requestId.current??=crypto.randomUUID();
    payload.current??={requestId:requestId.current,category,description:issue,originStage:currentStage,destination,action,component};
    try{await onSave(payload.current);}finally{submitting.current=false;setSaving(false);}
  }}>
    <fieldset disabled={submitted} style={{border:0,padding:0,margin:0,minWidth:0,display:"contents"}}>
    <label>Defect category<select required value={category} onChange={e=>onCategoryChange(e.target.value)}>{options.map(item=><option key={item.category} value={item.category}>{item.label??item.category}</option>)}</select></label>
    <label>What needs investigation? *<select required value={issue} onChange={e=>setIssue(e.target.value)}>{selected?.issues.map(item=><option key={item}>{item}</option>)}</select></label>
    <label>Affected part / panel<select value={component} onChange={e=>setComponent(e.target.value)}><option value="">Not specified</option>{defectComponents.map(item=><option key={item}>{item}</option>)}</select></label>
    <label>Required action<select value={action} onChange={e=>setAction(e.target.value)}><option value="">Decide after investigation</option>{["Revise","Reprint","Repress","Recut","Resew","Replace","Verify"].map(item=><option key={item}>{item}</option>)}</select></label>
    <label>Return destination<select value={destination} onChange={e=>setDestination(e.target.value)}><option value="">Investigate first; do not route yet</option><option value="front_desk">Front Desk / order correction</option>{stageOrder.filter((key,index)=>index<=stageOrder.indexOf(currentStage)).filter(key=>availableStages.includes(key)).map(key=><option key={key} value={key}>{stageLabels[key]}{key===currentStage?" (current stage)":" (back to this stage)"}</option>)}</select><small>{suggestion?"Suggested route: "+stageLabels[suggestion]+" based on this defect category. Confirm after investigation.":"No automatic production route is suggested for this category."} A production destination returns work to that stage and resets later tasks. Front Desk routing leaves production tasks unchanged.</small></label>
    </fieldset>
    {submitted&&!saving&&<p className="empty-inline">Retry to finish this defect return without recording it again. To report a different issue, close this form and start a new report.</p>}
    <div className="form-actions"><button type="button" className="cancel-button" onClick={onCancel} disabled={saving}>Cancel</button><button className="primary-button" type="submit" disabled={saving}>{saving?"Saving…":submitted?"Retry defect return":"Record defect"}</button></div>
  </form>;
}

function isReturnedJob(order:Order){return order.activeTaskStatus==="returned_for_correction"||order.defects.some(d=>d.returnStage===stageOrder.find(key=>stageLabels[key]===order.stage)&&(d.status!=="Corrected"||!d.approved));}
function ItemPrices({items}:{items:Order["priceItems"]}){return <SearchableList className="table-wrap"><table><thead><tr><th>ITEM</th><th>QTY</th><th>PRICE EACH</th><th>LINE TOTAL</th></tr></thead><tbody>{items.map((item,index)=><tr key={index}><td>{item.name}</td><td>{item.quantity}</td><td>{money(item.unitPrice)}</td><td>{money(item.quantity*item.unitPrice)}</td></tr>)}</tbody></table></SearchableList>;}
