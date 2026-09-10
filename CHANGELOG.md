# Changelog

## 2026-09-11 — v6 sale installments and charcoal sifting

### Sale payments
- Click a sale to open its ledger. `invoice_total = bags × unit_price`. `paid_to_date = SUM(sale_payments.amount)`. Remaining = total − paid.
- Zero or more later payments: date, amount, wallet (Vault | Bank), memo. Each later save: Dr Vault/Bank, Cr AR. Amount above remaining is rejected (`OVERPAY`).
- Status pills: Unpaid / Partial / Paid. Sales list keeps Document date | Customer | Category | Bags | Amount paid, plus Remaining and the pill.
- Print still shows Total due / Amount paid / Balance due. Never “Revenue” on the receipt.
- Seed sale 100 × 250 = 25,000.00, paid 15,000.00 on 2026-03-10, remaining 10,000.00. Initial Mixed cash is one journal plus a `sale_payments` row — no second cash post. Later installments only move AR into the wallet.
- `amount_paid` is denormalized from the payment sum so T7 / T17 / customer balance stay pinned.

### Sifting
- Inventory conversion, not an expense and not a sale. Constraint: `bags_good + bags_fines = bags_in`.
- FIFO consumes the input bags. Cost per out bag = consumed value / bags in (6 d.p.). Remainder piastres land on the fines lot. No COGS on sift. Wash journal Dr/Cr 1400 same amount.
- Catalog: bag type **Small / dust** / ناعم / تراب (10 kg, selling price empty, code `small_dust`); grade **Fines** / ناعم (code `fines` — not Export).
- Typical fines preview `round(bags_in × 0.18)`. Supervisor may record counts, not cost/price. Accountant sets the Small/dust selling price.
- Selling fines: COGS = lot cost, not selling price. Selling 2 fines at 80.00 → revenue 160.00, COGS = 2 × cost_per_bag (not 160).
- Sift 10 × 20 kg → 8 good + 2 fines: inventory **value** unchanged (1400 wash). Standard bag count −2, Small/dust +2.

### Migration
- `0007_sale_payments_sift.sql` — `sale_payments`, `sift_documents`, `sift_lines_consumed`; bag type `code`; Fines grade; Small/dust 10 kg. Backfills `sale_payments` from existing `amount_paid > 0`.

---

## 2026-09-10 — v5 charcoal cards, labor clip, invoice columns

- Charcoal bags use Woods-style stock cards. Small/dust lots match grade `fines`; other types match weight and are not fines.
- Labor grid clips and scrolls; **Today** pin. RTL padding uses logical `padding-inline`.
- Sales list and invoice print: Document date | Customer | Category | Bags | Amount paid. Print sheet Item | Bag weight | Bags | Unit price | Line total. Total due / Amount paid / Balance due. Weights print as `20 kg` not `20.000`. Line 100 × 250 = 25,000.00. Never “Revenue”.
- Home chart fills: Revenue `#3f4f3a`, Period costs `#8a6a3a`, Net `#2f3c2c` / `#9a4a2c`.

---

## 2026-09-10 — v4 chambers board and bag cost

- Chambers board split **Line 1 / Line 2**.
- `cost_per_bag = (FIFO wood + this batch’s expenses) / bags_out`, 6 decimal places. Lot inventory is posted at wood + expenses. FIFO sales round bags × cost_per_bag; last line takes the remainder.
- March 2026 seed still pins View B COGS **15,333.33**.
- Home professional pass (company + slogan, vault / wood / bags / month revenue).

---

## 2026-09-10 — v3 persist, RBAC, and plant-PC UI

### Persistence
- PGLite books now live in `{cwd}/Data/plant` (override with `PLANT_DATA_DIR`).
- `PLANT_DEMO=1` keeps the in-memory store and reseeds on empty books.
- Production default **persists**. Restart does not wipe the ledger.
- Settings → Backup downloads `plant-YYYYMMDD-HHMM.json`. Restore (Admin) replaces live books after confirm.
- Demo reset is available only when `PLANT_DEMO=1`.

### Sign-up lock
- First registered user is Admin.
- After any user exists, public sign-up is 403 and the create-admin link is hidden.
- Further logins are created on **Staff** (email, temp password, display name, role).
- The last Admin cannot be demoted.

### Bind
- Sandbox / `npm run dev` still listens on `0.0.0.0:8080` for the live preview.
- Windows plant PC: `npm run start:plant` (or `start:plant:dev`) binds **127.0.0.1**.

### Accounting
- `finishBatch` no longer takes or writes a bag selling price. Grade is required and user-picked.
- Site supervisor cannot post cash/bank batch costs (`saveDirectCost` is expenses permission).
- Credit on account requires a supplier on expenses and batch direct costs.
- Client nonce is unique on sale, receipt, expense, delivery, payout, charcoal purchase. Replay returns the original id.
- Money on screen is grouped (`54,750.00 EGP`). `formatCents` is unchanged for posting/T17.
- Bag catalog: name ≥ 2 letters, weight ≥ 1 kg, unset price shows "—". Cost/bag under 10 EGP warns Admin.

### UI
- Home: left-aligned company name, vault / wood / bags / month revenue, month names, grouped chart (Revenue | Period costs | Net).
- Chambers: Start/Open buttons, Running status, start date + days, no fake progress bar, finish = bags + type + grade.
- Labor: Egypt weekend Fri+Sat, sticky worker column, pay default = payable, add worker Admin/Accountant only.
- Sales: stock check, CashVault/Credit default (never Mixed), unpaid filter, print invoice.
- Treasury opening book uses the selected wallet and date.
- Reports month+year picker; CSV is named CSV.

### Migration
- `0006_v3_persist_rbac.sql` — `supplier_id` on `batch_direct_costs` and `expenses_ledger`; payroll nonce + unique indexes.
