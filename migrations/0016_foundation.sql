-- Foundation for the full ERP: a wider chart of accounts, one reporting class per
-- account, and a cost center on every account and (optionally) every journal line.
--
-- The ledger is the COMPANY book: stock is held at what it actually cost. The
-- Factory-to-Trading market price never enters it, so company profit cannot be
-- inflated by bags that were handed over but not sold.

alter table accounts add column if not exists name_ar text not null default '';
alter table accounts add column if not exists report_class text not null default 'balance';
alter table accounts add column if not exists cost_center text not null default 'None';

-- Overrides the account's own center on one line. Null means "use the account's".
alter table journal_lines add column if not exists cost_center text;
alter table journal_lines drop constraint if exists journal_lines_center_chk;
alter table journal_lines add constraint journal_lines_center_chk
  check (cost_center is null or cost_center in ('Factory', 'Trading', 'Admin'));

-- Dropped first so this file can run again after an interrupted update.
alter table accounts drop constraint if exists accounts_class_chk;
alter table accounts drop constraint if exists accounts_center_chk;

insert into accounts (code, name, kind) values
  ('1120', 'BankSecond', 'asset'),
  ('1130', 'ShopCash', 'asset'),
  ('1210', 'ExportRebatesReceivable', 'asset'),
  ('1410', 'PackingMaterials', 'asset'),
  ('1500', 'FixedAssets', 'asset'),
  ('1590', 'AccumulatedDepreciation', 'asset'),
  ('2300', 'IncomeTaxPayable', 'liability'),
  ('3000', 'OwnerCapital', 'equity'),
  ('3100', 'OwnerDrawings', 'equity'),
  ('4150', 'WoodQuantityVariance', 'cogs'),
  ('4160', 'FactoryOverheadVariance', 'expense'),
  ('4200', 'FxRealised', 'income'),
  ('4210', 'FxUnrealised', 'income'),
  ('4300', 'ExportRebates', 'income'),
  ('5400', 'BankFees', 'expense'),
  ('5500', 'DepreciationFactory', 'expense'),
  ('5510', 'DepreciationTrading', 'expense'),
  ('5600', 'AdminExpenses', 'expense'),
  ('5610', 'ManagerSalaries', 'expense'),
  ('5900', 'IncomeTax', 'expense')
on conflict (code) do nothing;

update accounts a set report_class = v.cls, cost_center = v.center, name_ar = v.ar
from (values
  ('1100', 'balance',    'None',    'الخزنة'),
  ('1110', 'balance',    'None',    'البنك'),
  ('1120', 'balance',    'None',    'البنك الثاني'),
  ('1130', 'balance',    'None',    'خزنة المحل'),
  ('1200', 'balance',    'None',    'العملاء'),
  ('1210', 'balance',    'None',    'رد أعباء مستحق'),
  ('1300', 'balance',    'None',    'مخزون الخشب'),
  ('1350', 'balance',    'None',    'إنتاج تحت التشغيل'),
  ('1400', 'balance',    'None',    'مخزون الفحم'),
  ('1410', 'balance',    'None',    'مواد التعبئة'),
  ('1500', 'balance',    'None',    'الأصول الثابتة'),
  ('1590', 'balance',    'None',    'مجمع الإهلاك'),
  ('2100', 'balance',    'None',    'الموردون'),
  ('2200', 'balance',    'None',    'أجور مستحقة'),
  ('2300', 'balance',    'None',    'ضريبة دخل مستحقة'),
  ('3000', 'balance',    'None',    'رأس المال'),
  ('3100', 'balance',    'None',    'مسحوبات المالك'),
  ('3900', 'balance',    'None',    'أرصدة افتتاحية'),
  ('4000', 'revenue',    'Trading', 'المبيعات'),
  ('4100', 'cogs',       'Trading', 'تكلفة المبيعات'),
  ('4150', 'correction', 'Factory', 'فرق كمية الخشب'),
  ('4160', 'expense',    'Factory', 'فرق تحميل مصاريف المصنع'),
  ('4200', 'revenue',    'Trading', 'فرق عملة محقق'),
  ('4210', 'separate',   'Trading', 'فرق عملة غير محقق'),
  ('4300', 'separate',   'Trading', 'رد الأعباء التصديرية'),
  ('5100', 'expense',    'Factory', 'أجور الفترة'),
  ('5200', 'expense',    'Factory', 'مصاريف المصنع'),
  ('5300', 'expense',    'Trading', 'الشحن والتصدير'),
  ('5400', 'expense',    'Admin',   'مصاريف بنكية'),
  ('5500', 'expense',    'Factory', 'إهلاك المصنع'),
  ('5510', 'expense',    'Trading', 'إهلاك التجارة'),
  ('5600', 'expense',    'Admin',   'مصاريف إدارية'),
  ('5610', 'expense',    'Admin',   'مرتبات المديرين'),
  ('5900', 'income_tax', 'Admin',   'ضريبة الدخل')
) as v(code, cls, center, ar)
where a.code = v.code;

-- revenue     sales and realised exchange differences
-- cogs        cost of the charcoal that was sold
-- expense     costs charged to the month (never put into stock)
-- correction  differences that belong to earlier months, such as settled wood piles
-- separate    uncollected rebates and paper exchange differences
alter table accounts add constraint accounts_class_chk check (
  report_class in ('balance', 'revenue', 'cogs', 'expense', 'correction', 'separate', 'income_tax')
  and (kind in ('asset', 'liability', 'equity')) = (report_class = 'balance')
);
alter table accounts add constraint accounts_center_chk check (
  cost_center in ('None', 'Factory', 'Trading', 'Admin')
  and (report_class = 'balance') = (cost_center = 'None')
);

-- Office costs belong to Admin, not to the factory. Past journals keep their account.
update expense_categories set account_code = '5600' where code = 'Admin' and account_code = '5200';
insert into expense_categories (code, name_en, name_ar, account_code) values
  ('BankFees', 'Bank fees', 'مصاريف بنكية', '5400'),
  ('ManagerSalary', 'Manager salaries', 'مرتبات المديرين', '5610'),
  ('Electricity', 'Electricity', 'كهرباء', '5200'),
  ('Phones', 'Phones', 'تليفونات', '5600')
on conflict (code) do nothing;
