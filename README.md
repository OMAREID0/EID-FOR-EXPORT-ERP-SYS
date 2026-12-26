# eid erp — دفتر المصنع

**eid erp** is the private plant ledger for **EID FOR EXPORT**. The full description of the system is [DESCRIPTION.md](DESCRIPTION.md). Posting math is [DOCS.md](DOCS.md). Version history is [CHANGELOG.md](CHANGELOG.md).

| | |
|---|---|
| Currency | Egyptian pounds (EGP), integer piastres |
| Costing | **FIFO only** |
| Language on screen | English. The Arabic dictionary stays in the source and is not shown. |
| Users | One admin. Username and password. New accounts are closed. |
| Store | PGLite folder `{AppDir}\Data\plant` (not a single `.db` file) |
| Schema | `migrations/0002` … `0016` |

The app is a browser ledger with the same posting rules as the plant. First boot on an **empty** company record loads a pinned **March 2026** demo so every total can be checked to the piastre. After that, books **persist** across restarts.

---

## Run on Windows (one plant PC)

No Grok login is required.

1. Install [Node.js 22](https://nodejs.org/) LTS.
2. Copy this folder to the PC (for example `C:\PlantLedger`).
3. In that folder:

```
npm install
npm run build
npm run start:plant
```

That serves **http://127.0.0.1:8080**. Bind is this machine only. Do not expose it on the LAN.

### Where the books live

| Setting | Value |
|---|---|
| Engine | Embedded Postgres via **PGLite** (a directory) |
| Default path | `{AppDir}\Data\plant` next to `package.json` |
| Override | environment `PLANT_DATA_DIR` |
| Container files | `{AppDir}\Data\container-files\{shipmentId}\` |
| Restart | Does **not** wipe the books |

If `DATABASE_URL` is set (Neon / Vercel), that Postgres is used instead of the file store.

### Demo mode (in-memory, reseeds every process start)

```
set PLANT_DEMO=1
npm run start:plant:dev
```

When `PLANT_DEMO=1`, the sign-in card names the admin username. The password is not shown. That mode is an in-memory database, not the plant PC books.

### Backup / restore

- Settings → **Backup** downloads `plant-YYYYMMDD-HHMM.json` (plant tables). Save a copy under `Documents\PlantBackups` if you want that folder on disk — the browser cannot write it for you.
- Settings → **Restore** (Admin) replaces live books after a confirm. This cannot be undone.
- Container file attachments are **not** inside the JSON backup. Copy `Data\container-files` separately.

---

## Sign in

One admin. The form asks for a username and a password. Public sign-up, extra staff logins, and Google / X sign-in are closed. Staff does not create accounts.

Kiln **workers** (attendance / wages) are not login users. Create them on **Labor**.

The last Admin cannot be demoted. With one account, that rule is already satisfied. The username and the closed-account rules are described in [DESCRIPTION.md](DESCRIPTION.md). The password is not written there.

---

## Roles

The books still know three roles. Only the admin account can sign in, so Accountant and Site supervisor are not separate logins. The table is what each role would see if a session carried that role.

| Role | Sees and can do | Hidden |
|---|---|---|
| **Admin** | Everything: View B net, cost/bag, COGS, reopen, openings, users, settings, unship, delete shipped, Zero all books | — |
| **Accountant** | Cash, invoices, revenue, wood, bags, labor pay, expenses, treasury, reports, export, bag catalog, sale payments, Dust selling price | Net profit, COGS, FIFO cost, cost/bag, yield, export margin |
| **Site supervisor** | Chamber start/finish counts, labor marks, bag **counts**, Dust **counts**, export pack counts | Money, pay methods, vault, catalog edit, Home (lands on Chambers) |

Mobile tabs:

- Admin: Home / Chambers / Sales
- Accountant: Sales / Treasury / Woods
- Supervisor: Chambers / Labor / Charcoal bags

**More** holds the rest.

---

## Screens

| Area | What it covers |
|---|---|
| **Home** | Company name and slogan, year and month. Vault, wood on hand, bags on hand, kilns on the fire. Twelve month columns for the selected year beside Revenue, Spend, and Net. The months table is full width under that. See [DESCRIPTION.md](DESCRIPTION.md). |
| **Chambers** | Line 1 / Line 2, eight kilns, same paper. Title **Chamber n** full and centered. Start / Open under the name |
| **Labor** | Excel-like month sheet (Egypt weekend Fri+Sat), Today pin, add workers, pay wages |
| **Woods** | Species hub, deliveries, supplier **payable**, create wood types |
| **Charcoal bags** | Woods-style stock cards, bag catalog, buy empty bags. Dust is a cut of bags leaving the yard |
| **Dust** | Child of Charcoal bags. On-hand **kg first**, bag count second, selling price, dust sales only |
| **Sales** | Type bags taken from the yard. Invoice quantity = good bags after dust %. Installments. Print never says “Revenue” |
| **Customers** | Search, type + phone, click for movements. Types include Local and Export |
| **Export** | Container document: pack (good kg), costs, files, ship, invoice, remaining. Admin unship / delete. New customer on the form |
| **Expenses** | Period factory costs. Credit on account **requires** a supplier |
| **Treasury** | Vault and bank, opening book for the selected wallet, date range |
| **Reports** | Month + year picker, CSV (not Excel), print layout |
| **Staff** | The admin account, read-only. New accounts cannot be added. |
| **Settings** | Company, **Dust percent of bags**, backup / restore, **Zero all books** (Admin), T1–T17 |

There is **no Ledgers screen**. Posted journals still exist in the database and in backup.

---

## Units and money

- Type and store weights in **kilograms only**.
- Display: **1 000 kg or more** → tons (max 2 d.p.); **under 1 000 kg** → kg (max 1 d.p.); trim zeros.
- Internally, wood journals still post in **tons (4 d.p.)**. `1 t = 1 000 kg`.
- Yard bags may be **fractional (3 d.p.)**. kg on hand = bags × bag weight.
- Money on screen is grouped: `54,750.00 EGP`. Posting uses ungrouped integer cents. Rounding is **midpoint away from zero**.

---

## Catalogs

Default wood / charcoal grades: Casuarina, Lemon, Mango, Guava (EN+AR), plus **Fines** / ناعم (`fines`). Do not reuse Export for sifted dust.

Bag types: name (≥ 2 letters), weight (≥ 1 kg), optional selling price (`—` until set). Admins and accountants add/edit types. Cost/bag under 10 EGP shows an Admin warning.

Dust lots keep the **source bag weight** (not a forced 10 kg SKU). Selling price is set on the **Dust** page. Selling dust does **not** create more dust.

---

## Chambers

Eight kilns on two lines (**Line 1 / Line 2**), same paper. Status on the board: **Available | Running | Maintenance**. Loading / In progress / Cooling / Unloading map to Running.

1. **Start** — wood type and kilograms consumed (FIFO wood lot).
2. **Expenses while running** — Admin/Accountant only (cash, bank, or credit with a supplier).
3. **Finish** — bags out, bag type, charcoal grade, date. No selling price. Confirm before post.

Yield is computed internally and auto-accepted on finish. Supervisor does not see cost or yield.

**Bag cost**

```
cost_per_bag = (FIFO wood + this batch’s expenses) / bags_out
```

Six decimal places. The charcoal lot is posted at wood + expenses. FIFO sales round bags × cost_per_bag; the last consumed line takes the remainder piastres.

A chamber cannot have two non-closed batches. A closed batch cannot take more direct cost. Reopen is blocked if bags from that lot were already sold.

---

## Labor

- Workers live on Labor, not Staff. Daily salary + default bonus.
- Month sheet, Egypt weekend Friday + Saturday.
- **Today** pin keeps the current day in view when the grid is wide.
- Pay wages: Dr Labor (5100) / Cr Vault or Bank (or Wages payable, then pay).

---

## Woods

- Deliveries: supplier, wood type, kilograms, unit price, pay method.
- Credit on account requires a chosen supplier.
- Supplier payable = opening + deliveries − payments.
- FIFO consumes oldest cut wood first when a kiln starts (then earlier receipt, then lot id). Age is captured on the delivery: Now / days / weeks / months. Existing lots without an age are treated as cut on the receipt date.

Factory PC: double-click **PlantLedger.exe**. See [DESKTOP_README.md](DESKTOP_README.md).

---

## Sales and installments

Type **bags taken from the yard**. Invoice quantity is the **good** bags after dust percent. Amount paid is the sum of `sale_payments`. Remaining = invoice total − paid.

- First invoice may take cash on the document (Mixed / CashVault / Bank). That cash is **one** journal and **one** `sale_payments` row — not a second cash post.
- Click a sale row to open its sheet. Add later payments: date, amount, Vault or Bank, memo. Each later save is Dr wallet, Cr AR. Overpay is rejected.
- Status: **Unpaid** (paid 0) / **Partial** / **Paid** (remaining 0).
- Print: Item | Bag weight | Bags | Unit price | Line total, then **Total due / Amount paid / Balance due**. Never print “Revenue”. Weights print as `20 kg`, not `20.000`.

---

## Dust (cut of bags leaving the yard)

Dust is **not extra bags on top**. Mass is conserved:

```
good kg + dust kg = yard kg
```

Settings (Admin): **Dust percent of bags**, default **15**. `15` means 15%. Typical 0–20. Rate **0** books no dust.

| Case | Result |
|---|---|
| Sale 1000 × 10 kg at 15% | Invoice 850 bags, dust 1,500 kg, yard −10,000 kg |
| Sale 100 × 20 kg at 15% | Invoice 85 bags, dust 300 kg |
| Rate 0 | Good = all, dust 0 |
| Export 4 × 5 kg from 20 kg source at 15% | Yard **1.176 bags / 23.520 kg**, dust **3.520 kg** |

FIFO consumes the **yard** bags. Sale / export COGS = cost of the **good** bags. Remainder on the dust lot:

```
goodCogs + dustValue = consumed
```

There is **no manual Sift document**. Selling dust uses lot cost, not selling price, and does not sift again.

Live persist that already ran the old March demo migrates the old 1.80-per-10 rate to **18%**. Fresh books stay **15**.

---

## Export containers

A container is a **living document**, not a fire-and-forget insert. Pack lines are **good kilograms in the container**. Yard pull = good / (1 − dust %). 10 × 5 kg from 20 kg stock is legal.

### Statuses

| Status | Inventory | What you can edit |
|---|---|---|
| **Preparing** | Untouched | Lines, costs, files, header |
| **Shipped** | Yard kg consumed, dust booked, journals posted | Admin: header only (container no, booking, ports, BL, customer, notes). Pack lines frozen |
| **Void** | Returned (if it had shipped) | Read-only. Idempotent |

### Flow

1. Add a customer on the form if needed (any type, including Local). Confirm stays disabled until a real customer is selected.
2. Pack 3/5/10/20 kg (or custom). Live preview shows yard bags / kg and dust kg.
3. Post costs (Labor, THC, Permit letters, local truck, broker, Other + memo). They sit in WIP until ship.
4. Attach files (see below).
5. **Ship** consumes yard bags FIFO by kilograms (fractional bags allowed) and posts product + logistics in the **ship month**.
6. Issue the invoice (pack prices or price per ton). Payments work like local sales remaining.
7. Print packing list and commercial invoice (Total / Paid / Balance). Never “Revenue” or “Margin” on the PDF.

### After ship

- **Unship** (Admin, no payments): reverse FIFO + unused dust + product journals, back to Preparing. Port costs stay unless also reversed.
- **Delete Preparing**: hard-delete. Inventory unchanged.
- **Delete Shipped**: Void. Packed charcoal returns. Dust from that ship is removed if unused. Blocked if the invoice has payments unless Admin confirms write-off. Optional “also reverse port costs.”

Cannot ship if yard kg is short. Cannot ship twice. Error is `INSUFFICIENT_BAGS`, never `PACK_DIVIDE`.

Supervisor enters pack counts and labor notes. Money (THC, broker, invoice, payments) is Accountant/Admin.

### Files

Types: Commercial invoice, Packing list, Shipping request, Bill of lading, Other.

- PDF / JPG / PNG / WebP only. Max **15 MB**. No `.exe` / `.bat` / `.js` / `.sh`.
- Stored under `Data/container-files/{id}/`. Not in the JSON backup.
- Survive header/line edits. Deleted with the container (confirm mentions files).
- Print buttons still generate a simple printout; upload is the scanned/official copy.

---

## Chart of accounts

| Code | Name | Kind |
|---|---|---|
| 1100 | Cash vault | asset |
| 1110 | Bank | asset |
| 1200 | AR customers | asset |
| 1300 | Wood inventory | asset |
| 1350 | WIP batch | asset |
| 1400 | Charcoal inventory | asset |
| 2100 | AP suppliers | liability |
| 2200 | Wages payable | liability |
| 3900 | Opening balances equity | equity |
| 4000 | Sales revenue | income |
| 4100 | Sales COGS | cogs |
| 5100 | Labor period cost | expense |
| 5200 | Factory expenses | expense |
| 5300 | Shipping / export | expense |

Every journal **Dr = Cr** (invariant T9). Unique `(source_type, source_id)` plus a client nonce so a retry does not double-post.

---

## Zero all books

Settings → **Zero all books** (Admin). Deletes movements and on-hand. Keeps catalogs, staff, workers, suppliers, customers, company name. `demo_seeded` stays **true** so March numbers **do not** reload. Load-demo remains only when `PLANT_DEMO=1`. Container files on disk are removed.

---

## Demo pin (fresh books, March 2026)

Lemon 10 t × 2,000, pay 8,000, fuel + covers 3,000, 150 × 20 kg, sale **100 yard bags** × 250 at **15%** dust, paid 15,000 on 2026-03-10:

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

Cash net is not accounting net.

A second payment against that invoice is **not** part of the pin. Tests use a fresh in-memory database. Do **not** treat extra rows on a live persist as the pin. Do **not** reseed March after Zero all books.

---

## Invariants T1–T17

Checked on Settings (Admin) and in `npm test`.

| Id | Rule |
|---|---|
| T1 | Wood on hand never negative |
| T2 | Bags on hand never negative |
| T3 | At most one non-closed batch per chamber |
| T4 | Closed batch cannot take more direct cost |
| T5 | Reopen rejected when bags from that lot were sold |
| T6 | Supplier payable = opening + deliveries − payments |
| T7 | Customer remaining = invoice − payments |
| T8 | Worker identity formula |
| T9 | Every journal Dr = Cr |
| T10 | Account balances reconstruct from journals |
| T11 | Posted sale COGS matches 4100 |
| T12 | FIFO layers sum to lot value |
| T13 | Batch total = wood FIFO + direct costs |
| T14 | Output tons = bags × bag kg / 1000 |
| T15 | Yield = output / wood in |
| T16 | View A / View B / vault pin on a fresh seed |
| T17 | March 2026 demo pin to the piastre (15% dust cut) |
| T18 | Preparation mass is conserved |
| T19 | Profit equals the change in assets less debts |
| T20 | Vault and bank screens equal the ledger |
| T21 | Wood and charcoal stock value equal the ledger |

---

## Error codes (plant)

| Code | Meaning |
|---|---|
| `INSUFFICIENT_BAGS` | Yard kg short for this sale or ship |
| `INSUFFICIENT_WOOD` | Wood lots short for this kiln start |
| `INVALID_QTY` | Bags or pack size ≤ 0 |
| `INVALID_SOURCE_KG` | Source bag weight ≤ 0 |
| `NO_LOADS` | Container has no pack lines |
| `VALIDATION` | File type/size, names, overpay, missing supplier, etc. |

There is **no** `PACK_DIVIDE`. Pack kg does **not** have to divide evenly into the yard bag.

---

## Developer notes

```
npm run dev          # 0.0.0.0:8080 (sandbox preview)
npm test             # decimal + pack-math + T1–T17 + export files
npm run typecheck
```

- Pack math lives in `src/lib/plant/pack-math.ts`. Preview and `shipContainer` both call `planPack()`.
- FIFO consumption and posting math are frozen except sale/export COGS, which peel dust cost out of the consumed yard value.
- New SQL files need a process restart so the glob applies them.
- Desktop packaging is described in [DESKTOP_README.md](DESKTOP_README.md). The window title is eid erp. The data folder name stays `PlantLedger`.

---

## License / repo

Private plant books. GitHub: [The-Zenitsu/EID-FOR-EXPORT-ERP-SYS](https://github.com/The-Zenitsu/EID-FOR-EXPORT-ERP-SYS).
