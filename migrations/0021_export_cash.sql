-- Day 5: export invoices in foreign currency, container costs at any time, rebates, transfers
-- between own cash boxes, the bank's fee on transfers, and the asset list.

insert into accounts (code, name, kind, report_class, cost_center, name_ar) values
  -- Everything a container cost until its invoice: its own costs, and its charcoal once shipped.
  ('1420', 'ContainersNotInvoiced', 'asset', 'balance', 'None', 'حاويات لم تصدر فاتورتها')
on conflict (code) do nothing;
-- A rebate counts in the month its money arrives.
update accounts set report_class = 'revenue' where code = '4300';

/* ── containers ── */
alter table export_shipments add column if not exists currency text not null default 'EGP';
alter table export_shipments drop constraint if exists export_shipments_currency_chk;
alter table export_shipments add constraint export_shipments_currency_chk check (currency in ('EGP', 'USD', 'EUR'));
-- True when its charcoal went to account 1420 at shipping. Containers shipped before this
-- update put it in cost of sales at once, and keep that way.
alter table export_shipments add column if not exists cost_held boolean not null default false;
-- Shown next to the container. Not part of any profit until the money arrives.
alter table export_shipments add column if not exists expected_rebate numeric(18,2) not null default 0;
-- Set when an invoice of a closed month was taken back: the date that is being put right.
alter table export_shipments add column if not exists corrects_on date;

create table if not exists export_invoices (
  id serial primary key,
  shipment_id integer not null references export_shipments(id),
  doc_date date not null,
  currency text not null check (currency in ('EGP', 'USD', 'EUR')),
  -- EGP for one unit of the currency on the day of the invoice.
  fx_rate numeric(18,6) not null check (fx_rate > 0),
  -- Set when the whole container was priced by the ton, in the invoice currency.
  price_per_ton numeric(18,2),
  total_fc numeric(18,2) not null,
  revenue_egp numeric(18,2) not null,
  corrects_on date default nullif(current_setting('app.corrects_on', true), '')::date,
  reversed_on date,
  replaces_id integer,
  source_note text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);
create unique index if not exists ux_one_invoice_per_container on export_invoices (shipment_id) where reversed_on is null;

-- amount     what the payment takes off the customer's debt, in EGP at the invoice rate
-- amount_fc  what he paid, in the invoice currency
-- cash_egp   what arrived in the cash box or the bank
-- Before there is an invoice, amount is the same as cash_egp.
alter table export_payments add column if not exists amount_fc numeric(18,2);
alter table export_payments add column if not exists fx_rate numeric(18,6);
alter table export_payments add column if not exists cash_egp numeric(18,2);
alter table export_payments add column if not exists reversed_on date;
alter table export_payments add column if not exists replaces_id integer;

-- The balance account that holds this cost until it becomes an expense, and how much of it did.
alter table export_container_costs add column if not exists asset_account text not null default '1350';
alter table export_container_costs add column if not exists expensed_piastres bigint not null default 0;
-- Empty bags that turn out to have been almost free cost their container nothing.
alter table export_container_costs drop constraint if exists export_container_costs_amount_check;
alter table export_container_costs add constraint export_container_costs_amount_check check (amount >= 0);
-- Internal profit of the bags a container took. It counts as earned when the container is invoiced.
alter table shipment_load_consumed add column if not exists internal_piastres bigint not null default 0;
-- Where a late cost waits until its sale: with the charcoal, or with a container that has no
-- invoice yet. It is expensed once it is in cost of sales.
alter table late_costs add column if not exists asset_account text not null default '1400';
alter table late_costs add column if not exists expensed boolean not null default true;
-- Set for bags that a count missed or found.
alter table late_costs add column if not exists adjustment_id integer references inventory_adjustments(id);
alter table inventory_adjustments add column if not exists reversed_on date;
-- Set when a finished run of a closed month was opened again: the date that is being put right.
alter table production_batches add column if not exists corrects_on date;
-- And the empty bags it was packed in, so the finish form starts from them.
alter table production_batches add column if not exists packed_in jsonb;
-- Wood found by a count has the price of the last delivery, and follows it when that is put right.
alter table wood_lots add column if not exists priced_from integer references wood_deliveries(id);

-- The price of a kilogram can have more than two decimals.
alter table sales_transactions alter column unit_price type numeric(18,5);
alter table charcoal_purchases alter column price_per_bag type numeric(18,5);

-- A cost added to bought charcoal can be corrected and cancelled like every other document.
alter table purchase_costs add column if not exists reversed_on date;
alter table purchase_costs add column if not exists replaces_id integer;
alter table purchase_costs add column if not exists client_nonce text unique;

create table if not exists export_rebates (
  id serial primary key,
  doc_date date not null,
  -- Empty when one payment covers many containers.
  shipment_id integer references export_shipments(id),
  amount numeric(18,2) not null check (amount > 0),
  wallet text not null check (wallet in ('Vault', 'Bank', 'Bank2', 'Shop')),
  notes text not null default '',
  reversed_on date,
  replaces_id integer,
  source_note text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

/* ── cash ── */
create table if not exists cash_transfers (
  id serial primary key,
  doc_date date not null,
  from_wallet text not null check (from_wallet in ('Vault', 'Bank', 'Bank2', 'Shop')),
  to_wallet text not null check (to_wallet in ('Vault', 'Bank', 'Bank2', 'Shop')),
  amount numeric(18,2) not null check (amount > 0),
  notes text not null default '',
  reversed_on date,
  replaces_id integer,
  source_note text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now(),
  check (from_wallet <> to_wallet)
);

-- What the bank takes for a payment made by transfer. One row for each payment.
create table if not exists bank_fees (
  id serial primary key,
  doc_date date not null,
  wallet text not null check (wallet in ('Bank', 'Bank2')),
  amount numeric(18,2) not null check (amount > 0),
  source_type text not null,
  source_id integer not null,
  reversed_on date,
  replaces_id integer,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);
create index if not exists bank_fees_source_idx on bank_fees (source_type, source_id);

alter table dated_rates drop constraint if exists dated_rates_kind_check;
-- BankFee  percent the bank takes of a payment by transfer
alter table dated_rates add constraint dated_rates_kind_check
  check (kind in ('MarketPrice', 'Overhead', 'AdminShare', 'Tax', 'GradeValue', 'BankFee'));

/* ── assets ── */
create table if not exists fixed_assets (
  id serial primary key,
  -- The day it was bought, or the day it was put on the list.
  doc_date date not null,
  name text not null,
  center text not null check (center in ('Factory', 'Trading')),
  value numeric(18,2) not null check (value > 0),
  -- The first month that carries a part of its cost.
  start_month date not null check (extract(day from start_month) = 1),
  -- Empty for land, which keeps its value.
  life_months integer check (life_months > 0),
  -- Owned: he had it before these books.
  payment_method text not null,
  supplier_id integer references suppliers(id),
  notes text not null default '',
  disposed_on date,
  disposal_amount numeric(18,2),
  disposal_wallet text,
  reversed_on date,
  replaces_id integer,
  source_note text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);
-- What each closed month took of each asset.
create table if not exists asset_depreciation (
  id serial primary key,
  asset_id integer not null references fixed_assets(id),
  month date not null,
  amount numeric(18,2) not null check (amount > 0),
  unique (asset_id, month)
);

-- Fills what older books do not have. Runs here, and again after an older backup is restored.
create or replace function plant_backfill_0021() returns void
language plpgsql
as $$
begin
  insert into dated_rates (kind, key, from_date, value)
  select 'BankFee', '', '2000-01-01', 1
   where not exists (select 1 from dated_rates where kind = 'BankFee');

  insert into export_invoices (shipment_id, doc_date, currency, fx_rate, total_fc, revenue_egp, created_by, corrects_on)
  select e.id, e.invoice_date, 'EGP', 1, e.revenue_egp, e.revenue_egp, e.created_by, null
    from export_shipments e
   where e.status = 'Shipped' and e.invoice_date is not null
     and not exists (select 1 from export_invoices i where i.shipment_id = e.id);

  update export_payments set cash_egp = amount, amount_fc = amount, fx_rate = 1 where cash_egp is null;

  -- Charcoal bought and paid at once: older books do not say which payment belongs to which purchase.
  update supplier_payments s set purchase_id = p.id
    from charcoal_purchases p
   where s.purchase_id is null and s.client_nonce = p.client_nonce || ':pay';
  update supplier_payments s set purchase_id = pair.purchase_id
    from (select pay.id, buy.id as purchase_id
            from (select x.*, row_number() over (partition by supplier_id, doc_date, amount, payment_method order by id) as n
                    from supplier_payments x
                   where purchase_id is null and packing_purchase_id is null and notes = 'Bag purchase') pay
            join (select x.*, row_number() over (partition by supplier_id, doc_date, total_amount, payment_method order by id) as n
                    from charcoal_purchases x
                   where not exists (select 1 from supplier_payments held where held.purchase_id = x.id)) buy
              on buy.supplier_id = pay.supplier_id and buy.doc_date = pay.doc_date
             and buy.total_amount = pay.amount and buy.payment_method = pay.payment_method and buy.n = pay.n) pair
   where s.id = pair.id;

  -- Shipped before the update: these costs became an expense with the shipping.
  update export_container_costs c
     set expensed_piastres = round(c.amount * 100)
    from export_shipments e
   where e.id = c.shipment_id and e.status <> 'Preparing' and not e.cost_held
     and c.asset_account = '1350' and c.expensed_piastres = 0 and c.reversed_on is null;
end;
$$;
select plant_backfill_0021();
