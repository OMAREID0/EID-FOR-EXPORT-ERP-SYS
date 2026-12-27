-- Day 6: the day page, closing a month, and backups in a second folder.

-- What the owner typed for one day, exactly as he typed it.
--   Draft    not in the books yet. One for each day at most.
--   Posted   its documents are in the books. More than one when something was added later.
--   NoWork   the owner says nothing happened on this day.
create table if not exists day_drafts (
  id serial primary key,
  doc_date date not null,
  status text not null default 'Draft' check (status in ('Draft', 'Posted', 'NoWork')),
  body jsonb not null default '{}'::jsonb,
  posted_at_utc timestamptz,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);
create unique index if not exists ux_day_drafts_open on day_drafts (doc_date) where status = 'Draft';
create unique index if not exists ux_day_drafts_no_work on day_drafts (doc_date) where status = 'NoWork';
create index if not exists day_drafts_date_idx on day_drafts (doc_date);

-- The figures of a closed month, as they were when it was closed. Never changed later.
create table if not exists month_snapshots (
  id serial primary key,
  period_id integer not null unique references fiscal_periods(id),
  body jsonb not null,
  app_version text not null default '',
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

-- The name for shop buyers nobody writes down.
alter table customers add column if not exists walk_in boolean not null default false;

-- The percent a sale of raw charcoal lost as dust. Its bags alone do not tell it: one bag of
-- four is 15% rounded, not 25%. Empty for sorted charcoal.
alter table sales_transactions add column if not exists dust_percent numeric(6,3);

-- The first day of the real books. Everything before it is opening balance.
alter table company_settings add column if not exists go_live_date date;
-- A second folder for backups: one that a cloud program copies, or a USB disk.
alter table company_settings add column if not exists backup_folder_2 text not null default '';

-- The notebook and page of the lines that are being posted. Every document takes them by itself.
do $$
declare
  t text;
begin
  foreach t in array array['sale_costs', 'purchase_costs', 'export_invoices', 'opening_balances', 'batch_direct_costs'] loop
    execute format('alter table %I add column if not exists source_note text not null default ''''', t);
  end loop;
  for t in
    select table_name from information_schema.columns
     where table_schema = current_schema() and column_name = 'source_note'
  loop
    execute format(
      'alter table %I alter column source_note set default coalesce(current_setting(''app.source_note'', true), '''')', t);
  end loop;
end;
$$;

-- Most reports read the lines of one month, or of one document.
create index if not exists journal_lines_entry_idx on journal_lines (entry_id);
create index if not exists journal_entries_date_idx on journal_entries (doc_date);

-- The day a document is about. One that puts a closed month right sits on the first open day, and
-- its entry keeps the day it corrects.
create or replace function plant_day_of(kind text, document integer, posted date) returns date
language sql stable
as $$
  select coalesce((select e.corrects_on from journal_entries e
                    where e.source_type = kind and e.source_id = document and e.reversal_of_id is null
                    order by e.id desc limit 1), posted)
$$;

-- The number on the paper the customer holds: the one of the first invoice, however often it was
-- corrected since.
create or replace function plant_paper_number(kind text, document integer) returns integer
language plpgsql stable
as $$
declare
  number integer := document;
  before integer;
begin
  loop
    if kind = 'Sale' then
      select replaces_id into before from sales_transactions where id = number;
    else
      select replaces_id into before from export_invoices where id = number;
    end if;
    exit when before is null;
    number := before;
  end loop;
  return number;
end;
$$;

-- "25.000 kg" is a bag of 25 kg.
update bag_types
   set name_en = regexp_replace(regexp_replace(name_en, '^(\d+)\.0+ kg$', '\1 kg'), '^(\d+\.\d*[1-9])0+ kg$', '\1 kg'),
       name_ar = regexp_replace(regexp_replace(name_ar, '^(\d+)\.0+ كجم$', '\1 كجم'), '^(\d+\.\d*[1-9])0+ كجم$', '\1 كجم');

-- The owner's income tax payment sits with his other money moves.
alter table owner_moves drop constraint if exists owner_moves_direction_check;
alter table owner_moves add constraint owner_moves_direction_check check (direction in ('Took', 'PutIn', 'Tax'));

-- Runs here, and again after an older backup is restored. A month closes in one way now, so a
-- month that was closed "for the time being" is open until he closes it for good.
create or replace function plant_backfill_0022() returns void
language plpgsql
as $$
begin
  update fiscal_periods set status = 'Open', closed_at_utc = null, closed_by = null where status = 'SoftClosed';
  -- The usual percent when it gives the dust that was cut, or else the part that was cut.
  update sales_transactions s
     set dust_percent = case
           when round(x.yard * x.usual / 100) = x.dust then x.usual
           when round(x.yard * 0.15) = x.dust then 15
           else round(100 * x.dust / x.yard, 3) end
    from (select t.id, coalesce(t.yard_bags, t.quantity_bags)::numeric as yard, coalesce(e.dust_bags, 0)::numeric as dust,
                 coalesce((select sift_percent from company_settings where id = 1), 15)::numeric as usual
            from sales_transactions t
            join charcoal_grades g on g.id = t.grade_id
            left join auto_sift_events e on e.source_type = 'Sale' and e.source_id = t.id
           where g.code not in ('natural', 'dars', 'sinn', 'turaab', 'fines') and coalesce(t.yard_bags, t.quantity_bags) > 0) x
   where x.id = s.id and s.dust_percent is null;
end;
$$;
select plant_backfill_0022();
