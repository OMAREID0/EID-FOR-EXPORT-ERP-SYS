-- ERP updates: kg/ton display, Casuarina/Lemon/Mango/Guava, bag types, slogan.

alter table company_settings add column if not exists slogan_en text not null default 'Kiln, wood, charcoal, cash';
alter table company_settings add column if not exists slogan_ar text not null default 'غرف تفحيم، خشب، فحم، نقدية';

-- Remap legacy wood codes in place so demo lot IDs stay valid.
update wood_types set code = 'lemon', name_en = 'Lemon', name_ar = 'ليمون' where code = 'citrus';
update wood_types set code = 'mango', name_en = 'Mango', name_ar = 'مانجو' where code = 'olive';
update wood_types set code = 'guava', name_en = 'Guava', name_ar = 'جوافة' where code = 'mixed_hardwood';
update wood_types set name_en = 'Casuarina', name_ar = 'كازوارينا' where code = 'casuarina';

insert into wood_types (code, name_en, name_ar) values
  ('casuarina', 'Casuarina', 'كازوارينا'),
  ('lemon', 'Lemon', 'ليمون'),
  ('mango', 'Mango', 'مانجو'),
  ('guava', 'Guava', 'جوافة')
on conflict (code) do update set name_en = excluded.name_en, name_ar = excluded.name_ar;

-- Remap legacy charcoal grades in place (demo Grade A lot → Casuarina).
update charcoal_grades set code = 'casuarina', name_en = 'Casuarina', name_ar = 'كازوارينا' where code = 'grade_a';
update charcoal_grades set code = 'lemon', name_en = 'Lemon', name_ar = 'ليمون' where code = 'grade_b';
update charcoal_grades set code = 'mango', name_en = 'Mango', name_ar = 'مانجو' where code = 'fines';

insert into charcoal_grades (code, name_en, name_ar) values
  ('casuarina', 'Casuarina', 'كازوارينا'),
  ('lemon', 'Lemon', 'ليمون'),
  ('mango', 'Mango', 'مانجو'),
  ('guava', 'Guava', 'جوافة')
on conflict (code) do update set name_en = excluded.name_en, name_ar = excluded.name_ar;

create table if not exists bag_types (
  id serial primary key,
  name_en text not null,
  name_ar text not null default '',
  weight_kg numeric(18,3) not null,
  unit_price numeric(18,2) not null default 0,
  is_active boolean not null default true
);

insert into bag_types (name_en, name_ar, weight_kg, unit_price)
select
  (bw.kg::text || ' kg'),
  (bw.kg::text || ' كجم'),
  bw.kg,
  0
from bag_weights bw
where not exists (select 1 from bag_types bt where bt.weight_kg = bw.kg);
