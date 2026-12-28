-- What the first day of the books needs besides 0023, and the names of the older program. Safe to run twice.

-- A line of the first day that was put right names the one in its place.
alter table opening_items add column if not exists replaces_id integer;
alter table opening_balances add column if not exists replaces_id integer;

-- Wood that a count found before the first truck costs like the piles of the first day, and follows them.
alter table wood_lots add column if not exists like_first_day boolean not null default false;

-- The start of the books closes the months before it. Only a month that he closed himself says that
-- these books are no test any more.
update fiscal_periods p set closed_by = 'first-day'
  from company_settings c
 where p.status = 'HardClosed' and p.end_date < date_trunc('month', c.go_live_date)
   and not exists (select 1 from month_snapshots s where s.period_id = p.id);

-- Runs here, and again after an older backup is restored.
create or replace function plant_backfill_0024() returns void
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
select plant_backfill_0024();
