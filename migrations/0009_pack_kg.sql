-- v9: export pack consumes by kilograms; charcoal bags may be fractional (3 d.p.).

alter table charcoal_lots
  alter column bags_original type numeric(18,3) using bags_original::numeric(18,3);
alter table charcoal_lots
  alter column bags_remaining type numeric(18,3) using bags_remaining::numeric(18,3);

alter table shipment_loads
  alter column bags type numeric(18,3) using bags::numeric(18,3);
alter table shipment_load_consumed
  alter column bags type numeric(18,3) using bags::numeric(18,3);

alter table auto_sift_events
  alter column yard_bags type numeric(18,3) using yard_bags::numeric(18,3);
