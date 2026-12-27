-- Day 2: a second bank and a shop cash box, wood lots that carry their real value
-- (purchase plus unloading), end-of-day wood counts, wages charged to what the worker
-- did, night pay, advances, and cash the owner takes or puts in.

/* ── wallets ── */
alter table sale_payments drop constraint if exists sale_payments_wallet_check;
alter table sale_payments add constraint sale_payments_wallet_check
  check (wallet in ('Vault', 'Bank', 'Bank2', 'Shop'));
alter table export_payments drop constraint if exists export_payments_wallet_check;
alter table export_payments add constraint export_payments_wallet_check
  check (wallet in ('Vault', 'Bank', 'Bank2', 'Shop'));

create table if not exists owner_moves (
  id serial primary key,
  doc_date date not null,
  direction text not null check (direction in ('Took', 'PutIn')),
  wallet text not null check (wallet in ('Vault', 'Bank', 'Bank2', 'Shop')),
  amount numeric(18,2) not null check (amount > 0),
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

/* ── wood ── */
alter table wood_deliveries add column if not exists unloading_cost numeric(18,2) not null default 0;
alter table wood_deliveries add column if not exists unloading_method text;

-- Money left in the lot. unit_cost stays the purchase price per ton, for reference.
alter table wood_lots add column if not exists value_piastres bigint;
alter table wood_lots add column if not exists origin text not null default 'Delivery';
alter table wood_lots drop constraint if exists wood_lots_origin_chk;
alter table wood_lots add constraint wood_lots_origin_chk
  check (origin in ('Delivery', 'Count', 'Opening'));
-- Wood found by a count has no delivery.
alter table wood_lots alter column delivery_id drop not null;

create table if not exists wood_settlements (
  id serial primary key,
  doc_date date not null,
  wood_type_id integer not null references wood_types(id),
  tons_expected numeric(18,4) not null,
  tons_counted numeric(18,4) not null check (tons_counted >= 0),
  tons_to_load numeric(18,4) not null default 0,
  value_difference numeric(18,2) not null,
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);
create index if not exists wood_settlements_idx on wood_settlements (wood_type_id, doc_date, id);

create table if not exists wood_settlement_lines (
  id serial primary key,
  settlement_id integer not null references wood_settlements(id),
  wood_lot_id integer not null references wood_lots(id),
  tons numeric(18,4) not null,
  value_piastres bigint not null
);

-- Wood found missing is a cost of the month it is found, so it reaches the markup.
alter table accounts drop constraint if exists accounts_class_chk;
alter table accounts drop constraint if exists accounts_center_chk;
update accounts set report_class = 'expense', cost_center = 'Factory', kind = 'expense' where code = '4150';
alter table accounts add constraint accounts_class_chk check (
  report_class in ('balance', 'revenue', 'cogs', 'expense', 'correction', 'separate', 'income_tax')
  and (kind in ('asset', 'liability', 'equity')) = (report_class = 'balance')
);
alter table accounts add constraint accounts_center_chk check (
  cost_center in ('None', 'Factory', 'Trading', 'Admin')
  and (report_class = 'balance') = (cost_center = 'None')
);

/* ── labor ── */
alter table workers add column if not exists night_rate numeric(18,2) not null default 0;
alter table daily_labor_logs add column if not exists night_shift boolean not null default false;
-- What was typed for the day, such as "Line:1" or "Kiln:12,Container:4". labor_shares holds the result.
alter table daily_labor_logs add column if not exists targets text not null default '';
alter table payroll_payouts add column if not exists is_advance boolean not null default false;
alter table export_container_costs add column if not exists labor_log_id integer references daily_labor_logs(id);

-- Where one day's pay goes. The shares of a log always add up to its pay.
-- Trading: the wage of a deleted container, or a change of pay after the container shipped.
-- An amount is below zero when pay was lowered after its run closed.
create table if not exists labor_shares (
  id serial primary key,
  log_id integer not null references daily_labor_logs(id),
  target text not null check (target in ('Kiln', 'Container', 'Sorting', 'General', 'Trading')),
  batch_id integer references production_batches(id),
  shipment_id integer references export_shipments(id) on delete set null,
  preparation_id integer references preparation_batches(id),
  amount numeric(18,2) not null,
  check ((target = 'Kiln') = (batch_id is not null))
);
create index if not exists labor_shares_log_idx on labor_shares (log_id);
create index if not exists labor_shares_batch_idx on labor_shares (batch_id);

insert into expense_categories (code, name_en, name_ar, account_code) values
  ('WorkerFood', 'Food and transport for live-in workers', 'إعاشة وانتقالات العمال المقيمين', '5200')
on conflict (code) do nothing;

/* ── which notebook and page a document came from ── */
do $$
declare t text;
begin
  foreach t in array array[
    'wood_deliveries', 'supplier_payments', 'production_batches', 'batch_direct_costs',
    'charcoal_purchases', 'preparation_batches', 'inventory_adjustments', 'sales_transactions',
    'sale_payments', 'customer_payments', 'daily_labor_logs', 'payroll_payouts', 'expenses_ledger',
    'export_shipments', 'export_container_costs', 'export_payments', 'owner_moves', 'wood_settlements'
  ] loop
    execute format('alter table %I add column if not exists source_note text not null default ''''', t);
  end loop;
end $$;

-- Fills what older books do not have. Runs here, and again after an older backup is
-- restored. It only touches rows that are still empty.
create or replace function plant_backfill_0018() returns void
language plpgsql
as $$
begin
  update wood_lots
     set value_piastres = round(tons_remaining * unit_cost * 100)::bigint
   where value_piastres is null;

  insert into labor_shares (log_id, target, batch_id, amount)
  select l.id, 'Kiln', c.batch_id, sum(c.amount)
    from daily_labor_logs l
    join batch_direct_costs c on c.source_type = 'Labor' and c.source_id = l.id
   where not exists (select 1 from labor_shares s where s.log_id = l.id)
   group by l.id, c.batch_id
  having sum(c.amount) <> 0;

  insert into labor_shares (log_id, target, amount)
  select l.id, 'General',
         l.computed_pay - coalesce((select sum(s.amount) from labor_shares s where s.log_id = l.id), 0)
    from daily_labor_logs l
   where l.computed_pay <> coalesce((select sum(s.amount) from labor_shares s where s.log_id = l.id), 0)
     and not exists (select 1 from labor_shares s where s.log_id = l.id and s.target <> 'Kiln');

  update daily_labor_logs l
     set targets = coalesce(
           (select 'Kiln:' || min(s.batch_id) from labor_shares s where s.log_id = l.id and s.target = 'Kiln'),
           'General')
   where targets = '';
end;
$$;
select plant_backfill_0018();
