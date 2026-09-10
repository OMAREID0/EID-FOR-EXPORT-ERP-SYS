-- Sale installments + charcoal sifting (fines / dust).
-- amount_paid on sales_transactions stays the denormalized SUM(sale_payments).

create table if not exists sale_payments (
  id serial primary key,
  sale_id integer not null references sales_transactions(id),
  doc_date date not null,
  amount numeric(18,2) not null check (amount > 0),
  wallet text not null check (wallet in ('Vault', 'Bank')),
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

create index if not exists sale_payments_sale_idx on sale_payments (sale_id, doc_date, id);

insert into sale_payments (sale_id, doc_date, amount, wallet, notes, created_by)
select st.id, st.doc_date, st.amount_paid,
       case when st.payment_method = 'Bank' then 'Bank' else 'Vault' end,
       'Invoice payment',
       st.created_by
from sales_transactions st
where st.amount_paid > 0
  and not exists (select 1 from sale_payments p where p.sale_id = st.id);

create table if not exists sift_documents (
  id serial primary key,
  doc_date date not null,
  source_grade_id integer not null references charcoal_grades(id),
  source_bag_weight_kg numeric(18,3) not null,
  bags_in integer not null check (bags_in > 0),
  bags_good integer not null check (bags_good >= 0),
  bags_fines integer not null check (bags_fines >= 0),
  fines_grade_id integer not null references charcoal_grades(id),
  fines_bag_weight_kg numeric(18,3) not null,
  consumed_value numeric(18,2) not null,
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now(),
  check (bags_good + bags_fines = bags_in)
);

create table if not exists sift_lines_consumed (
  id serial primary key,
  sift_id integer not null references sift_documents(id),
  charcoal_lot_id integer not null references charcoal_lots(id),
  bags integer not null,
  cost_amount numeric(18,2) not null
);

alter table bag_types add column if not exists code text;
create unique index if not exists bag_types_code_uidx on bag_types (code) where code is not null;

insert into charcoal_grades (code, name_en, name_ar)
values ('fines', 'Fines', 'ناعم')
on conflict (code) do update set name_en = excluded.name_en, name_ar = excluded.name_ar;

insert into bag_weights (kg) values (10.000) on conflict (kg) do nothing;

insert into bag_types (name_en, name_ar, weight_kg, unit_price, code)
select 'Small / dust', 'ناعم / تراب', 10.000, 0, 'small_dust'
where not exists (select 1 from bag_types where code = 'small_dust' or name_en = 'Small / dust');

update bag_types set code = 'small_dust'
where name_en = 'Small / dust' and code is null;
