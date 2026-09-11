-- v10: dust is cut FROM yard bags (percent), container void + files.

alter table company_settings
  add column if not exists sift_percent numeric(9,2) not null default 15.00;

-- Live persist that already ran the March demo: 1.80 per 10 → 18%.
-- Fresh books keep the new default 15.
update company_settings
   set sift_percent = round(sift_per_10 * 10, 2)
 where demo_seeded = true
   and sift_per_10 is not null
   and sift_per_10 > 0;

alter table auto_sift_events
  alter column dust_bags type numeric(18,3) using dust_bags::numeric(18,3);
alter table auto_sift_events
  add column if not exists dust_kg numeric(18,3) not null default 0;
alter table auto_sift_events
  add column if not exists good_bags numeric(18,3) not null default 0;
alter table auto_sift_events
  add column if not exists yard_kg numeric(18,3) not null default 0;
alter table auto_sift_events
  add column if not exists good_kg numeric(18,3) not null default 0;

alter table sales_transactions
  add column if not exists yard_bags numeric(18,3);

alter table export_shipments
  add column if not exists voided_at timestamptz;

create table if not exists export_container_files (
  id serial primary key,
  shipment_id integer not null references export_shipments(id) on delete cascade,
  file_type text not null check (file_type in (
    'CommercialInvoice', 'PackingList', 'ShippingRequest', 'BillOfLading', 'Other'
  )),
  original_name text not null,
  stored_name text not null,
  mime text not null,
  size_bytes integer not null check (size_bytes > 0),
  uploaded_at timestamptz not null default now(),
  uploaded_by text not null
);

create index if not exists export_container_files_ship_idx
  on export_container_files (shipment_id, uploaded_at desc);
