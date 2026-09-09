-- Plant Ledger schema. Amounts numeric; live balances are computed, never stored.

create table if not exists accounts (
  code text primary key,
  name text not null,
  kind text not null
);

create table if not exists wood_types (
  id serial primary key,
  code text not null unique,
  name_en text not null,
  name_ar text not null,
  is_active boolean not null default true
);

create table if not exists charcoal_grades (
  id serial primary key,
  code text not null unique,
  name_en text not null,
  name_ar text not null,
  is_active boolean not null default true
);

create table if not exists bag_weights (
  id serial primary key,
  kg numeric(18,3) not null unique,
  is_active boolean not null default true
);

create table if not exists expense_categories (
  id serial primary key,
  code text not null unique,
  name_en text not null,
  name_ar text not null,
  account_code text not null references accounts(code),
  is_active boolean not null default true
);

create table if not exists chambers (
  id integer primary key,
  name_en text not null,
  name_ar text not null,
  status text not null default 'Available',
  is_active boolean not null default true
);

create table if not exists company_settings (
  id integer primary key check (id = 1),
  legal_name text not null,
  address text not null default '',
  tax_id text not null default '',
  phones text not null default '',
  logo_path text,
  default_bag_tare_kg numeric(18,3) not null default 0.300,
  backup_folder text not null default 'Documents/PlantBackups',
  yield_warn_min numeric(9,4) not null default 18.0000,
  yield_warn_max numeric(9,4) not null default 32.0000,
  localhost_port integer not null default 8080,
  demo_seeded boolean not null default false
);

create table if not exists plant_staff (
  user_id text primary key,
  display_name text not null,
  email text,
  role text not null,
  language text not null default 'en',
  is_active boolean not null default true,
  created_at_utc timestamptz not null default now()
);

create table if not exists suppliers (
  id serial primary key,
  name text not null,
  phone text not null default '',
  is_active boolean not null default true,
  notes text not null default ''
);

create table if not exists customers (
  id serial primary key,
  name text not null,
  customer_type text not null,
  phone text not null default '',
  is_active boolean not null default true,
  notes text not null default ''
);

create table if not exists workers (
  id serial primary key,
  name text not null,
  job_title text not null default '',
  base_daily_rate numeric(18,2) not null,
  is_active boolean not null default true
);

create table if not exists opening_balances (
  id serial primary key,
  party_type text not null,
  party_id integer,
  account_code text not null references accounts(code),
  doc_date date not null,
  amount numeric(18,2) not null,
  direction text not null,
  created_by text not null,
  created_at_utc timestamptz not null default now(),
  unique (party_type, party_id, account_code)
);

create table if not exists wood_deliveries (
  id serial primary key,
  doc_date date not null,
  supplier_id integer not null references suppliers(id),
  wood_type_id integer not null references wood_types(id),
  weight_tons numeric(18,4) not null,
  price_per_ton numeric(18,2) not null,
  total_amount numeric(18,2) not null,
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create table if not exists wood_lots (
  id serial primary key,
  delivery_id integer not null references wood_deliveries(id),
  wood_type_id integer not null references wood_types(id),
  unit_cost numeric(18,2) not null,
  tons_original numeric(18,4) not null,
  tons_remaining numeric(18,4) not null,
  doc_date date not null
);

create index if not exists wood_lots_fifo_idx
  on wood_lots (wood_type_id, doc_date, id);

create table if not exists supplier_payments (
  id serial primary key,
  doc_date date not null,
  supplier_id integer not null references suppliers(id),
  amount numeric(18,2) not null,
  payment_method text not null,
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create table if not exists production_batches (
  id serial primary key,
  chamber_id integer not null references chambers(id),
  status text not null,
  wood_type_id integer not null references wood_types(id),
  wood_consumed_tons numeric(18,4) not null default 0,
  fifo_wood_cost numeric(18,2) not null default 0,
  start_doc_date date not null,
  end_doc_date date,
  total_direct_cost numeric(18,2) not null default 0,
  total_batch_cost numeric(18,2) not null default 0,
  total_bags_produced integer,
  bag_weight_kg numeric(18,3),
  charcoal_grade_id integer references charcoal_grades(id),
  total_output_tons numeric(18,4),
  yield_percent numeric(9,4),
  cost_per_bag numeric(18,6),
  accept_abnormal_yield boolean not null default false,
  closed_at timestamptz,
  closed_by text,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create unique index if not exists ux_one_open_batch_per_chamber
  on production_batches (chamber_id)
  where status <> 'Closed';

create table if not exists batch_wood_layers (
  id serial primary key,
  batch_id integer not null references production_batches(id),
  wood_lot_id integer not null references wood_lots(id),
  take_tons numeric(18,4) not null,
  unit_cost numeric(18,2) not null,
  layer_cost numeric(18,2) not null
);

create table if not exists batch_direct_costs (
  id serial primary key,
  batch_id integer not null references production_batches(id),
  category_id integer not null references expense_categories(id),
  amount numeric(18,2) not null,
  payment_method text not null,
  doc_date date not null,
  description text not null default '',
  source_type text not null default 'Direct',
  source_id integer,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create table if not exists charcoal_lots (
  id serial primary key,
  batch_id integer not null references production_batches(id),
  grade_id integer not null references charcoal_grades(id),
  bag_weight_kg numeric(18,3) not null,
  bags_original integer not null,
  bags_remaining integer not null,
  tons_original numeric(18,4) not null,
  tons_remaining numeric(18,4) not null,
  cost_per_bag numeric(18,6) not null,
  closed_doc_date date not null
);

create index if not exists charcoal_lots_fifo_idx
  on charcoal_lots (grade_id, bag_weight_kg, closed_doc_date, id);

create table if not exists inventory_adjustments (
  id serial primary key,
  doc_date date not null,
  lot_id integer not null references charcoal_lots(id),
  bags_delta integer not null,
  reason text not null,
  cogs_amount numeric(18,2) not null,
  user_id text not null,
  created_at_utc timestamptz not null default now()
);

create table if not exists daily_labor_logs (
  id serial primary key,
  doc_date date not null,
  worker_id integer not null references workers(id),
  attendance text not null,
  earned_rate numeric(18,2) not null,
  bonus numeric(18,2) not null default 0,
  deduction numeric(18,2) not null default 0,
  computed_pay numeric(18,2) not null,
  chamber_id integer references chambers(id),
  batch_id integer references production_batches(id),
  notes text not null default '',
  created_by text not null,
  created_at_utc timestamptz not null default now(),
  unique (doc_date, worker_id)
);

create table if not exists payroll_payouts (
  id serial primary key,
  period_from date not null,
  period_to date not null,
  worker_id integer not null references workers(id),
  amount numeric(18,2) not null,
  payment_method text not null,
  doc_date date not null,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create table if not exists expenses_ledger (
  id serial primary key,
  doc_date date not null,
  category_id integer not null references expense_categories(id),
  amount numeric(18,2) not null,
  payment_method text not null,
  description text not null default '',
  chamber_id integer references chambers(id),
  batch_id integer references production_batches(id),
  receipt_path text,
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create table if not exists sales_transactions (
  id serial primary key,
  doc_date date not null,
  customer_id integer not null references customers(id),
  grade_id integer not null references charcoal_grades(id),
  bag_weight_kg numeric(18,3) not null,
  quantity_bags integer not null,
  total_weight_tons numeric(18,4) not null,
  unit_price numeric(18,2) not null,
  revenue numeric(18,2) not null,
  amount_paid numeric(18,2) not null,
  payment_method text not null,
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create table if not exists sale_lines_consumed (
  id serial primary key,
  sale_id integer not null references sales_transactions(id),
  charcoal_lot_id integer not null references charcoal_lots(id),
  bags integer not null,
  cogs_amount numeric(18,2) not null
);

create table if not exists customer_payments (
  id serial primary key,
  doc_date date not null,
  customer_id integer not null references customers(id),
  amount numeric(18,2) not null,
  payment_method text not null,
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create table if not exists export_shipments (
  id serial primary key,
  customer_id integer not null references customers(id),
  doc_date date not null,
  container_type text not null default '',
  container_number text not null default '',
  loading_port text not null default '',
  discharge_port text not null default '',
  booking_ref text not null default '',
  incoterm text not null default '',
  currency_usd numeric(18,2),
  revenue_egp numeric(18,2) not null,
  notes text not null default '',
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create table if not exists shipment_loads (
  id serial primary key,
  shipment_id integer not null references export_shipments(id),
  grade_id integer not null references charcoal_grades(id),
  bag_weight_kg numeric(18,3) not null,
  bags integer not null
);

create table if not exists shipment_load_consumed (
  id serial primary key,
  shipment_id integer not null references export_shipments(id),
  charcoal_lot_id integer not null references charcoal_lots(id),
  bags integer not null,
  cogs_amount numeric(18,2) not null
);

create table if not exists shipping_costs (
  id serial primary key,
  shipment_id integer not null references export_shipments(id),
  kind text not null,
  amount numeric(18,2) not null,
  payment_method text not null,
  doc_date date not null,
  created_by text not null
);

create table if not exists treasury_ledger (
  id serial primary key,
  doc_date date not null,
  direction text not null,
  wallet text not null,
  amount numeric(18,2) not null,
  source_type text not null,
  source_id integer not null,
  description text not null default ''
);

create table if not exists daily_reconciliation (
  id serial primary key,
  doc_date date not null,
  wallet text not null,
  opening_book numeric(18,2) not null,
  counted_cash numeric(18,2) not null,
  variance numeric(18,2) not null,
  notes text not null default '',
  created_by text not null,
  unique (doc_date, wallet)
);

create table if not exists journal_entries (
  id serial primary key,
  source_type text not null,
  source_id integer not null,
  doc_date date not null,
  memo text not null default '',
  created_by text not null,
  created_at_utc timestamptz not null default now(),
  unique (source_type, source_id)
);

create table if not exists journal_lines (
  id serial primary key,
  entry_id integer not null references journal_entries(id) on delete cascade,
  account_code text not null references accounts(code),
  debit numeric(18,2) not null default 0,
  credit numeric(18,2) not null default 0,
  memo text not null default ''
);

create table if not exists audit_log (
  id serial primary key,
  utc timestamptz not null default now(),
  user_id text not null,
  entity text not null,
  entity_id text not null,
  action text not null,
  before_json text,
  after_json text,
  reason text
);

create table if not exists batch_reopens (
  id serial primary key,
  batch_id integer not null references production_batches(id),
  reason text not null,
  user_id text not null,
  utc timestamptz not null default now()
);
