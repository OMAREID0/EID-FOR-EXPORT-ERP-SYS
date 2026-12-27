-- Day 4: sorting into four grades, sales by channel with their own costs, packing bags as a
-- stock of their own, and corrections of posted documents.

/* ── grades ── */
insert into charcoal_grades (code, name_en, name_ar) values ('natural', 'Lump charcoal', 'فحم')
on conflict (code) do nothing;
update charcoal_grades set name_en = 'Coarse' where code = 'dars' and name_en = 'Dars';
update charcoal_grades set name_en = 'Chips' where code = 'sinn' and name_en = 'Sinn';
update charcoal_grades set name_en = 'Dust' where code = 'turaab' and name_en = 'Turaab';

/* ── sorting orders (the preparation tables) ── */
alter table preparation_batches drop constraint if exists preparation_batches_status_check;
alter table preparation_batches add constraint preparation_batches_status_check
  check (status in ('Closed', 'Reversed'));
-- Bags taken × their average weight. The scale (input_kg) decides; a big gap is a warning.
alter table preparation_batches add column if not exists expected_kg numeric(18,3) not null default 0;
-- Sorting wages of the day that belong to this order. Part of the value of its lots.
alter table preparation_batches add column if not exists labor_cost numeric(18,2) not null default 0;
alter table preparation_batches add column if not exists reversed_on date;
-- The relative value used to split the cost, kept so a later change never touches this order.
alter table preparation_outputs add column if not exists grade_value numeric(18,6);

/* ── sales ── */
alter table sales_transactions add column if not exists channel text not null default 'Local';
alter table sales_transactions drop constraint if exists sales_transactions_channel_chk;
alter table sales_transactions add constraint sales_transactions_channel_chk
  check (channel in ('Shop', 'Local', 'Export'));
-- Sorted charcoal is sold by the kilo. These say how it was packed.
alter table sales_transactions add column if not exists bag_type_id integer references bag_types(id);
alter table sales_transactions add column if not exists bag_count integer;
alter table sales_transactions add column if not exists average_bag_kg numeric(18,3);

-- The money received with the invoice is part of the sale's own entry. Later payments have theirs.
alter table sale_payments add column if not exists with_sale boolean not null default false;

create table if not exists sale_costs (
  id serial primary key,
  sale_id integer not null references sales_transactions(id),
  kind text not null check (kind in ('Transport', 'Loading', 'Commission', 'Other')),
  amount numeric(18,2) not null check (amount > 0),
  payment_method text not null,
  supplier_id integer references suppliers(id),
  doc_date date not null,
  created_by text not null
);
create index if not exists sale_costs_sale_idx on sale_costs (sale_id);

insert into accounts (code, name, kind, report_class, cost_center, name_ar) values
  ('5710', 'SellingCosts', 'expense', 'expense', 'Trading', 'مصاريف البيع')
on conflict (code) do nothing;

/* ── containers take sorted charcoal ── */
alter table export_pack_lines add column if not exists grade_id integer references charcoal_grades(id);

/* ── packing bags ── */
create table if not exists packing_items (
  id serial primary key,
  name text not null unique,
  bag_type_id integer references bag_types(id),
  quantity integer not null default 0 check (quantity >= 0),
  value_piastres bigint not null default 0,
  is_active boolean not null default true
);
-- Signed from the side of the stock.
create table if not exists packing_moves (
  id serial primary key,
  doc_date date not null,
  item_id integer not null references packing_items(id),
  kind text not null check (kind in ('Bought', 'Kiln', 'Sale', 'Container', 'Count', 'FromCharcoal', 'Reversal')),
  quantity integer not null,
  value_piastres bigint not null,
  source_type text not null,
  source_id integer not null
);
create index if not exists packing_moves_source_idx on packing_moves (source_type, source_id);
create table if not exists packing_purchases (
  id serial primary key,
  doc_date date not null,
  supplier_id integer references suppliers(id),
  item_id integer not null references packing_items(id),
  quantity integer not null check (quantity > 0),
  total_amount numeric(18,2) not null check (total_amount >= 0),
  payment_method text not null,
  notes text not null default '',
  source_note text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

/* ── kiln runs opened again ── */
-- A finished run can be opened again to put it right, also while its kiln holds a new load.
-- It keeps its finish date, and it does not occupy the kiln.
alter table production_batches add column if not exists reopened boolean not null default false;
drop index if exists ux_one_open_batch_per_chamber;
create unique index if not exists ux_one_running_batch_per_chamber
  on production_batches (chamber_id) where status <> 'Closed' and not reopened;

/* ── wages ── */
-- A day keeps the rates it was typed with, so a raise never changes an old day.
alter table daily_labor_logs add column if not exists day_rate numeric(18,2);
alter table daily_labor_logs add column if not exists night_rate numeric(18,2) not null default 0;

/* ── corrections ── */
-- A posted document is never edited. Correcting it takes it back and posts a new one.
-- reversed_on   the day it was taken back
-- replaces_id   on the new document: the one it stands for
do $$
declare t text;
begin
  foreach t in array array[
    'wood_deliveries', 'supplier_payments', 'charcoal_purchases', 'packing_purchases',
    'sales_transactions', 'sale_payments', 'customer_payments', 'expenses_ledger',
    'batch_direct_costs', 'payroll_payouts', 'owner_moves', 'export_container_costs'
  ] loop
    execute format('alter table %I add column if not exists reversed_on date', t);
    execute format('alter table %I add column if not exists replaces_id integer', t);
  end loop;
end $$;
alter table wood_lots add column if not exists cancelled_on date;

-- Set on entries that put right a document of a closed month: the date of that document.
-- Every profit line of such an entry counts as a correction, not as this month's work.
-- The program sets app.corrects_on for the length of one correction.
alter table journal_entries add column if not exists corrects_on date
  default nullif(current_setting('app.corrects_on', true), '')::date;
alter table internal_moves alter column corrects_on
  set default nullif(current_setting('app.corrects_on', true), '')::date;

-- Cost that was corrected after the charcoal had left its lot, by the document that took it.
-- It is in cost of sales. Taking that document back gives the money back to the lot.
create table if not exists late_costs (
  id serial primary key,
  doc_date date not null,
  source_type text not null,
  source_id integer not null,
  lot_id integer not null references charcoal_lots(id),
  sale_id integer references sales_transactions(id),
  shipment_id integer references export_shipments(id) on delete set null,
  preparation_id integer references preparation_batches(id),
  amount_piastres bigint not null,
  internal_piastres bigint not null default 0,
  returned boolean not null default false
);
create index if not exists late_costs_sale_idx on late_costs (sale_id);

-- A purchase paid at once has its own supplier payment. Both are corrected together.
alter table supplier_payments add column if not exists purchase_id integer references charcoal_purchases(id);
alter table supplier_payments add column if not exists packing_purchase_id integer references packing_purchases(id);

-- Fills what older books do not have. Runs here, and again after an older backup is restored.
create or replace function plant_backfill_0020() returns void
language plpgsql
as $$
begin
  -- Sorted charcoal is held in kilograms: "bags" of 1 kg.
  insert into bag_weights (kg) values (1.000) on conflict (kg) do nothing;
  insert into dated_rates (kind, key, from_date, value)
  select 'GradeValue', v.key, '2000-01-01', v.value
    from (values ('natural', 1.0), ('dars', 0.6), ('sinn', 0.3), ('turaab', 0.05)) v(key, value)
   where not exists (select 1 from dated_rates r where r.kind = 'GradeValue' and r.key = v.key);

  update daily_labor_logs l
     set day_rate = case l.attendance when 'Full' then l.earned_rate when 'Half' then l.earned_rate * 2
                    else (select w.base_daily_rate from workers w where w.id = l.worker_id) end
   where l.day_rate is null;

  update export_pack_lines set grade_id = (select id from charcoal_grades where code = 'natural')
   where grade_id is null;

  update sale_payments p set with_sale = true
   where not with_sale
     and not exists (select 1 from journal_entries e where e.source_type = 'SalePayment' and e.source_id = p.id);
end;
$$;
select plant_backfill_0020();
