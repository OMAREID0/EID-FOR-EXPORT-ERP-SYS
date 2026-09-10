-- v3: supplier on credit costs, payroll nonce, unique replay keys.

alter table batch_direct_costs
  add column if not exists supplier_id integer references suppliers(id);

alter table expenses_ledger
  add column if not exists supplier_id integer references suppliers(id);

alter table payroll_payouts
  add column if not exists client_nonce text;

create unique index if not exists payroll_payouts_nonce_uq
  on payroll_payouts (client_nonce) where client_nonce is not null;

create unique index if not exists expenses_ledger_nonce_uq
  on expenses_ledger (client_nonce) where client_nonce is not null;
