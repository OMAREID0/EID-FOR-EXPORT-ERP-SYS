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
