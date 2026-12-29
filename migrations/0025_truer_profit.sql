-- Things that hid a loss.

-- Money that the last count of a month missed or found. Closing the month puts it in the books.
insert into accounts (code, name, kind, report_class, cost_center, name_ar) values
  ('5720', 'CashCountDifference', 'expense', 'expense', 'Trading', 'فروق جرد النقدية')
on conflict (code) do nothing;

-- A rebate comes months after its container. It is profit when its money arrives, but outside the
-- percent of that month, or an old rebate makes a losing month look good.
update accounts set report_class = 'separate' where code = '4300';

-- A customer who will never pay: his money is typed as received, and the same sum as this expense.
insert into expense_categories (code, name_en, name_ar, account_code) values
  ('BadDebt', 'Debt that nobody will pay', 'ديون معدومة', '5600')
on conflict (code) do nothing;

-- With the last tax payment for a year, what its estimate was too high or too low is put right.
alter table owner_moves add column if not exists last_of_year boolean not null default false;

-- Eleven tons in a kiln give 90 to 130 bags of 16 to 19 kg: 13 to 22 in a hundred. The warning came
-- under 18, so nearly every good run had it.
alter table company_settings alter column yield_warn_min set default 12;
alter table company_settings alter column yield_warn_max set default 25;

-- Runs here, and again after an older backup is restored.
create or replace function plant_backfill_0025() returns void
language plpgsql
as $$
begin
  update company_settings set yield_warn_min = 12, yield_warn_max = 25 where yield_warn_min = 18 and yield_warn_max = 32;
  -- These are typed on the container. As an expense they never reached its profit.
  update expense_categories set is_system = true where code in ('ExportInland', 'ExportCustoms', 'ExportOcean', 'ExportCertificates');
end;
$$;
select plant_backfill_0025();
