# Plant Ledger — دفتر المصنع

Single-site charcoal plant books: wood in, kilns, bags out, labor, cash, customers, and export documents.

Base currency is **Egyptian pounds (EGP)**. The only costing method is **FIFO**. English and Arabic (RTL) are first-class.

The app is a browser ledger with the same posting rules as the plant. First boot loads a pinned **March 2026** demo so every total can be checked to the piastre.

---

## What you can do

| Area | What it covers |
|---|---|
| **Home** | Company name and slogan, month picker, cash View A, inventory-adjusted View B, closed chambers for the month |
| **Chambers** | Start a kiln, add running expenses, finish with bags / bag type / price |
| **Labor** | Excel-like month sheet (one row per worker, one column per day), add workers, pay wages |
| **Woods** | Species hub, per-species lots, deliveries, supplier balances, create wood types |
| **Charcoal bags** | Bag-type catalog, on-hand lots, buy bags from suppliers, edit types |
| **Sales** | Local invoices, receipts, customer balances |
| **Customers** | Local and export parties |
| **Export** | Shipments, container fields, printable packing set |
| **Expenses** | Period factory costs (or attach to a running batch) |
| **Treasury** | Vault and bank, daily count / variance |
| **Reports** | Month CSV, supplier CSV, customer CSV, print |
| **Staff** | Login users and roles (not kiln workers) |
| **Settings** | Legal name, slogans, address, tare, JSON backup, invariant checks |

There is **no Ledgers screen**. Posted journals still exist in the database and in backup; they are not a menu item.

---

## Sign in

Email and password only. Google / X sign-in is not shown.

1. Open the app.
2. If the plant has no users yet, choose **Need the first admin account? Create it** and register. That first account is **Admin**.
3. After that, sign in with the same email and password.
4. The short name `admin` is accepted as `admin@plant.local`.

Kiln **workers** (attendance / wages) are not login users. Create them on **Labor**. Login accounts and roles live on **Staff**.

---

## Roles

| Role | Sees and can do | Hidden |
|---|---|---|
| **Admin** | Everything: View B net, cost/bag, COGS, reopen, openings, users, settings | — |
| **Accountant** | Cash, invoices, revenue, wood, bags, labor pay, expenses, treasury, reports, export | Net profit, COGS, FIFO cost, cost/bag |
| **Site supervisor** | Chamber board (start → expenses → finish), labor sheet | Money, home dashboard (lands on Chambers) |

---

## Units

- Type and store weights in **kilograms only**. There is no kg/ton toggle.
- Display:
  - **1 000 kg or more** → tons, at most **2** decimal places
  - **under 1 000 kg** → kg, at most **1** decimal place
  - Trailing zeros are dropped: `10 kg`, `10.5 kg`, `10 ton` (not `10.00 ton`)
- Internally, wood journals still post in **tons (4 d.p.)** and bag weights in **kg (3 d.p.)**. Conversion is `1 t = 1 000 kg` at the UI boundary so the demo figures stay exact.

---

## Catalogs

### Wood types

Default species (English + Arabic):

- Casuarina — كازوارينا
- Lemon — ليمون
- Mango — مانجو
- Guava — جوافة

**Woods** is a hub of remaining / incoming cards. Each species has its own lot page. Admins can **add a wood type** in the app (English name required; Arabic optional). The code is derived from the English name. A matching charcoal grade is created so finishing a chamber can map wood → grade.

### Charcoal bag types

Bags are a separate catalog from wood. Each type has:

- English name, Arabic name
- Weight (kg)
- Default price per bag

Admins can **add and edit** bag types. The Edit control is vertically centered in the row.

### Buy bags from suppliers

On **Charcoal bags**, **Buy bags** posts a purchase into the **same FIFO inventory** as production lots:

- Supplier, grade, bag type, quantity, price per bag
- Pay from vault, bank, or credit on account
- Purchased lots have no production batch; they mix with kiln lots by close/purchase date, then id
- Cash or bank also clears AP in the same posting so the supplier balance nets to zero when paid immediately

---

## Chambers

Eight kilns. A chamber has at most one non-closed batch.

**Operator flow (no yield field on screen):**

1. **Start** — wood type and kilograms consumed.
2. **Expenses while running** — fuel, covers, and other direct costs against the batch.
3. **Finish** — number of bags out, bag type, price per bag.

Behind the scenes the batch walks Loading → In progress → Cooling → Unloading → Closed. Yield is computed and auto-accepted on finish so a supervisor can close without an Admin yield checkbox.

FIFO wood is consumed on start. Direct costs hit WIP. On finish:

- Charcoal inventory (bags) is received
- WIP is cleared
- Cost per bag is stored at 6 decimal places

Reopen is Admin-only and is refused if any bag from that lot was already sold.

---

## Labor

One page named **Labor** (Arabic: **العمالة**). Attendance and wages are the same spreadsheet.

- One **row per worker**, one **column per day** of the month
- Click a cell: Full / Half / Absent, plus bonus
- Daily salary is shown read-only from the worker record
- There is **no deduction field** on screen (stored as zero)
- Same worker + same day **updates** (it does not insert a second row)
- **Add worker** on this page: name, job title, daily salary, default bonus
- **Pay wages** on the same page (vault or bank, period from/to)

**Staff** (`/staff`) is login users (`plant_staff`), not kiln workers.

---

## Sales, customers, export

- **Local sale** — customer, grade, bag type, bags, unit price, amount paid, payment method (including mixed)
- FIFO charcoal is relieved; COGS is posted from lot cost
- **Receipt** — later cash/bank against AR
- **Customers** — local or export; balances from open invoices
- **Export** — container number/type, POL/POD, incoterm, bags, EGP revenue, ocean cost; packing document can be opened for print

---

## Treasury and expenses

- Vault (1100) and bank (1110)
- **Reconcile** — counted cash vs book; variance is posted
- **Expenses** — category, amount, payment method, optional batch
- Running-chamber expenses can also be entered from the chamber tile

---

## Dashboard — two views on purpose

They are **not** the same number.

| | View A (cash) | View B (books) |
|---|---|---|
| Idea | Money that moved this month | Revenue minus COGS (and period labor / expenses when shown) |
| Demo March 2026 | Cash in 15,000.00 − out 11,000.00 = **net 4,000.00** | Revenue 25,000.00 − COGS 15,333.33 = **net 9,666.67** |

Company **legal name** sits at the top center; the **slogan** (English or Arabic to match the language) sits under it.

Site supervisors never see this page; they are sent to Chambers.

---

## Chart of accounts

| Code | Account |
|---|---|
| 1100 | Cash — vault |
| 1110 | Bank |
| 1200 | Accounts receivable |
| 1300 | Wood inventory |
| 1350 | Work in progress |
| 1400 | Charcoal inventory |
| 2100 | Accounts payable |
| 2200 | Wages payable |
| 3900 | Equity / openings |
| 4000 | Sales revenue |
| 4100 | Cost of goods sold |
| 5100 | Period labor |
| 5200 | Factory expenses |
| 5300 | Shipping / export |

Posted documents are **not deleted**. Reversals and reopen are audited.

---

## FIFO and money rules

- Wood lots and charcoal lots issue **oldest remaining first** (by closed/document date, then id).
- Purchased charcoal lots join that same queue.
- Money is integer **cents**, rounded **midpoint away from zero** to 2 decimals **at posting**.
- Tons: 4 decimal places. Kilograms: 3. Yield stored 4 d.p. Cost per bag stored 6 d.p.
- Idempotency: write APIs take a client nonce so a double submit does not double-post.

---

## Demo figures (March 2026)

Must match **to the piastre**:

| Step | Result |
|---|---|
| Vault opening | 100,000.00 |
| Lemon 10 t × 2,000.00 | 20,000.00 AP |
| Pay supplier 8,000.00 cash | AP 12,000.00, vault 92,000.00 |
| Batch B1 consumes 10 t | FIFO wood 20,000.00 into WIP |
| Fuel 2,000 + covers 1,000 | Vault 89,000.00, WIP +3,000 |
| Close 150 × 20 kg Casuarina | 3.0000 t, yield 30.0000%, cost/bag 153.333333, lot 23,000.00 |
| Sale 100 bags × 250.00 | Revenue 25,000.00, cash 15,000.00, AR 10,000.00, COGS 15,333.33 |
| Remaining 50 bags | 7,666.67 |
| Vault after sale | 104,000.00 |
| View B net | 9,666.67 |
| View A cash net | 4,000.00 |

**Settings → Invariant checks** should all read **ok** (T1–T17: no negative stock, one open batch per chamber, supplier/AR/vault/WIP, remaining bags 50, View A vs View B, and so on).

---

## Language and layout

- Toggle **العربية / English** in the header.
- Arabic is full RTL: sidebar on the right, titles at the start, actions at the end, tables and forms follow the inline direction.
- Dates, times, numbers, and money stay left-to-right so figures do not scramble.
- Pages use **CSS Grid**: fluid card rows (`minmax` / `auto-fit`), title + actions headers, two-column forms on a wide screen that stack on a phone.
- Phone: bottom tabs for the first four destinations plus **More**.

---

## Backup

**Settings → Backup** downloads a JSON snapshot of company, catalogs, lots, journals, purchases, labor, and users.

Keep copies wherever you archive plant files. This web build reseeds the March 2026 demo on a fresh empty store; restoring a JSON dump is a full replace of that store, not an in-place merge.

---

## Tech

| Piece | Choice |
|---|---|
| UI | React 19, TanStack Start / Router / Query |
| Style | Tailwind v4, CSS Grid layout primitives |
| Auth | Better Auth, email + password |
| Database | PostgreSQL dialect (PGLite in this build) |
| Money | Integer cents, midpoint-away-from-zero |
| Charts | Recharts on the home month view |
| Tests | Node test runner — posting invariants T1–T17 plus worker / purchased-bag cases |

### Layout of the repo

```
migrations/          SQL: auth, plant schema, lookups, bag types, purchases
src/routes/          Screens (home, chambers, labor, woods, bags, sales, …)
src/components/      Shell, chamber board, fields, cards, grid helpers
src/lib/plant/       FIFO, posting, seed, RBAC, i18n, units, APIs
src/lib/auth/        Email/password session
src/styles.css       Tokens + grid system
```

Plant posting lives under `src/lib/plant/`. Do not change FIFO, rounding, or the March seed without re-running invariant tests.

### Scripts

```bash
npm install
npm run dev          # local app
npm test             # includes plant invariant suite
npm run typecheck
npm run build
```

---

## Invariants (T1–T17)

The seed plus posting engine are locked by automated checks, including:

- T1 / T2 — wood tons remaining and bags remaining never go negative
- T3 — at most one non-closed batch per chamber
- T4 / T5 — closed batches immutable; reopen blocked if bags were sold
- T6 — Green Wood Co supplier balance after the demo pay
- Remaining bag count **50** on the demo lot
- Vault, WIP (0 when all batches closed), View A cash net **4,000.00**, View B net **9,666.67**

Extra tests cover **purchased bags joining charcoal FIFO** and **new workers storing daily salary + default bonus**.
