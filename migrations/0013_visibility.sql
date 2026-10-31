-- Preparation stage, wood drying, lot origin, and labor attached to a lot.
-- The fixed dust percent on a sale or a ship stays. This stage is optional.

alter table wood_lots
  add column if not exists stage text not null default 'Ready';
alter table wood_lots
  drop constraint if exists wood_lots_stage_chk;
alter table wood_lots
  add constraint wood_lots_stage_chk check (stage in ('Stock', 'Drying', 'Ready'));
alter table wood_lots
  add column if not exists moisture_note text not null default '';
alter table wood_lots
  add column if not exists storage_location text not null default '';
alter table wood_lots
  add column if not exists drying_started_on date;
alter table wood_lots
  add column if not exists ready_on date;

alter table wood_deliveries
  add column if not exists moisture_note text not null default '';
alter table wood_deliveries
  add column if not exists storage_location text not null default '';

alter table charcoal_lots
  add column if not exists origin text not null default 'Kiln';
alter table charcoal_lots
  drop constraint if exists charcoal_lots_origin_chk;
alter table charcoal_lots
  add constraint charcoal_lots_origin_chk
  check (origin in ('Kiln', 'Purchase', 'Preparation', 'Sift'));
alter table charcoal_lots
  add column if not exists prep_kind text;

update charcoal_lots set origin = 'Purchase' where purchase_id is not null;

alter table company_settings
  add column if not exists idle_cash_egp numeric(18,2) not null default 0;
alter table company_settings
  add column if not exists low_wood_tons numeric(18,4) not null default 1;
alter table company_settings
  add column if not exists low_yield_percent numeric(9,2) not null default 15;

insert into charcoal_grades (code, name_en, name_ar) values
  ('turaab', 'Turaab', 'تراب'),
  ('sinn', 'Sinn', 'سن'),
  ('dars', 'Dars', 'درس')
on conflict (code) do update set name_en = excluded.name_en, name_ar = excluded.name_ar;

create table if not exists preparation_batches (
  id serial primary key,
  doc_date date not null,
  status text not null default 'Closed' check (status in ('Closed')),
  allocation text not null default 'Primary' check (allocation in ('Primary', 'Value')),
  input_kg numeric(18,3) not null,
  good_kg numeric(18,3) not null,
  turaab_kg numeric(18,3) not null,
  sinn_kg numeric(18,3) not null,
  dars_kg numeric(18,3) not null,
  input_value numeric(18,2) not null,
  added_cost numeric(18,2) not null default 0,
  output_value numeric(18,2) not null,
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now(),
  check (good_kg + turaab_kg + sinn_kg + dars_kg = input_kg)
);

create table if not exists preparation_inputs (
  id serial primary key,
  batch_id integer not null references preparation_batches(id),
  lot_id integer not null references charcoal_lots(id),
  kg numeric(18,3) not null,
  bags numeric(18,3) not null,
  value_piastres bigint not null
);

create table if not exists preparation_outputs (
  id serial primary key,
  batch_id integer not null references preparation_batches(id),
  lot_id integer not null references charcoal_lots(id),
  kind text not null check (kind in ('Natural', 'Turaab', 'Sinn', 'Dars')),
  kg numeric(18,3) not null,
  bags numeric(18,3) not null,
  value_piastres bigint not null
);

create table if not exists preparation_costs (
  id serial primary key,
  batch_id integer not null references preparation_batches(id),
  doc_date date not null,
  amount numeric(18,2) not null,
  payment_method text not null,
  description text not null default '',
  created_by text not null
);

create table if not exists purchase_costs (
  id serial primary key,
  purchase_id integer not null references charcoal_purchases(id),
  lot_id integer not null references charcoal_lots(id),
  doc_date date not null,
  amount numeric(18,2) not null,
  payment_method text not null,
  description text not null default '',
  created_by text not null
);

create table if not exists labor_allocations (
  id serial primary key,
  doc_date date not null,
  worker_id integer not null references workers(id),
  stage text not null check (stage in ('Wood', 'Kiln', 'Preparation', 'Packing', 'Export', 'General')),
  hours numeric(8,2) not null,
  overtime_hours numeric(8,2) not null default 0,
  amount numeric(18,2) not null,
  batch_id integer references production_batches(id),
  preparation_id integer references preparation_batches(id),
  shipment_id integer references export_shipments(id),
  purchase_id integer references charcoal_purchases(id),
  account_code text not null,
  created_by text not null
);

create index if not exists preparation_inputs_lot_idx on preparation_inputs (lot_id);
create index if not exists preparation_outputs_lot_idx on preparation_outputs (lot_id);
create index if not exists labor_allocations_doc_idx on labor_allocations (doc_date, stage);
