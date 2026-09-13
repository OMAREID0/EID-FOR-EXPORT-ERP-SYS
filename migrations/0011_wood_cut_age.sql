-- Wood patch cut age. FIFO issue uses cut_date, then receipt, then lot id.
-- Existing lots: assumed NOW (cut_date = receipt doc_date). Do not invent months of age.

alter table wood_types
  add column if not exists requires_cut_age boolean not null default true;

alter table wood_lots
  add column if not exists age_input_unit text not null default 'NOW';
alter table wood_lots
  add column if not exists age_input_value integer not null default 0;
alter table wood_lots
  add column if not exists cut_date date;
alter table wood_lots
  add column if not exists age_days_at_receipt integer not null default 0;
alter table wood_lots
  add column if not exists age_assumed boolean not null default false;
alter table wood_lots
  add column if not exists received_at timestamptz not null default now();
alter table wood_lots
  add column if not exists notes text not null default '';

update wood_lots
   set cut_date = doc_date,
       age_input_unit = 'NOW',
       age_input_value = 0,
       age_days_at_receipt = 0,
       age_assumed = true,
       received_at = coalesce(received_at, doc_date::timestamptz)
 where cut_date is null;

alter table wood_lots
  alter column cut_date set not null;

create index if not exists wood_lots_age_fifo_idx
  on wood_lots (wood_type_id, cut_date, received_at, id);
