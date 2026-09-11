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
- Container file attachments live under `Data/container-files/{id}/` and are **not** inside the JSON backup.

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
| **Admin** | Everything: View B net, cost/bag, COGS, reopen, openings, users, settings, unship, delete shipped, Zero all books | — |
| **Accountant** | Cash, invoices, revenue, wood, bags, labor pay, expenses, treasury, reports, export, bag catalog, sale payments, Dust selling price | Net profit, COGS, FIFO cost, cost/bag, yield, export margin |
| **Site supervisor** | Chamber start/finish counts, labor marks, bag **counts**, Dust **counts**, export pack counts | Money, pay methods, vault, catalog edit, home dashboard (lands on Chambers) |

Mobile tabs: Admin Home / Chambers / Sales; Accountant Sales / Treasury / Woods; Supervisor Chambers / Labor / Charcoal bags. **More** holds the rest.

The last Admin cannot be demoted.

---

## What you can do

| Area | What it covers |
|---|---|
| **Home** | Left-aligned company name + slogan, vault / wood / bags / month revenue, cash View A, inventory-adjusted View B, grouped chart |
| **Chambers** | Line 1 / Line 2 board, same paper. Title **Chamber n** full and centered. Start / Open under the name |
| **Labor** | Excel-like month sheet (Egypt weekend Fri+Sat), Today pin, add workers, pay wages |
| **Woods** | Species hub, deliveries, supplier **payable**, create wood types |
| **Charcoal bags** | Woods-style stock cards, bag catalog, buy bags. Dust is a cut of bags leaving the yard |
| **Dust** | Child of Charcoal bags. On-hand **kg first**, bag count second, selling price, dust sales only. Selling dust does not make more dust |
| **Sales** | Type bags taken from the yard. Invoice quantity = good bags after dust %. Installments, Unpaid/Partial/Paid, print (never “Revenue”) |
| **Customers** | Search, type + phone, click for movements |
| **Export** | Container document: pack (good kg), costs, files, ship, invoice, remaining. Admin unship / delete. New customer on the form |
| **Expenses** | Period factory costs (credit requires a supplier) |
| **Treasury** | Vault and bank, opening book for the selected wallet, date range |
| **Reports** | Month + year picker, CSV (not Excel), print layout |
| **Staff** | Login users, display name, add user, roles |
| **Settings** | Company, **Dust percent of bags**, backup / restore, **Zero all books** (Admin) |

There is **no Ledgers screen**. Posted journals still exist in the database and in backup.

---

## Units

- Type and store weights in **kilograms only**.
- Display: **1 000 kg or more** → tons (max 2 d.p.); **under 1 000 kg** → kg (max 1 d.p.); trim zeros.
- Internally, wood journals still post in **tons (4 d.p.)**. `1 t = 1 000 kg`.
- Yard bags may be **fractional (3 d.p.)**. kg on hand = bags × bag weight.

Money on screen is grouped: `54,750.00 EGP`. Posting still uses ungrouped cents.

---

## Catalogs

Default wood / charcoal grades: Casuarina, Lemon, Mango, Guava (EN+AR), plus **Fines** / ناعم (`fines`). Do not reuse Export for sifted dust.

Bag types: name (≥ 2 letters), weight (≥ 1 kg), optional selling price (`—` until set). Admins and accountants add/edit types. Cost/bag under 10 EGP shows an Admin warning.

Dust lots keep the **source bag weight** (not a forced 10 kg SKU). Selling price is set on the **Dust** page.

---

## Chambers

Eight kilns on two lines (**Line 1 / Line 2**), same paper. Status on the board: **Available | Running | Maintenance** (Loading / In progress / Cooling / Unloading map to Running).

1. **Start** — wood type and kilograms consumed.
2. **Expenses while running** — Admin/Accountant only (cash, bank, or credit with a supplier).
3. **Finish** — bags out, bag type, charcoal grade, date. No selling price. Confirm before post.

Yield is computed internally and auto-accepted on finish. Supervisor does not see cost or yield.

**Bag cost**

`cost_per_bag = (FIFO wood + this batch’s expenses) / bags_out`, 6 decimal places. The charcoal lot is posted at wood + expenses. FIFO sales round bags × cost_per_bag; the last consumed line takes the remainder piastres.

---

## Sales and installments

Type **bags taken from the yard**. Invoice quantity is the **good** bags after dust percent. Amount paid is the sum of `sale_payments`. Remaining = total − paid.

- First invoice may take cash on the document (Mixed / CashVault / Bank). That cash is one journal and one `sale_payments` row — **not** a second cash post.
- Click a sale row to open its sheet. Add later payments: date, amount, Vault or Bank, memo. Each later save is Dr wallet, Cr AR. Overpay is rejected.
- Status: **Unpaid** (paid 0) / **Partial** / **Paid** (remaining 0).
- Print: Item | Bag weight | Bags | Unit price | Line total, then **Total due / Amount paid / Balance due**. Never print “Revenue”. Weights print as `20 kg`, not `20.000`.

---

## Export containers

A container is a job, not a local sale clone. Pack lines are **good kilograms in the container**. Yard pull = good / (1 − dust %). 10 × 5 kg from 20 kg stock is legal (50 kg good; at 15% the yard gives more than 50 kg so dust can be cut).

1. Add a customer on the form if needed (any type). Confirm stays disabled until a real customer is selected.
2. Pack 3/5/10/20 kg (or custom). Live preview shows yard bags / kg and dust kg.
3. Post costs (Labor, THC, Permit letters, local truck, broker, Other). They sit in WIP until ship.
4. Attach files: commercial invoice, packing list, shipping request, bill of lading, other. PDF / JPG / PNG / WebP, max 15 MB, no `.exe`.
5. **Ship** consumes yard bags FIFO (by kilograms, fractional bags allowed) and posts product + logistics in the ship month. Inventory is untouched until ship.
6. Issue the invoice (pack prices or price per ton). Payments work like local sales remaining.
7. Print packing list and commercial invoice (Total / Paid / Balance). Never “Revenue” or “Margin” on the PDF.

**After ship**

- Admin may edit header (container no, booking, ports, BL, customer, notes). Pack lines stay frozen.
- **Unship** (Admin, no payments): reverse FIFO + unused dust + product journals, back to Preparing. Port costs stay unless also reversed.
- **Delete**: Preparing hard-deletes. Shipped → Void. Packed charcoal returns. Dust from that ship is removed if unused. Blocked if the invoice has payments unless Admin confirms write-off.

Cannot ship if yard kg is short. Cannot ship twice.

Supervisor enters pack counts and labor notes. Money (THC, broker, invoice, payments) is Accountant/Admin.

---

## Dust (cut of bags leaving the yard)

Dust is **not extra bags on top**. Mass is conserved: good kg + dust kg = yard kg.

Settings (Admin): **Dust percent of bags**, default **15**. `15` means 15%. Typical 0–20. Rate **0** books no dust.

- Sale: user types bags taken from the yard. Invoice quantity = good bags. 1000 × 10 kg at 15% → invoice 850, dust 1,500 kg, yard −10,000 kg.
- Export: pack lines are good kg. 4 × 5 kg from 20 kg source at 15% → yard **1.176 bags / 23.520 kg**, dust **3.520 kg**.
- FIFO consumes the yard bags. Sale / export COGS = cost of the **good** bags. Remainder on the dust lot. `goodCogs + dustValue = consumed`.
- Selling dust does **not** generate more dust.

There is **no manual Sift document**.

Live persist that already ran the old March demo migrates the old 1.80-per-10 rate to **18%**. Fresh books stay **15**.

---

## Zero all books

Settings → **Zero all books** (Admin). Deletes movements and on-hand. Keeps catalogs, staff, workers, suppliers, customers, company name. `demo_seeded` stays true so March numbers **do not** reload. Load-demo remains only when `PLANT_DEMO=1`.

---

## Demo pin (fresh books, March 2026)

Lemon 10 t × 2,000, pay 8,000, fuel+covers 3,000, 150 × 20 kg, sale 100 yard bags × 250 at **15%** dust, paid 15,000 on 2026-03-10:

| Check | Amount |
|---|---|
| Vault after demo path | 104,000.00 |
| Invoice bags (good) | 85 |
| Invoice total 85 × 250 | 21,250.00 |
| Amount paid (one payment 2026-03-10) | 15,000.00 |
| Remaining | 6,250.00 |
| FIFO consumed (100 yard bags) | 15,333.33 |
| Sale COGS (good) | 13,033.33 |
| Dust 15 bags / 300 kg | 2,300.00 |
| Charcoal book (50 yard + 15 dust) | 9,966.67 |
| View B net | 8,216.67 |
| View A cash net | 4,000.00 |

Cash net is not accounting net. Keep that sentence on Home.

A second payment against that invoice is **not** part of the pin — tests use a fresh in-memory database. Do not treat extra rows on a live persist as the pin.

---

## Developer notes

- Preview / sandbox: `npm run dev` → `0.0.0.0:8080`.
- Tests: `npm test` (decimal + pack-math + T1–T17 + export containers + files). `npm run typecheck`.
- Schema: `migrations/0002`…`0010`. New SQL files need a process restart so the glob applies them.
- Pack math lives in `src/lib/plant/pack-math.ts`. Preview and post both call `planPack()`. Consume by kilograms; never `PACK_DIVIDE`.
- FIFO consumption and posting math are frozen except sale/export COGS, which peel dust cost out of the consumed yard value.

See [CHANGELOG.md](CHANGELOG.md) for v3–v10.
