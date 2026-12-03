const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');

test('damage reports are stage-scoped and mixed sewing batches are atomic and retry-safe', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
  const migration = name => db.exec(fs.readFileSync(`supabase/migrations/${name}`, 'utf8'));

  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    grant usage on schema auth to authenticated,anon;`);
  const initial = fs.readFileSync('supabase/migrations/202610170001_initial_schema.sql', 'utf8')
    .replace('create extension if not exists pgcrypto;', '')
    .split('-- Create a private storage bucket')[0];
  await db.exec(initial);
  const earlier = [
    '202610190002_dashboard_persistence.sql',
    '202610190003_catalog_orders.sql',
    '20261022012741_customer_facebook_contact.sql',
    '20261022084023_service_production_routes.sql',
    '202610200004_production_notifications.sql',
    '202610200009_front_desk_production_permissions.sql',
    '202610200007_employee_work_payroll.sql',
    '202610200008_automatic_task_payroll_tracking.sql',
    '20261026043803_payroll_cash_advance.sql',
    '20261026060520_sewing_only_work_tracking.sql',
    '20261027023029_attendance_based_payroll.sql',
    '20261027023537_qr_time_attendance.sql',
    '20261027031811_public_qr_attendance.sql',
    '20261027124647_employee_cash_advance_ledger.sql',
    '20261027131046_payroll_overtime.sql',
    '20261028023512_qr_attendance_approval.sql',
    '20261028063252_payroll_sss_deductions.sql',
    '20261028080216_employee_payslips.sql',
    '20261028085057_employee_salary_info.sql',
    '20261029065538_sewer_assignments.sql',
    '20261029074932_sewer_self_claim.sql',
    '20261029025401_order_piece_releases.sql',
    '20261029030118_pickup_release_dates.sql',
    '20261029082024_dated_customer_downpayments.sql',
    '20261109124219_sewing_garment_rates_partial_pickups.sql',
  ];
  for (const name of earlier) await migration(name);

  for (const [number, name, role] of [
    [1, 'Owner', 'admin'],
    [2, 'Front Desk', 'front_desk'],
    [3, 'intsik', 'cutting_sewing'],
    [4, 'maymay', 'cutting_sewing'],
    [5, 'Sewer One', 'cutting_sewing'],
    [6, 'Heat Press One', 'heat_press'],
  ]) {
    await db.query('insert into auth.users values($1)', [id(number)]);
    await db.query('insert into profiles(id,full_name,role) values($1,$2,$3)', [id(number), name, role]);
  }
  await db.exec('grant select,insert,update,delete on all tables in schema public to authenticated; grant usage,select on all sequences in schema public to authenticated;');
  await migration('20261111134826_split_cutter_sewer_roles.sql');
  await migration('20261111134839_cutter_sewer_permissions_and_employees.sql');
  await migration('20261111154048_sewing_encoding_weekly_payroll.sql');
  await migration('202612020001_grouped_orders_stage_damage_and_sewing_batches.sql');

  const asUser = async number => {
    await db.exec('reset role');
    await db.query("select set_config('test.uid',$1,false)", [number ? id(number) : '']);
    await db.exec('set role authenticated');
  };
  await db.query("insert into employee_compensation(employee_id,salary_basis,piece_rate) values($1,'piece',30)", [id(5)]);

  await asUser(1);
  const customer = (await db.query("insert into customers(full_name) values('Mixed Team') returning id")).rows[0].id;
  const order = (await db.query('insert into orders(customer_id) values($1) returning id', [customer])).rows[0].id;
  const baseItem = (await db.query("insert into order_items(order_id,product_name,quantity,unit_price) values($1,'Uniform',20,100) returning id", [order])).rows[0].id;
  const cuttingTask = (await db.query("insert into production_tasks(order_id,order_item_id,stage) values($1,$2,'cutting') returning id", [order, baseItem])).rows[0].id;
  const pressTask = (await db.query("insert into production_tasks(order_id,order_item_id,stage) values($1,$2,'heat_press') returning id", [order, baseItem])).rows[0].id;
  await db.query("update production_tasks set status='completed' where id=$1", [cuttingTask]);
  assert.ok((await db.query('select completed_at from production_tasks where id=$1', [cuttingTask])).rows[0].completed_at);

  await asUser(3);
  const cutterReport = (await db.query(`insert into production_damage_reports
    (order_id,task_id,stage,player_surname,size,jersey_number,reported_by)
    values($1,$2,'cutting','Santos','M','12',$3) returning reported_at`, [order, cuttingTask, id(3)])).rows[0];
  assert.ok(cutterReport.reported_at);
  assert.equal((await db.query('select count(*)::int as count from production_damage_reports')).rows[0].count, 1);
  await assert.rejects(db.query(`insert into production_damage_reports
    (order_id,task_id,stage,player_surname,size,jersey_number,reported_by)
    values($1,$2,'heat_press','Santos','M','12',$3)`, [order, pressTask, id(3)]), /row-level security|new row violates/i);

  await asUser(6);
  const pressReport = (await db.query(`insert into production_damage_reports
    (order_id,task_id,stage,player_surname,size,jersey_number,quantity,notes,reported_by)
    values($1,$2,'heat_press','Reyes','L','8',2,'Transfer mark',$3) returning quantity,reported_at`, [order, pressTask, id(6)])).rows[0];
  assert.equal(pressReport.quantity, 2);
  assert.ok(pressReport.reported_at);

  await asUser(1);
  const jerseyItem = (await db.query(`insert into order_items(order_id,product_name,quantity,unit_price,customization)
    values($1,'Jersey',8,300,'{"garment":"Jersey"}') returning id`, [order])).rows[0].id;
  const shirtItem = (await db.query(`insert into order_items(order_id,product_name,quantity,unit_price,customization)
    values($1,'T-shirt',7,200,'{"garment":"T-shirt"}') returning id`, [order])).rows[0].id;
  const secondJerseyItem = (await db.query(`insert into order_items(order_id,product_name,quantity,unit_price,customization)
    values($1,'Jersey',5,300,'{"garment":"Jersey"}') returning id`, [order])).rows[0].id;
  const jerseyTask = (await db.query("insert into production_tasks(order_id,order_item_id,stage) values($1,$2,'sewing') returning id", [order, jerseyItem])).rows[0].id;
  const shirtTask = (await db.query("insert into production_tasks(order_id,order_item_id,stage) values($1,$2,'sewing') returning id", [order, shirtItem])).rows[0].id;
  const secondJerseyTask = (await db.query("insert into production_tasks(order_id,order_item_id,stage) values($1,$2,'sewing') returning id", [order, secondJerseyItem])).rows[0].id;
  await db.query(`insert into sewing_garment_rates(employee_id,garment,unit_rate,promo_rate)
    values($1,'Jersey',50,40),($1,'T-shirt',55,45)`, [id(5)]);
  const action = (kind, taskId, assignmentId, employeeId, quantity, requestId) =>
    db.query('select record_sewing_action($1,$2,$3,$4,$5,$6,$7)', [kind, taskId, assignmentId, employeeId, quantity, '', requestId]);
  const jerseyAssignment = randomUUID();
  const shirtAssignment = randomUUID();
  const secondJerseyAssignment = randomUUID();
  await action('assign', jerseyTask, null, id(5), 8, jerseyAssignment);
  await action('assign', shirtTask, null, id(5), 7, shirtAssignment);
  await action('assign', secondJerseyTask, null, id(5), 5, secondJerseyAssignment);
  await action('handoff', jerseyTask, jerseyAssignment, null, 8, randomUUID());
  await action('handoff', shirtTask, shirtAssignment, null, 7, randomUUID());
  await action('handoff', secondJerseyTask, secondJerseyAssignment, null, 5, randomUUID());

  const workDate = (await db.query('select (current_date-30)::text as date')).rows[0].date;
  const batchId = randomUUID();
  const entries = [
    { assignment_id: jerseyAssignment, quantity: 3, pricing_mode: 'regular' },
    { assignment_id: shirtAssignment, quantity: 2, pricing_mode: 'promo' },
  ];
  await asUser(5);
  const encode = () => db.query('select encode_sewing_output_batch($1,$2,$3::jsonb,$4)', [batchId, workDate, JSON.stringify(entries), 'Mixed garment batch']);
  assert.equal((await encode()).rows[0].encode_sewing_output_batch, batchId);
  await encode();
  const batchRows = (await db.query('select batch_id,quantity,pricing_mode from sewing_encodings where batch_id=$1', [batchId])).rows;
  assert.equal(batchRows.length, 2);
  assert.deepEqual(batchRows.map(row => [Number(row.quantity), row.pricing_mode]).sort(), [[2, 'promo'], [3, 'regular']]);
  const duplicateAssignmentEntries = entries.map(entry => ({ ...entry, assignment_id: jerseyAssignment }));
  await assert.rejects(
    db.query('select encode_sewing_output_batch($1,$2,$3::jsonb,$4)', [randomUUID(), workDate, JSON.stringify(duplicateAssignmentEntries), 'Invalid mixed entry']),
    /different sewing assignment/,
  );
  await assert.rejects(
    db.query('select encode_sewing_output_batch($1,$2,$3::jsonb,$4)', [randomUUID(), workDate, JSON.stringify([
      entries[0],
      { assignment_id: secondJerseyAssignment, quantity: 1, pricing_mode: 'regular' },
    ]), 'Wrong garment type']),
    /two different garment types/,
  );
  await assert.rejects(db.query('select review_sewing_encoding_batch($1,$2,$3)', [batchId, 'post', '']), /Only admin/);
  await asUser(1);
  const orderedBatchLines = (await db.query('select task_id from sewing_encodings where batch_id=$1 order by id', [batchId])).rows;
  const finalItem = (await db.query('select order_item_id from production_tasks where id=$1', [orderedBatchLines[orderedBatchLines.length - 1].task_id])).rows[0].order_item_id;
  const unfinishedPrint = (await db.query("insert into production_tasks(order_id,order_item_id,stage) values($1,$2,'printing') returning id", [order, finalItem])).rows[0].id;
  await assert.rejects(db.query("select review_sewing_encoding_batch($1,'post','')", [batchId]), /Finish the earlier production stages/);
  assert.equal((await db.query("select count(*)::int as count from sewing_encodings where batch_id=$1 and status='pending'", [batchId])).rows[0].count, 2, 'a failed batch review rolls back all lines');
  await db.query("update production_tasks set status='completed' where id=$1", [unfinishedPrint]);
  await db.query("select review_sewing_encoding_batch($1,'post','')", [batchId]);
  await db.query("select review_sewing_encoding_batch($1,'post','')", [batchId]);
  assert.equal((await db.query('select count(*)::int as count from sewing_encodings where batch_id=$1 and status=$2', [batchId, 'posted'])).rows[0].count, 2);
});
