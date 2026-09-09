# Plant Ledger — دفتر المصنع

Single-site charcoal plant book: wood FIFO, eight kilns, bag inventory, labor, treasury, local sales, export docs. Base currency **EGP**. One costing method only: **FIFO**.

This preview is the full plant ledger in the browser (same posting rules and the March 2026 demo figures). A Windows tray build that writes `Data/plant.db` is the packaged sibling of the same rules; here the database is the app’s local store.

## Clone and run

```bash
git clone https://github.com/The-Zenitsu/plant-ledger.git
cd plant-ledger
npm install
npm run dev
```

Open [http://localhost:8080](http://localhost:8080). First install takes a few minutes (Vite, PGLite, Better Auth).

```bash
npm test          # posting, FIFO, auth, and script tests
npm run typecheck
npm run check:auth   # optional: confirm sign-in is on while the dev server is running
```

Requires **Node.js 22+**. No extra database server: PGLite runs inside the app.

## How to run

1. Sign in (Google / X, or email).
2. First signed-in person becomes **Admin**.
3. Optional local admin: create `admin@plant.local` / `ChangeMe!2026` on the login page (or sign in if it already exists). Username `admin` is accepted as that email.

## Default admin

- Email: `admin@plant.local`
- Password: `ChangeMe!2026`

Change the password after first login.

## Database and backup

- Live data is the plant database (seeded with the March 2026 demo on first boot).
- **Settings → Backup** downloads a JSON snapshot of all ledgers. Keep copies in `Documents\PlantBackups` (or any folder you choose).
- To restore: stop the app, replace the data file with the backup copy, start again. In this web preview, restore means loading a previously downloaded JSON on a fresh session (server restart clears the in-memory demo store, then the spec seed runs again).

## Roles

| Role | Sees |
|---|---|
| Admin | Everything, including View B net, cost/bag, COGS, reopen, openings, users |
| Accountant | Cash, invoices, revenue, ledgers. **Not** net profit, COGS, FIFO cost, cost/bag |
| Site supervisor | Chamber board, start/unload, attendance. **No** money |

## Demo figures (March 2026) — must match to the piastre

- Vault opening 100,000.00
- Citrus 10 t × 2,000.00 = 20,000.00
- Pay supplier 8,000.00 cash → AP 12,000.00, vault 92,000.00
- Batch B1 consumes 10 t, FIFO wood 20,000.00
- Fuel 2,000 + covers 1,000 → vault 89,000.00
- Close 150 × 20 kg GradeA → 3.0000 t, yield 30.0000%, cost/bag 153.333333, lot 23,000.00
- Sale 100 bags × 250.00 = 25,000.00, cash 15,000.00, AR 10,000.00, COGS 15,333.33
- Remaining 50 bags valued 7,666.67; vault 104,000.00
- View B net 9,666.67 · View A cash net 4,000.00 (not the same number)

Settings → Invariant checks should all read **ok**.

## Rounding

Money is rounded **midpoint away from zero** to 2 decimals **at posting**. Tons 4 d.p., kg 3 d.p., yield stored 4 d.p. (shown 2). Cost per bag stored 6 d.p.

Posted documents are not deleted. Admin reversing / reopen is audited; reopen is refused if any bags from the lot were sold.
