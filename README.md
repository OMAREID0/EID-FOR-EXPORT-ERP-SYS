# Plant Ledger — دفتر المصنع

Single-site charcoal plant books: wood in, kilns, bags out, labor, cash, customers, and export documents.

Base currency is **Egyptian pounds (EGP)**. The only costing method is **FIFO**. English and Arabic (RTL) are first-class.

The app is a browser ledger with the same posting rules as the plant. First boot on an **empty** company record loads a pinned **March 2026** demo so every total can be checked to the piastre. After that, books **persist** across restarts.

---

## Run on Windows (one plant PC)

No Grok login is required. Email and password only.

1. Install [Node.js 22](https://nodejs.org/) LTS.
2. Copy the app folder to the PC (for example `C:\PlantLedger`).
3. In that folder: `npm install` then `npm run build`.
4. Start bound to this machine only:

```
npm run start:plant
```

That serves `http://127.0.0.1:8080`. Do not expose it on the LAN.

**Where the database lives**

- Engine: embedded Postgres via **PGLite** (a directory, not a single `.db` file).
- Default path: `{AppDir}\Data\plant`  (next to `package.json`).
- Override: set `PLANT_DATA_DIR` to another folder.
- A restart **does not wipe** the books.

**Demo mode** (in-memory, reseeds every process start):

```
set PLANT_DEMO=1
npm run start:plant:dev
```

The demo login `admin@plant.local` is shown on the sign-in card **only** when `PLANT_DEMO=1`.

**Backup / restore**

- Settings → **Backup** downloads `plant-YYYYMMDD-HHMM.json` (all plant tables). Save a copy under `Documents\PlantBackups` if you want that folder on disk — the browser cannot write it for you.
- Settings → **Restore** (Admin) replaces live books after a confirm. This cannot be undone.

If `DATABASE_URL` is set (Neon / Vercel), that Postgres is used instead of the file store.

---

## Sign in

Email and password only. Google / X are not shown.

1. If the plant has **no users yet**, choose **Need the first admin account? Create it**. That first account is **Admin**.
2. After any user exists, public sign-up is closed (403). Create further logins on **Staff**.
3. Sign in with email and password.

Kiln **workers** (attendance / wages) are not login users. Create them on **Labor**.

---

## Roles

| Role | Sees and can do | Hidden |
|---|---|---|
| **Admin** | Everything: View B net, cost/bag, COGS, reopen, openings, users, settings | — |
| **Accountant** | Cash, invoices, revenue, wood, bags, labor pay, expenses, treasury, reports, export, bag catalog, sale payments, sift selling price | Net profit, COGS, FIFO cost, cost/bag, yield, export margin |
| **Site supervisor** | Chamber start/finish counts, labor marks, bag **counts**, sift **counts** | Money, pay methods, vault, catalog edit, home dashboard (lands on Chambers) |

Mobile tabs: Admin Home / Chambers / Sales; Accountant Sales / Treasury / Woods; Supervisor Chambers / Labor / Charcoal bags. **More** holds the rest.

The last Admin cannot be demoted.

---

## What you can do

| Area | What it covers |
|---|---|
| **Home** | Left-aligned company name + slogan, vault / wood / bags / month revenue, cash View A, inventory-adjusted View B, grouped chart |
| **Chambers** | Line 1 / Line 2 board. Start a kiln, add running expenses (money roles), finish with bags / bag type / **grade** |
| **Labor** | Excel-like month sheet (Egypt weekend Fri+Sat), Today pin, add workers, pay wages |
| **Woods** | Species hub, deliveries, supplier **payable**, create wood types |
| **Charcoal bags** | Woods-style stock cards, bag catalog, buy bags, **sift** standard bags into good + fines |
| **Sales** | Local invoices, installment payments, Unpaid/Partial/Paid, print invoice (never “Revenue”) |
| **Customers** | Search, type + phone, click for movements |
| **Export** | Shipments, printable packing set (gross = net + tare × bags) |
| **Expenses** | Period factory costs (credit requires a supplier) |
| **Treasury** | Vault and bank, opening book for the selected wallet, date range |
| **Reports** | Month + year picker, CSV (not Excel), print layout |
| **Staff** | Login users, display name, add user, roles |
| **Settings** | Company form (save in the header), backup / restore, T1–T17 |

There is **no Ledgers screen**. Posted journals still exist in the database and in backup.

---

## Units

- Type and store weights in **kilograms only**.
- Display: **1 000 kg or more** → tons (max 2 d.p.); **under 1 000 kg** → kg (max 1 d.p.); trim zeros.
- Internally, wood journals still post in **tons (4 d.p.)**. `1 t = 1 000 kg`.

Money on screen is grouped: `54,750.00 EGP`. Posting still uses ungrouped cents.

---

## Catalogs

Default wood / charcoal grades: Casuarina, Lemon, Mango, Guava (EN+AR), plus **Fines** / ناعم (`fines`). Do not reuse Export for sifted dust.

Bag types: name (≥ 2 letters), weight (≥ 1 kg), optional selling price (`—` until set). Admins and accountants add/edit types. Cost/bag under 10 EGP shows an Admin warning.

Built-in **Small / dust** / ناعم / تراب is 10 kg, code `small_dust`, selling price empty until the accountant sets it. The Small/dust card shows **fines-grade** lots only. A separate 10 kg type (if any) is non-fines.

---

## Chambers

Eight kilns on two lines (**Line 1 / Line 2**). Status on the board: **Available | Running | Maintenance** (Loading / In progress / Cooling / Unloading map to Running).

1. **Start** — wood type and kilograms consumed.
2. **Expenses while running** — Admin/Accountant only (cash, bank, or credit with a supplier).
3. **Finish** — bags out, bag type, charcoal grade, date. No selling price. Confirm before post.

Yield is computed internally and auto-accepted on finish. Supervisor does not see cost or yield.

**Bag cost**

`cost_per_bag = (FIFO wood + this batch’s expenses) / bags_out`, 6 decimal places. The charcoal lot is posted at wood + expenses. FIFO sales round bags × cost_per_bag; the last consumed line takes the remainder piastres.

---

## Sales and installments

Invoice total = bags × unit price. Amount paid is the sum of `sale_payments`. Remaining = total − paid.

- First invoice may take cash on the document (Mixed / CashVault / Bank). That cash is one journal (Dr wallet + Dr AR + Cr Revenue + Dr COGS + Cr Inventory) and one `sale_payments` row — **not** a second cash post.
- Click a sale row to open its sheet. Add later payments: date, amount, Vault or Bank, memo. Each later save is Dr wallet, Cr AR. Overpay is rejected.
- Status: **Unpaid** (paid 0) / **Partial** / **Paid** (remaining 0).
- Print: Item | Bag weight | Bags | Unit price | Line total, then **Total due / Amount paid / Balance due**. Never print “Revenue”. Weights print as `20 kg`, not `20.000`.

---

## Sifting

Sifting is an **inventory conversion**, not an expense and not a sale.

- Constraint: good bags + fines bags = bags in.
- FIFO consumes the input charcoal. Cost per out bag = consumed value / bags in. Remainder piastres land on the fines lot.
- Good lot keeps the source grade and bag weight. Fines lot is grade `fines` and bag type Small/dust (10 kg).
- Journal is a 1400 / 1400 wash for the same amount. Inventory **value** does not change. No COGS until those bags are sold.
- Typical fines preview is `round(bags_in × 0.18)` (about 1.5–2 per 10).
- Supervisor records counts only. Accountant sets the Small/dust selling price. Selling fines uses lot cost as COGS, not the selling price.

Example: sift 10 × 20 kg → 8 good + 2 fines. Standard on-hand −2, Small/dust +2, 1400 unchanged.

---

## Demo pin (fresh books, March 2026)

Lemon 10 t × 2,000, pay 8,000, fuel+covers 3,000, 150 × 20 kg, sale 100 × 250 paid 15,000 on 2026-03-10:

| Check | Amount |
|---|---|
| Vault after demo path | 104,000.00 |
| Invoice total | 25,000.00 |
| Amount paid (one payment 2026-03-10) | 15,000.00 |
| Remaining | 10,000.00 |
| COGS | 15,333.33 |
| 50 bags left | 7,666.67 |
| View B net | 9,666.67 |
| View A cash net | 4,000.00 |

Cash net is not accounting net. Keep that sentence on Home.

A second payment of 4,000.00 against that invoice moves remaining to 6,000.00, vault +4,000.00, AR −4,000.00. That extra payment is **not** part of the pin — tests use a fresh in-memory database.

---

## Developer notes

- Preview / sandbox: `npm run dev` → `0.0.0.0:8080`.
- Tests: `npm test` (decimal + T1–T17 + sale payments + sift). `npm run typecheck`.
- Schema: `migrations/0002`…`0007`. Do not treat live extra rows as the pin — tests use a fresh in-memory database.
- FIFO consumption and posting math are frozen. Sales posting itself is already correct; later installments only Dr wallet / Cr AR.

See [CHANGELOG.md](CHANGELOG.md) for v3–v6.
