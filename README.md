# eid erp

The books of **EID FOR EXPORT**, a charcoal factory and trading company in Egypt. One owner, one PC. He types the notebooks of the day in the evening, and the program tells him whether he made a profit.

| Read this | For |
|---|---|
| [DESKTOP_README.md](DESKTOP_README.md) | Using it on the factory PC: first start, first day, every day, backups, a new version |
| [DOCS.md](DOCS.md) | What every document does in the ledger, how costs are shared, and a worked example |
| [CHANGELOG.md](CHANGELOG.md) | What changed, and which faults were fixed |

## What it answers

- **Did the month make a profit?** Closing the month shows sales, cost, income tax, profit and the markup (profit ÷ cost). Under 10% is an alert. 20% is the target.
- **Who made it, the factory or the trading?** The kilns hand their bags to the store at the market price, so each side has its own profit. Together they are the profit of the company.
- **What did it cost?** Wood by weight and price, wages by the work done, overhead per ton of wood. The cost follows the charcoal through sorting, the store, sales and containers.
- **Who owes what, and where is the cash?** Suppliers, customers, workers, a vault, a shop box and two banks.

## Pages

| Page | Arabic | What it is for |
|---|---|---|
| Home | الرئيسية | Cash, stock, kilns, profit by month, debts, alerts, the last backup |
| First day of the books | بداية الدفاتر | What the factory had on the first day. Gone after the first month is closed |
| Day page | اليومية | One page with a table for each notebook, checked and posted together |
| Chambers | الغرف | Eight kilns on two lines: load, steps, finish, cost and yield of each run |
| Woods, Charcoal bags, Dust, Sorting | الأخشاب، أكياس الفحم، التراب، الفرز | What came, what is there, counts |
| Labor, Attendance | العمالة، الحضور | Days, night work, bonuses, wages paid and advances |
| Sales, Customers, Export | المبيعات، العملاء، التصدير | Invoices, payments, containers with their costs, papers and scans |
| Expenses, Treasury, Assets | المصروفات، الخزن والبنوك، الأصول | Spending, cash boxes and banks, transfers, the owner's money, machines |
| Reports | التقارير | 25 reports, printed or saved as Excel |
| Close the month | إقفال الشهر | What is still missing, the result, and the lock |
| Settings | الإعدادات | Company, rates, backups, password, book checks |

Arabic is the first language of the screens, with a button for English. Export papers are always in English.

## Rules the program keeps

- Money is whole piastres. Every entry is balanced, and an entry is never changed or deleted.
- A mistake is put right with **Correct** or **Cancel** on the document. The old one is taken back and the new one takes its place, with the same number, day and notebook page.
- What he counted stands. When goods from before a count are put right, the pile stays as he counted it, and the loss or gain of the count changes.
- A closed month never moves. A mistake in it is put right in the oldest open month, and shown apart from the work of that month.
- Twenty checks compare the stock, the statements and the profit with the ledger: after every posted day, before a month closes, and in Settings.

## For the developer

Node 22. The database is Postgres inside the program (PGLite), in a folder on the PC. There is no server to install and nothing is read from the internet.

```
npm install
npm test                  every rule of the books
npm run dev               the program in a browser, on port 8080
npm run desktop:build     dist/desktop/PlantLedger.exe
```

- `PLANT_DEMO=1` opens demo books in memory. Without it the books are in `Data/plant`, or in `PLANT_DATA_DIR`.
- `src/lib/plant` holds the rules and `src/routes` the pages. Start with `posting-core.ts` (the ledger), `daily.ts` (the page of a day), `posting-correct.ts` (corrections), `wood-piles.ts` (wood put right after it was burned or counted) and `month-close.ts`.
- A change of the tables is a new file in `migrations`, which runs once when the program starts. It must be safe to run twice. A new table with documents goes into `backup-tables.ts`, or backups would leave it out.
- PGLite does not wait for the disk by itself. `open-books.ts` makes it wait, so a posted day survives a power cut, and `open-books.test.ts` cuts the power. Open the books with it, and never with `new PGlite`.
- `npm run desktop:build` starts the built program on empty books before it packs it: the first sign-in, a backup, the end, a second start, and books that are damaged.
- All text of the screens is in `i18n.ts`, in English and Arabic. Messages of the rules have their Arabic in `messages-ar.ts`, and a test finds the ones without it.
