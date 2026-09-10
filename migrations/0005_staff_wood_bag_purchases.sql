-- Staff default bonus; purchased charcoal lots (no production batch).

alter table workers
  add column if not exists default_bonus numeric(18,2) not null default 0;

create table if not exists charcoal_purchases (
  id serial primary key,
  doc_date date not null,
  supplier_id integer not null references suppliers(id),
  grade_id integer not null references charcoal_grades(id),
  bag_weight_kg numeric(18,3) not null,
  bags integer not null,
  price_per_bag numeric(18,2) not null,
  total_amount numeric(18,2) not null,
  payment_method text not null,
  notes text not null default '',
  client_nonce text unique,
  created_by text not null,
  created_at_utc timestamptz not null default now()
);

alter table charcoal_lots alter column batch_id drop not null;

alter table charcoal_lots
  add column if not exists purchase_id integer references charcoal_purchases(id);
