insert into accounts (code, name, kind) values
  ('1100', 'CashVault', 'asset'),
  ('1110', 'Bank', 'asset'),
  ('1200', 'AR_Customers', 'asset'),
  ('1300', 'WoodInventory', 'asset'),
  ('1350', 'WorkInProcess_Batch', 'asset'),
  ('1400', 'CharcoalInventory', 'asset'),
  ('2100', 'AP_Suppliers', 'liability'),
  ('2200', 'WagesPayable', 'liability'),
  ('3900', 'OpeningBalancesEquity', 'equity'),
  ('4000', 'SalesRevenue', 'income'),
  ('4100', 'SalesCOGS', 'cogs'),
  ('5100', 'LaborPeriodCost', 'expense'),
  ('5200', 'FactoryExpenses', 'expense'),
  ('5300', 'ShippingExport', 'expense')
on conflict (code) do nothing;

insert into wood_types (code, name_en, name_ar) values
  ('citrus', 'Citrus', 'موالح'),
  ('olive', 'Olive', 'زيتون'),
  ('casuarina', 'Casuarina', 'كازوارينا'),
  ('mixed_hardwood', 'MixedHardwood', 'خشب صلب مخلوط')
on conflict (code) do nothing;

insert into charcoal_grades (code, name_en, name_ar) values
  ('grade_a', 'GradeA', 'درجة أ'),
  ('grade_b', 'GradeB', 'درجة ب'),
  ('fines', 'Fines/Dust', 'ناعم / تراب')
on conflict (code) do nothing;

insert into bag_weights (kg) values (5.000), (10.000), (20.000), (25.000)
on conflict (kg) do nothing;

insert into expense_categories (code, name_en, name_ar, account_code) values
  ('ChamberMaintenance', 'Chamber maintenance', 'صيانة الغرف', '5200'),
  ('Tools', 'Tools', 'عدد', '5200'),
  ('Fuel', 'Fuel', 'وقود', '5200'),
  ('Water', 'Water', 'مياه', '5200'),
  ('Covers', 'Covers', 'أغطية', '5200'),
  ('LogisticsLocal', 'Local logistics', 'نقل محلي', '5200'),
  ('Admin', 'Admin', 'إدارة', '5200'),
  ('ExportInland', 'Export inland', 'تصدير بري', '5300'),
  ('ExportCustoms', 'Export customs', 'جمارك تصدير', '5300'),
  ('ExportOcean', 'Export ocean', 'نولون بحري', '5300'),
  ('ExportCertificates', 'Export certificates', 'شهادات تصدير', '5300'),
  ('Other', 'Other', 'أخرى', '5200')
on conflict (code) do nothing;

insert into chambers (id, name_en, name_ar, status) values
  (1, 'Chamber 1', 'الغرفة 1', 'Available'),
  (2, 'Chamber 2', 'الغرفة 2', 'Available'),
  (3, 'Chamber 3', 'الغرفة 3', 'Available'),
  (4, 'Chamber 4', 'الغرفة 4', 'Available'),
  (5, 'Chamber 5', 'الغرفة 5', 'Available'),
  (6, 'Chamber 6', 'الغرفة 6', 'Available'),
  (7, 'Chamber 7', 'الغرفة 7', 'Available'),
  (8, 'Chamber 8', 'الغرفة 8', 'Available')
on conflict (id) do nothing;

insert into company_settings (
  id, legal_name, address, tax_id, phones, default_bag_tare_kg,
  backup_folder, yield_warn_min, yield_warn_max, localhost_port, demo_seeded
) values (
  1,
  'Nile Kiln Charcoal',
  'Industrial Zone, Giza, Egypt',
  '',
  '',
  0.300,
  'Documents/PlantBackups',
  18.0000,
  32.0000,
  8080,
  false
) on conflict (id) do nothing;
