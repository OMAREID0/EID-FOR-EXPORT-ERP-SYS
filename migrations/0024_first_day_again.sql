-- What the first day of the books needs besides 0023, what was counted in the store, and the names of
-- the older program. Safe to run twice.

-- A line of the first day that was put right names the one in its place.
alter table opening_items add column if not exists replaces_id integer;
alter table opening_balances add column if not exists replaces_id integer;

-- So does a sorting order that was typed again.
alter table preparation_batches add column if not exists replaces_id integer;

-- Wood that a count found before the first truck costs like the piles of the first day, and follows them.
alter table wood_lots add column if not exists like_first_day boolean not null default false;

-- The start of the books closes the months before it. Only a month that he closed himself says that
-- these books are no test any more.
update fiscal_periods p set closed_by = 'first-day'
  from company_settings c
 where p.status = 'HardClosed' and p.end_date < date_trunc('month', c.go_live_date)
   and not exists (select 1 from month_snapshots s where s.period_id = p.id);

-- Wood that he was going to load on the day of a count, until its load is typed.
alter table wood_settlements add column if not exists tons_waiting numeric(18,4) not null default 0;

-- What was in the store on the evening it was counted, also when nothing was missing. Charcoal has a
-- grade and a size of bag, empty bags an item. Wood has its own counts, wood_settlements.
create table if not exists stock_counts (
  id serial primary key,
  doc_date date not null,
  grade_id integer references charcoal_grades(id),
  bag_weight_kg numeric(10,3),
  item_id integer references packing_items(id),
  counted numeric(18,3) not null check (counted >= 0),
  created_by text not null,
  created_at_utc timestamptz not null default now(),
  check ((item_id is null) = (grade_id is not null and bag_weight_kg is not null))
);
create index if not exists stock_counts_idx on stock_counts (grade_id, bag_weight_kg, item_id, doc_date);

-- The day of a closed month that a count or a move of empty bags stands for, as in the ledger.
alter table inventory_adjustments add column if not exists corrects_on date
  default nullif(current_setting('app.corrects_on', true), '')::date;
alter table packing_moves add column if not exists corrects_on date
  default nullif(current_setting('app.corrects_on', true), '')::date;

-- Runs here, and again after an older backup is restored.
create or replace function plant_backfill_0024() returns void
language plpgsql
as $$
begin
  -- This company was never his, and its name and address print on the export papers.
  update company_settings set legal_name = 'EID FOR EXPORT' where legal_name = 'Nile Kiln Charcoal';
  update company_settings set address = '' where address = 'Industrial Zone, Giza, Egypt';
  -- Wood that a count found before the first truck, at the price of the piles of the first day.
  update wood_lots l set like_first_day = true
    from (select w.wood_type_id, round(sum(w.unit_cost * w.tons_original) / sum(w.tons_original), 2) as price
            from wood_lots w join opening_items i on i.kind = 'Wood' and i.ref_id = w.id and i.reversed_on is null
           group by w.wood_type_id) p
   where l.origin = 'Count' and l.priced_from is null and p.wood_type_id = l.wood_type_id and p.price = l.unit_cost;
  update charcoal_grades set name_en = 'Coarse' where code = 'dars' and name_en = 'Dars';
  update charcoal_grades set name_en = 'Chips' where code = 'sinn' and name_en = 'Sinn';
  update charcoal_grades set name_en = 'Dust' where code = 'turaab' and name_en = 'Turaab';
  -- "25.000 kg" is a bag of 25 kg.
  update bag_types
     set name_en = regexp_replace(regexp_replace(name_en, '^(\d+)\.0+ kg$', '\1 kg'), '^(\d+\.\d*[1-9])0+ kg$', '\1 kg'),
         name_ar = regexp_replace(regexp_replace(name_ar, '^(\d+)\.0+ كجم$', '\1 كجم'), '^(\d+\.\d*[1-9])0+ كجم$', '\1 كجم');
end;
$$;
select plant_backfill_0024();
