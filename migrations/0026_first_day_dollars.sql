-- What the bank paid for dollars that a customer owed on the first day, above the EGP typed then.
alter table customer_payments add column if not exists exchange numeric(18,2) not null default 0 check (exchange >= 0);

-- In 0025 already, but not in its first builds.
alter table owner_moves add column if not exists last_of_year boolean not null default false;

-- A cancelled container takes no more costs, and the kinds of its costs are not among the expenses any more.
insert into expense_categories (code, name_en, name_ar, account_code) values
  ('CancelledContainer', 'Late bill of a cancelled container', 'فاتورة متأخرة لحاوية ملغاة', '5300')
on conflict (code) do nothing;
