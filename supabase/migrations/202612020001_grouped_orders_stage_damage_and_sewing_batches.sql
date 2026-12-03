begin;

create table public.production_damage_reports (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  task_id uuid not null references public.production_tasks(id) on delete cascade,
  stage text not null check (stage in ('cutting','heat_press')),
  player_surname text not null check (length(trim(player_surname)) between 1 and 100),
  size text not null check (length(trim(size)) between 1 and 30),
  jersey_number text not null check (length(trim(jersey_number)) between 1 and 10),
  quantity integer not null default 1 check (quantity between 1 and 100000),
  notes text not null default '' check (length(notes) <= 1000),
  reported_by uuid not null references public.profiles(id),
  reported_at timestamptz not null default now()
);

create index production_damage_reports_task_date
  on public.production_damage_reports(task_id, reported_at desc);
alter table public.production_damage_reports enable row level security;
revoke all on public.production_damage_reports from public, anon, authenticated;
grant select, insert on public.production_damage_reports to authenticated;

create policy "stage staff read damage reports" on public.production_damage_reports
for select to authenticated
using (
  public.current_app_role() = 'admin'
  or (production_damage_reports.stage = 'cutting' and public.current_app_role() = 'cutter')
  or (production_damage_reports.stage = 'heat_press' and public.current_app_role() = 'heat_press')
);

create policy "stage staff report damage" on public.production_damage_reports
for insert to authenticated
with check (
  reported_by = auth.uid()
  and exists (
    select 1
    from public.production_tasks task
    where task.id = production_damage_reports.task_id
      and task.order_id = production_damage_reports.order_id
      and task.stage::text = production_damage_reports.stage
      and (
        public.current_app_role() = 'admin'
        or (production_damage_reports.stage = 'cutting' and public.current_app_role() = 'cutter')
        or (production_damage_reports.stage = 'heat_press' and public.current_app_role() = 'heat_press')
      )
  )
);

create table public.sewing_encoding_batches (
  id uuid primary key,
  employee_id uuid not null references public.profiles(id),
  work_date date not null,
  entries jsonb not null check (jsonb_typeof(entries) = 'array'),
  notes text not null default '' check (length(notes) <= 1000),
  created_at timestamptz not null default now()
);
alter table public.sewing_encodings
  add column batch_id uuid references public.sewing_encoding_batches(id) on delete set null;
create index sewing_encodings_batch on public.sewing_encodings(batch_id);
alter table public.sewing_encoding_batches enable row level security;
revoke all on public.sewing_encoding_batches from public, anon, authenticated;
grant select on public.sewing_encoding_batches to authenticated;
create policy "sewers read own encoding batches" on public.sewing_encoding_batches
for select to authenticated
using (public.current_app_role() in ('admin','front_desk') or employee_id = auth.uid());

create function public.encode_sewing_output_batch(
  p_id uuid,
  p_date date,
  p_entries jsonb,
  p_notes text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry jsonb;
  v_existing public.sewing_encoding_batches%rowtype;
  v_employee uuid;
  v_item_id uuid;
  v_garment text;
  v_encoding_id uuid;
  v_entry_count integer;
  v_unique_assignments integer;
begin
  if auth.uid() is null or public.current_app_role() not in ('admin','front_desk','sewer') then
    raise exception 'An active sewing or office account is required.';
  end if;
  if p_id is null or p_date is null or p_date > (now() at time zone 'Asia/Manila')::date
     or p_entries is null or jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) not between 2 and 20
     or length(coalesce(p_notes,'')) > 1000 then
    raise exception 'Enter a work date, at least two garment items, and valid notes.';
  end if;

  select count(*), count(distinct value->>'assignment_id')
    into v_entry_count, v_unique_assignments
    from jsonb_array_elements(p_entries);
  if v_entry_count < 2 or v_entry_count <> v_unique_assignments then
    raise exception 'Choose a different sewing assignment for each garment item.';
  end if;

  for v_entry in select value from jsonb_array_elements(p_entries)
  loop
    if coalesce(v_entry->>'assignment_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or coalesce(v_entry->>'quantity','') !~ '^[1-9][0-9]*$'
       or length(v_entry->>'quantity') > 7
       or (v_entry->>'quantity')::integer > 1000000
       or coalesce(v_entry->>'pricing_mode','') not in ('regular','promo') then
      raise exception 'Each garment item requires a valid assignment, piece count, and pricing tier.';
    end if;
    select assignment.employee_id, task.order_item_id,
      coalesce(nullif(trim(item.customization->>'garment'),''), item.product_name)
      into v_employee, v_item_id, v_garment
    from public.sewing_assignments assignment
    join public.production_tasks task on task.id = assignment.task_id
    join public.order_items item on item.id = task.order_item_id
    where assignment.id = (v_entry->>'assignment_id')::uuid;
    if not found then raise exception 'One of the selected sewing assignments no longer exists.'; end if;
    if public.current_app_role() = 'sewer' and v_employee <> auth.uid() then
      raise exception 'Encode only your own sewing assignments.';
    end if;
  end loop;

  if (
    select count(distinct coalesce(nullif(trim(item.customization->>'garment'),''),item.product_name))
    from jsonb_array_elements(p_entries) entry
    join public.sewing_assignments assignment on assignment.id=(entry.value->>'assignment_id')::uuid
    join public.production_tasks task on task.id=assignment.task_id
    join public.order_items item on item.id=task.order_item_id
  ) < 2 then
    raise exception 'A mixed encoding must include at least two different garment types.';
  end if;

  select * into v_existing from public.sewing_encoding_batches where id=p_id;
  if found then
    if v_existing.employee_id = auth.uid() and v_existing.work_date = p_date
       and v_existing.entries = p_entries and v_existing.notes = coalesce(p_notes,'') then
      return p_id;
    end if;
    raise exception 'Request ID already used for different mixed encoding details.';
  end if;

  insert into public.sewing_encoding_batches(id,employee_id,work_date,entries,notes)
  values(p_id,auth.uid(),p_date,p_entries,coalesce(p_notes,''));

  for v_entry in select value from jsonb_array_elements(p_entries)
  loop
    v_encoding_id := sewing_monitor_private.encode(
      gen_random_uuid(),
      (v_entry->>'assignment_id')::uuid,
      (v_entry->>'quantity')::integer,
      v_entry->>'pricing_mode',
      p_date,
      coalesce(p_notes,'')
    );
    update public.sewing_encodings set batch_id=p_id where id=v_encoding_id;
  end loop;
  return p_id;
end
$$;

create function public.review_sewing_encoding_batch(p_id uuid, p_action text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_encoding public.sewing_encodings%rowtype;
  v_count integer;
  v_pending integer;
  v_finished integer;
begin
  if auth.uid() is null or public.current_app_role() is distinct from 'admin' then
    raise exception 'Only admin can review mixed sewing output.';
  end if;
  if p_id is null or p_action is null or p_action not in ('post','void') then
    raise exception 'Choose a mixed batch and a valid review action.';
  end if;
  if p_action = 'void' and (nullif(trim(p_reason),'') is null or length(p_reason) > 1000) then
    raise exception 'Enter a void reason of up to 1000 characters.';
  end if;

  perform 1 from public.sewing_encoding_batches where id=p_id for update;
  if not found then raise exception 'Mixed sewing batch not found.'; end if;
  select count(*), count(*) filter (where status='pending'),
    count(*) filter (where status=case when p_action='post' then 'posted' else 'void' end)
    into v_count,v_pending,v_finished
  from public.sewing_encodings where batch_id=p_id;
  if v_count < 2 then raise exception 'Mixed sewing batch has no complete set of output lines.'; end if;
  if v_finished = v_count then return; end if;
  if v_pending <> v_count then raise exception 'Some batch lines were reviewed separately. Review the remaining lines individually.'; end if;

  for v_encoding in
    select * from public.sewing_encodings where batch_id=p_id order by id for update
  loop
    perform sewing_monitor_private.review(v_encoding.id,p_action,null,coalesce(p_reason,''));
  end loop;
end
$$;

revoke all on function public.encode_sewing_output_batch(uuid,date,jsonb,text) from public, anon;
grant execute on function public.encode_sewing_output_batch(uuid,date,jsonb,text) to authenticated;
revoke all on function public.review_sewing_encoding_batch(uuid,text,text) from public, anon;
grant execute on function public.review_sewing_encoding_batch(uuid,text,text) to authenticated;

create function public.stamp_production_task_times()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'in_progress' then
    new.started_at := coalesce(new.started_at, now());
  elsif new.status = 'completed' then
    new.started_at := coalesce(new.started_at, now());
    new.completed_at := coalesce(new.completed_at, now());
  else
    new.completed_at := null;
  end if;
  return new;
end
$$;

create trigger production_task_action_timestamps
before insert or update of status on public.production_tasks
for each row execute function public.stamp_production_task_times();

notify pgrst, 'reload schema';
commit;
