-- Charcoal lot value in integer piastres. FIFO still reads cost_per_bag.
-- The rate on screen is derived from this value. The last open lot takes the
-- residue so bags on hand equal account 1400. consumed_value is the full
-- FIFO cents taken from the source lot (good COGS stays in cogs_amount).

alter table charcoal_lots
  add column if not exists value_piastres bigint not null default 0;

alter table shipment_load_consumed
  add column if not exists consumed_value numeric(18,2) not null default 0;

update charcoal_lots
   set value_piastres = round((bags_remaining * cost_per_bag) * 100)::bigint
 where bags_remaining <> 0;

with gl as (
  select coalesce(round(sum(debit - credit) * 100), 0)::bigint as cents
    from journal_lines
   where account_code = '1400'
),
held as (
  select coalesce(sum(value_piastres), 0)::bigint as cents
    from charcoal_lots
   where bags_remaining > 0
),
last_lot as (
  select id
    from charcoal_lots
   where bags_remaining > 0
   order by closed_doc_date desc, id desc
   limit 1
)
update charcoal_lots l
   set value_piastres = l.value_piastres
     + (select cents from gl)
     - (select cents from held)
 where l.id = (select id from last_lot)
   and (select cents from gl) <> (select cents from held);
