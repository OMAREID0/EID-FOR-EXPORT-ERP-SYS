-- Day 3: dated prices and rates, several species in one kiln, the average bag weight,
-- factory overhead charged to runs, and the hand-over from the Factory to Trading.
-- The hand-over price is never posted. Each lot carries it as one extra number.

create table if not exists dated_rates (
  id serial primary key,
  -- MarketPrice  EGP per bag, key = species code and listed bag kg, such as lemon:20.000
  -- Overhead     EGP per ton of wood
  -- AdminShare   percent of Admin costs the Factory carries, key = Factory
  -- Tax          percent of operating profit
  -- GradeValue   relative value of a sorted grade, key = grade code
  kind text not null check (kind in ('MarketPrice', 'Overhead', 'AdminShare', 'Tax', 'GradeValue')),
  key text not null default '',
  from_date date not null,
  value numeric(18,6) not null check (value >= 0),
  created_by text not null default 'system',
  created_at_utc timestamptz not null default now(),
  unique (kind, key, from_date)
);
insert into dated_rates (kind, key, from_date, value) values ('AdminShare', 'Factory', '2000-01-01', 50)
on conflict (kind, key, from_date) do nothing;

insert into accounts (code, name, kind, report_class, cost_center, name_ar) values
  ('5700', 'StockCountDifference', 'expense', 'expense', 'Trading', 'فروق جرد المخزون')
on conflict (code) do nothing;

-- Categories only the program uses. They are not offered when typing an expense.
alter table expense_categories add column if not exists is_system boolean not null default false;
insert into expense_categories (code, name_en, name_ar, account_code, is_system) values
  ('Overhead', 'Factory overhead', 'مصاريف المصنع المحملة', '4160', true)
on conflict (code) do nothing;

/* ── kiln runs ── */
alter table production_batches add column if not exists average_bag_kg numeric(18,3);
alter table production_batches add column if not exists overhead_rate numeric(18,6);

-- One row per species in the kiln. production_batches keeps the species with the most tons.
create table if not exists batch_species (
  id serial primary key,
  batch_id integer not null references production_batches(id),
  wood_type_id integer not null references wood_types(id),
  tons numeric(18,4) not null check (tons > 0),
  wood_cost numeric(18,2) not null,
  -- Filled when the run closes, emptied when it is reopened.
  shared_cost numeric(18,2) not null default 0,
  bags integer,
  market_price numeric(18,6),
  unique (batch_id, wood_type_id)
);
create index if not exists batch_species_type_idx on batch_species (wood_type_id, batch_id);

-- The day each step began. Runs from before this table have no rows.
create table if not exists batch_steps (
  id serial primary key,
  batch_id integer not null references production_batches(id),
  status text not null,
  doc_date date not null,
  created_by text not null,
  unique (batch_id, status)
);

/* ── charcoal lots ── */
-- What Trading would have paid above the real cost, for the bags still in the lot.
alter table charcoal_lots add column if not exists internal_piastres bigint not null default 0;
alter table charcoal_lots add column if not exists wood_type_id integer references wood_types(id);
-- A container can take part of a bag, so the next sale may take the rest of it. These four
-- columns only held whole bags, and that sale was refused by the database.
alter table sale_lines_consumed alter column bags type numeric(18,3);
alter table sales_transactions alter column quantity_bags type numeric(18,3);
alter table charcoal_purchases alter column bags type numeric(18,3);
alter table inventory_adjustments alter column bags_delta type numeric(18,3);
-- Set when its run is reopened. The lot stays, because the moves below name it.
alter table charcoal_lots add column if not exists cancelled_on date;

-- Every move of charcoal in or out of the lots, with its real cost and internal profit.
-- Signed: what a lot gains is above zero. Rows are only added, never changed.
create table if not exists internal_moves (
  id serial primary key,
  doc_date date not null,
  kind text not null check (kind in
    ('HandOver', 'Reopen', 'Sold', 'Count', 'Reversal', 'Sort', 'Shipped')),
  lot_id integer references charcoal_lots(id),
  batch_id integer references production_batches(id),
  source_type text not null,
  source_id integer not null,
  bags numeric(18,3) not null,
  cost_piastres bigint not null,
  internal_piastres bigint not null,
  -- The first day of the closed month this row corrects.
  corrects_on date
);
create index if not exists internal_moves_date_idx on internal_moves (doc_date);
create index if not exists internal_moves_source_idx on internal_moves (source_type, source_id);
create index if not exists internal_moves_lot_idx on internal_moves (lot_id);

-- Fills what older books do not have. Runs here, and again after an older backup is restored.
create or replace function plant_backfill_0019() returns void
language plpgsql
as $$
begin
  insert into batch_species (batch_id, wood_type_id, tons, wood_cost, shared_cost, bags)
  select b.id, b.wood_type_id, b.wood_consumed_tons, b.fifo_wood_cost,
         case when b.status = 'Closed' then b.total_direct_cost else 0 end,
         case when b.status = 'Closed' then b.total_bags_produced end
    from production_batches b
   where b.wood_consumed_tons > 0
     and not exists (select 1 from batch_species s where s.batch_id = b.id);

  update charcoal_lots l
     set wood_type_id = b.wood_type_id
    from production_batches b
   where b.id = l.batch_id and l.wood_type_id is null;

  update charcoal_lots l
     set wood_type_id = w.id
    from charcoal_grades g join wood_types w on w.code = g.code
   where g.id = l.grade_id and l.batch_id is null and l.wood_type_id is null;
end;
$$;
select plant_backfill_0019();
