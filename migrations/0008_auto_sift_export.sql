-- v7: automatic dust-on-sale/pack, Dust stock, export containers.

alter table company_settings
  add column if not exists sift_per_10 numeric(9,2) not null default 1.80;

insert into bag_weights (kg) values (3.000) on conflict (kg) do nothing;

create table if not exists export_pack_sizes (
  id serial primary key,
  kg numeric(18,3) not null unique,
  name_en text not null,
  name_ar text not null,
  is_active boolean not null default true
);

insert into export_pack_sizes (kg, name_en, name_ar)
values
  (3.000, '3 kg pack', 'عبوة 3 كجم'),
  (5.000, '5 kg pack', 'عبوة 5 كجم'),
  (10.000, '10 kg pack', 'عبوة 10 كجم'),
  (20.000, '20 kg pack', 'عبوة 20 كجم')
on conflict (kg) do nothing;

alter table export_shipments
  add column if not exists status text not null default 'Preparing';
alter table export_shipments
  add column if not exists seal_no text not null default '';
alter table export_shipments
  add column if not exists vessel_bl text not null default '';
alter table export_shipments
  add column if not exists ship_date date;
alter table export_shipments
  add column if not exists source_bag_weight_kg numeric(18,3) not null default 20.000;
alter table export_shipments
  add column if not exists amount_paid numeric(18,2) not null default 0;
alter table export_shipments
  add column if not exists invoice_date date;
alter table export_shipments
  add column if not exists product_cogs numeric(18,2) not null default 0;
alter table export_shipments
  add column if not exists logistics_cogs numeric(18,2) not null default 0;
alter table export_shipments
  add column if not exists labor_notes text not null default '';
alter table export_shipments
  add column if not exists client_nonce text;
create unique index if not exists export_shipments_nonce_uidx
  on export_shipments (client_nonce) where client_nonce is not null;

-- Legacy one-shot rows were already shipped.
update export_shipments set status = 'Shipped'
  where status is null or status = '' or (status = 'Preparing' and ship_date is not null);

create table if not exists export_pack_lines (
  id serial primary key,
  shipment_id integer not null references export_shipments(id) on delete cascade,
  pack_size_kg numeric(18,3) not null,
  bags integer not null check (bags > 0),
  line_net_kg numeric(18,3) not null,
  unit_price numeric(18,2) not null default 0
);

create table if not exists export_container_costs (
  id serial primary key,
  shipment_id integer not null references export_shipments(id) on delete cascade,
  kind text not null,
  doc_date date not null,
  amount numeric(18,2) not null check (amount > 0),
  payment_method text not null,
  supplier_id integer references suppliers(id),
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create table if not exists export_payments (
  id serial primary key,
  shipment_id integer not null references export_shipments(id),
  doc_date date not null,
  amount numeric(18,2) not null check (amount > 0),
  wallet text not null check (wallet in ('Vault', 'Bank')),
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create index if not exists export_payments_ship_idx on export_payments (shipment_id, doc_date, id);

create table if not exists auto_sift_events (
  id serial primary key,
  source_type text not null,
  source_id integer not null,
  doc_date date not null,
  yard_bags integer not null,
  dust_bags integer not null,
  consumed_value numeric(18,2) not null,
  cogs_amount numeric(18,2) not null,
  dust_value numeric(18,2) not null,
  cost_each numeric(18,6) not null,
  dust_lot_id integer references charcoal_lots(id),
  created_by text not null,
  created_at_utc timestamptz not null default now(),
  unique (source_type, source_id)
);
