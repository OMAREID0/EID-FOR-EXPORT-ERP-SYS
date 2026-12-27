-- The first day of the books: what the factory had already. Money and debts are in
-- opening_balances and assets in fixed_assets. This is for wood, kilns in progress, charcoal and
-- empty bags. Safe to run twice.

create table if not exists opening_items (
  id serial primary key,
  doc_date date not null,
  kind text not null check (kind in ('Wood', 'Kiln', 'Charcoal', 'Bags')),
  -- The wood lot, the kiln run, the charcoal lot, or the kind of empty bag.
  ref_id integer not null,
  quantity numeric(18,4) not null check (quantity > 0),
  value numeric(18,2) not null check (value >= 0),
  reversed_on date,
  replaces_id integer,
  source_note text not null default coalesce(current_setting('app.source_note', true), ''),
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

-- A balance that was typed wrong is taken back, and typed again.
alter table opening_balances add column if not exists reversed_on date;
alter table opening_balances add column if not exists replaces_id integer;
alter table opening_balances drop constraint if exists opening_balances_party_type_party_id_account_code_key;
create unique index if not exists ux_one_opening_per_party
  on opening_balances (party_type, party_id, account_code) where reversed_on is null;

alter table charcoal_lots drop constraint if exists charcoal_lots_origin_chk;
alter table charcoal_lots add constraint charcoal_lots_origin_chk
  check (origin in ('Kiln', 'Purchase', 'Preparation', 'Sift', 'Opening'));

-- Wood that a count found before the first truck costs like the piles of the first day, and follows them.
alter table wood_lots add column if not exists like_first_day boolean not null default false;

-- The page is kept as it was typed, also after it is posted.
alter table company_settings add column if not exists opening_page jsonb;

-- What a posted day looks up again and again. Without these it reads whole tables, which grow
-- every day.
create index if not exists batch_direct_costs_batch_idx on batch_direct_costs (batch_id);
create index if not exists batch_direct_costs_source_idx on batch_direct_costs (source_type, source_id);
create index if not exists batch_wood_layers_batch_idx on batch_wood_layers (batch_id);
create index if not exists batch_wood_layers_lot_idx on batch_wood_layers (wood_lot_id);
create index if not exists sale_lines_consumed_sale_idx on sale_lines_consumed (sale_id);
create index if not exists sale_lines_consumed_lot_idx on sale_lines_consumed (charcoal_lot_id);
create index if not exists sales_transactions_customer_idx on sales_transactions (customer_id);
create index if not exists daily_labor_logs_worker_idx on daily_labor_logs (worker_id, doc_date);
create index if not exists daily_labor_logs_date_idx on daily_labor_logs (doc_date);
create index if not exists treasury_ledger_source_idx on treasury_ledger (source_type, source_id);
create index if not exists treasury_ledger_date_idx on treasury_ledger (doc_date);
create index if not exists preparation_outputs_batch_idx on preparation_outputs (batch_id);
create index if not exists wood_deliveries_supplier_idx on wood_deliveries (supplier_id);

-- Names that came with the older program. Runs here, and again after an older backup is restored.
create or replace function plant_backfill_0023() returns void
language plpgsql
as $$
begin
  -- This company was never his, and its name and address print on the export papers.
  update company_settings set legal_name = 'EID FOR EXPORT' where legal_name = 'Nile Kiln Charcoal';
  update company_settings set address = '' where address = 'Industrial Zone, Giza, Egypt';
  update charcoal_grades set name_en = 'Coarse' where code = 'dars' and name_en = 'Dars';
  update charcoal_grades set name_en = 'Chips' where code = 'sinn' and name_en = 'Sinn';
  update charcoal_grades set name_en = 'Dust' where code = 'turaab' and name_en = 'Turaab';
  -- "25.000 kg" is a bag of 25 kg.
  update bag_types
     set name_en = regexp_replace(regexp_replace(name_en, '^(\d+)\.0+ kg$', '\1 kg'), '^(\d+\.\d*[1-9])0+ kg$', '\1 kg'),
         name_ar = regexp_replace(regexp_replace(name_ar, '^(\d+)\.0+ كجم$', '\1 كجم'), '^(\d+\.\d*[1-9])0+ كجم$', '\1 كجم');
end;
$$;
select plant_backfill_0023();
