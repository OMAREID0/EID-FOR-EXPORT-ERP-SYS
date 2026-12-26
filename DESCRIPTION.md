# eid erp

**eid erp** is the private plant ledger for **EID FOR EXPORT**, one charcoal site. Wood comes in, kilns fire it, bags and dust leave the yard, and labor, cash, customers, and export documents stay on the same books.

The home page title is the company legal name from Settings. Under it is the company slogan. On these books that pair is **EID FOR EXPORT** and **Charcoal**. The product name in the sidebar, the sign-in mark, and the browser tab is **eid erp**. Those are different strings. Changing the company name in Settings does not rename the product.

Posting math, journal lines, and worked examples live in [DOCS.md](DOCS.md). How to run a factory PC is in [README.md](README.md) and [DESKTOP_README.md](DESKTOP_README.md).

---

## What the books cover

| Area | What is recorded |
|---|---|
| Wood | Deliveries by species, supplier, kilograms, unit price, and cut age. Oldest cut wood is consumed first. |
| Chambers | Eight kilns on two lines. A batch consumes wood, takes running costs, and finishes as bags of a charcoal grade. |
| Charcoal bags | Yard stock by bag type. A sale or a shipment takes bags from the yard. |
| Dust | A percent cut of the bags that leave the yard. Mass is conserved: good kilograms plus dust kilograms equal the yard kilograms. |
| Labor | Workers, a month sheet, and wage payments. Workers are not login users. |
| Cash | Vault and bank. Openings, receipts, and payments. |
| Sales | Local invoices. The typed quantity is bags taken from the yard. The invoice quantity is the good bags after the dust cut. |
| Export | A container document: pack, costs, files, ship, invoice, remaining. |
| Expenses | Period factory costs, and shipping costs that hit the export account. |

There is no separate ledgers screen. Posted journals are still in the database and in a backup.

---

## Money

Currency is **Egyptian pounds**. Amounts are stored as integer piastres (cents). The screen groups them, for example `54,750.00 EGP`. Rounding is **midpoint away from zero**.

The only costing method is **FIFO**.

- A kiln start consumes the oldest wood lots and moves their cost into work in progress.
- A kiln finish posts charcoal inventory at wood cost plus the costs spent on that batch. Cost per bag is kept to six decimal places.
- A sale or a shipment consumes yard bags FIFO. The good bags take their share of that cost. The remainder stays on the dust lot.
- A journal must balance. Debit equals credit on every document.

The chart of accounts used by those journals:

| Code | Name | Kind |
|---|---|---|
| 1100 | Cash vault | asset |
| 1110 | Bank | asset |
| 1200 | Customer receivables | asset |
| 1300 | Wood inventory | asset |
| 1350 | Work in progress | asset |
| 1400 | Charcoal inventory | asset |
| 2100 | Supplier payables | liability |
| 2200 | Wages payable | liability |
| 3900 | Opening balances | equity |
| 4000 | Sales revenue | income |
| 4100 | Cost of goods sold | cost |
| 5100 | Labor | expense |
| 5200 | Factory expenses | expense |
| 5300 | Shipping and export | expense |

---

## Home page

The home page is the admin view of the plant. From top to bottom:

1. Company legal name, centered, with the slogan under it.
2. One year control and one month control. The year list is the current year and the two years before it. The month control defaults to **All time**. Changing the year returns the month to All time.
3. Vault, wood on hand, and bags on hand. These are point-in-time balances. They do not follow the month.
4. Chambers that are on the fire.
5. The selected year as twelve columns, January through December, beside three figures stacked in this order: **Revenue**, **Spend**, **Net**.
6. A months table for that year, full width, under the chart and the three figures.

The chart always shows all twelve months. A future or empty month stays in the row with no bar and an em dash. It is not dropped, and it does not collapse the scale.

Revenue for a month is local sales revenue by document date plus export revenue whose invoice date falls in that month. Spend is everything the month cost: the charcoal that was sold (4100) plus the expenses charged to the month. Net is the company's real profit, the same figure Reports shows. Both come from the posted ledger.

Choosing a month, from the control or by clicking that month’s columns, scopes Revenue, Spend, and Net to that month and year, and dims the other months. Clicking the selected month again, or choosing All time, returns the figures to the whole history. Vault, wood, bags, and the kilns stay as they are.

---

## Sign-in

The plant has one admin. The form asks for a username and a password. The username is `0m-ar`. The password is not written in this description.

Public sign-up is closed. Google and X sign-in are closed. Staff does not create accounts. A second person cannot be given a login from the app.

The code still names three roles: Admin, Accountant, and Site supervisor. Only the admin account can sign in, so the other two roles are not available as logins. Where the code hides money from a supervisor, that rule remains in place for a session that is not an admin.

Kiln workers are created on Labor. They do not sign in.

---

## Screens

| Screen | What it is for |
|---|---|
| Home | Company name, slogan, the year chart, vault, wood, bags, and kilns on the fire. |
| Chambers | Eight kilns. Start consumes wood. Finish posts bags. Running costs can be added while a batch is open. |
| Labor | Month sheet, workers, attendance, wage payments. Weekend on the sheet is Friday and Saturday. |
| Woods | Species, deliveries, supplier payable, cut age. |
| Charcoal bags | Stock by bag type, the bag catalog, purchases of empty bags. |
| Dust | Dust on hand in kilograms, then bag count, selling price, and dust sales. Selling dust does not cut dust again. |
| Sales | Bags taken from the yard, invoice after the dust percent, later payments, print. |
| Customers | Local and export customers, and their movements. |
| Export | Container: pack the good kilograms, costs, files, ship, invoice. |
| Expenses | Period costs. A credit purchase needs a supplier. |
| Treasury | Vault and bank, openings, and a date range. |
| Reports | A month and a year, the inventory-adjusted figures, CSV, print. |
| Staff | The admin account, read-only. New accounts cannot be added here. |
| Settings | Company name and slogan, dust percent, backup, restore, zero all books, and the book checks. |

On a phone the first tabs are Home, Chambers, and Sales. **More** opens the rest of the list.

---

## Dust

Dust is a percent of the bags that leave the yard, not extra bags added on top.

```
good kg + dust kg = yard kg
```

The setting is the dust percent of bags. The default on fresh books is 15. Zero percent books no dust. A local sale is typed as yard bags. The invoice quantity is what remains after the cut. An export pack is typed as good kilograms in the container, and the yard gives enough extra for the dust.

---

## Chambers

Eight kilns, Line 1 and Line 2, on one board. A chamber has at most one batch that is not closed.

1. **Start** takes a wood type and the kilograms consumed, FIFO, oldest cut first.
2. **Costs while it runs** post against that batch when a batch is open.
3. **Finish** records bags out, bag type, charcoal grade, and the date.

Yield is computed from output over wood in. A closed batch cannot take more direct cost. Reopen is blocked once bags from that lot have been sold.

---

## Sales and export

A local sale records bags taken from the yard. The customer is invoiced for the good bags. Cash on the invoice is one payment. Later payments are added on the sale. Overpay is rejected. Status is unpaid, partial, or paid.

A container moves through Preparing, Shipped, and Void. Preparing does not touch inventory. Ship consumes yard kilograms, books the dust, and posts the product and the logistics in the ship month. The invoice can use pack prices or a price per ton. Files (invoice, packing list, shipping request, bill of lading) sit beside the container and are not inside the JSON backup.

---

## Language and presentation

The live interface is English, left to right. The Arabic dictionary remains in the source and is not shown. There is no language switcher.

The visual language is a kiln at night: soot, ash, fired clay, and ember light. Shared dropdowns use the same shelf as the charcoal-bags menu and close about half a second after the pointer leaves them.

---

## Where the books live

| | |
|---|---|
| Engine | Embedded Postgres (PGLite), a folder of files, not one `.db` file |
| Dev and the plant PC server | `{AppDir}/Data/plant` next to the app, or `DATABASE_URL` when that is set |
| Desktop install | The data folder name stays `PlantLedger` so an existing install keeps its books. The window title is eid erp. |
| Container scans | `{AppDir}/Data/container-files/{shipmentId}/` |
| Schema | `migrations/0002` through `migrations/0016`, plus the auth migration |

Restarting the server does not wipe the books. A second process must not open the same PGLite folder while the first one is running.

**Backup** in Settings downloads the plant tables as JSON. Copy `Data/container-files` separately. **Restore** replaces the live books. **Zero all books** deletes movements and on-hand stock and keeps catalogs, the company name, workers, suppliers, and customers. It does not reload the March demo.

`PLANT_DEMO=1` uses an in-memory database for a throwaway check. It is not how the plant PC runs.

On a fresh empty company, first boot loads a pinned March 2026 demo so the posting rules can be checked to the piastre. The pin itself is written up in [DOCS.md](DOCS.md). Extra activity on a live database is not that pin.

---

## Checks

Settings runs the book checks, including T19 to T21, which compare the screens with the ledger: stock never negative, one open batch per chamber, journals balanced, FIFO layers, and the March pin on a fresh seed. `npm test` runs the same rules against an in-memory database.

---

## Repository

Private. GitHub: [The-Zenitsu/EID-FOR-EXPORT-ERP-SYS](https://github.com/The-Zenitsu/EID-FOR-EXPORT-ERP-SYS).

The clone on the plant PC can keep its folder name. The GitHub name and the product name do not have to match that folder.
