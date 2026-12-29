# Changelog

The program: [README.md](README.md). On the factory PC: [DESKTOP_README.md](DESKTOP_README.md). The books: [DOCS.md](DOCS.md).

## 11.2.0 — 2026-12-29 — a cash count stands

- **Cash that a closed month had as missing is no gain when it is found again,** or when its paper is typed late: a payment to a supplier, money he took. It stands with the mistakes of closed months. Before, a losing month could show a profit.
- **A cash count stands after its month is closed.** When a paper from before it is put right, the box keeps what was counted. Before, the same amount could go missing in the next month, and no page said so.
- **Dollars that a customer owed on the first day** can come with more EGP than was typed then. He ticks on the Sales page that all of it is for the old debt, and the rest is exchange profit. The page of the first day has the kind "Export customer", and the kind of a customer can be changed on his card.
- **The percent without luck.** The page of a month shows what the counts found and what they missed apart, and what a machine brought above its value. When something was found, it gives the percent without it, also when something else is missing.
- **The first two months** have no usual costs to compare with. The list for closing them says so.
- **Kilns that are full for more than 45 days** are named in the list for closing a month. Their wood and wages are in no profit yet.
- "He will never pay" says the amount before it writes the debt off, new invoices too.
- **A late bill of a cancelled container** has a kind of its own on the Expenses page.
- "He will never pay" also works for a customer who paid ahead on another container.
- A count of charcoal that is typed with a comma gets its warning too. Home warns about kilns with the limits of Settings.

## 11.1.0 — 2026-12-29 — nothing hides a loss

- **Tonight's cash count can be saved.** Version 11.0.0 refused the whole day when its cash was counted on the same evening, because it wrote the count on the next day. The count is one of that evening now, and is compared with the books at the end of it.

A review of every decision in the program found ways in which a bad month could look good:

- **Cash that is missing is a cost.** The last count of each box in a month stands: what is still missing or too much when the month closes goes in its profit. Home shows it as soon as he counts. Before, it stayed in the profit for good.
- **An export rebate does not hide a losing month.** It is profit when its money arrives, on its own line and after its own tax, outside the percent of that month.
- **Wood that is found again is no profit of this month.** What a count finds of what a closed month had missed stands with the mistakes of closed months. The page says how much the counts of a month took off its profit or added to it, and the percent without what they found.
- **The tax of a month is the percent of its own profit.** When the percent is typed or changed later, the difference for the months before stands with the corrections.
- **The percent of three months and of the year counts everything,** also mistakes of closed months that were put right later. Before, they were in no percent at all. Both are red under 10%, and Home shows the one of the year.
- **The last tax payment of a year** has a tick. What the estimate was too high or too low stands with the corrections. Before, it was in no profit. A tax payment above the estimate says so.
- **The month that runs** is charged the machines for the days that are gone, and not for the whole month.
- **The overhead price is compared with what was really spent.** When the kilns were charged more, the profit looks too high, and the list for closing a month says so. It also gives the price that fits the last three months, with one button to use it.
- **The list for closing a month asks for what is easily forgotten:** days with work and without wages, a cost that came in both months before, containers with costs that did not leave, or without an invoice or their costs, debts and advances older than 90 days, cash and charcoal that were not counted.
- **The costs of a container** are typed on it. They are not among the expenses any more, because there they never reached its profit.
- **A customer who will never pay:** one button on his card makes his debt a cost, also when it is a container in dollars.

And smaller things:

- **Money in advance** for a supplier, or from a local customer, can be typed. The day page says that it is an advance. Goods that are paid at once have nothing to do with it.
- **Money of an export customer** is typed on his container only, so his dollars and the exchange rate stay right.
- **A count of charcoal or empty bags** that is more than 5% away from the books gives a warning, like wood.
- **A kiln gives a warning** under 12% and over 25% of its wood, and both can be changed in Settings. It was 18% and 32%, and good runs had the warning.
- **Kilns with two woods** are left out of the report of yields, because their bags are shared by tons.
- **Finished kiln runs of every month** are on the Chambers page, so an old one can be opened again. It showed only the last 60.
- **An invoice keeps its number** when a container is taken back and shipped again, and when an invoice of the Dust page is corrected.
- **Home** counts a rebate as money that came in. Before, it made the total cost smaller.
- **Reports of a part of a month** say that the machines and the tax stand on its last day.
- **The page of the first day** says how to try two or three old kiln runs first.

## 11.0.0 — 2026-12-28 — the first day, and the program for the factory PC

- **The first day of the books.** One page for what the factory had: money, debts, wood with its age, kilns that are full, charcoal, empty bags, machines and cars. It stands against the opening balances, so it is never profit. New names of suppliers and customers are added by themselves. Until the first month is closed a line can be added or taken back, and money, debts, wood, charcoal and empty bags can be corrected although some of it was used since. Days before the first day are locked.
- **Empty the books after a test.** The books are saved first. Names, prices, settings and the page of the first day stay, and the numbers start at 1 again.
- **The desktop program opens.** The build left out three files of the database and refused every sign-in. Each build is now started once on empty books before it is packed: a sign-in, a backup, and the end.
- **He chooses his own password** the first time, and can change it in Settings. The sign-in page knows his user name.
- **Before a new version opens the books, it copies them.** The last two copies are kept, and an older program does not open newer books.
- **A power cut does not harm the books.** The database left it to Windows when its files reach the disk. In 6 of 6 imitated cuts posted days were lost or the books did not open again. Now every posted line is on the disk before the screen says so: 52 of 52 imitated cuts lost nothing, 36 of them in the middle of the program's own writing.
- **When the books do not open,** the program says so and offers the last backup. The damaged books are kept. Home says when a check of the books fails.
- **Made for Windows:** it waits when a virus scanner holds a file, and closes its books when the window is gone.
- **Backups:** the copy on this PC is made whatever happens to the second folder, and each says how it went. The list shows the last day in each file. A restore of three years takes seconds. It brings the scans of the containers from the second folder, and refuses a file that is not a backup.
- **Faster:** posting a day, the book checks and the reports stay quick after years.
- **The company is EID FOR EXPORT** on the papers. The sample name and address are gone.
- **A worker who did not come** does not get his usual bonus. One that is typed still counts.
- **A load and a sorting order can be corrected** in one step: another kiln, wood, weight, number of bags or day. A run keeps its number, steps, wages and costs, also after it was finished and opened again.
- **Missing wood** is named in kilograms, with what to do about it.
- **Building on Windows:** the commands to build, run and test the program work there too.

Found by the review of the last step and fixed:

- A line typed while the day was being posted brought the whole day back, and it was posted twice. Nothing can be typed now until the answer is there.
- Going to the next day while a day was being posted emptied that next day.
- A kiln emptied and filled again on one day got the whole pay of its line, and the rest looked like a profit.
- A worker with only night work, a bonus or a deduction, and any line with only a note, was left out without a word.
- Without the USB stick nothing was saved on the PC either.
- A corrected sale of a closed month left the list of its month, and a corrected document lost its notebook page.
- The date boxes of the desktop program showed the month before the day.
- The totals of a day counted money twice when a document was corrected on the same day.
- A day typed late can leave a cash box below zero on that day. The page says so now.
- The list for closing a month asked to count wood that came after it, and named the good thing where something was missing.

Found by the review of this step and fixed:

- The program ended without a word when the Windows user has an Arabic name, at the first start of a new version.
- A debt to a supplier or a worker started as money that he owes the factory.
- The reason why a line is refused was in English on the Arabic day page. Refusals that name several documents were half in English everywhere.
- Wood, charcoal or bags that were forgotten on the first day, and added after a count had found them, were in the books twice and nothing said so. Charcoal and bags typed late on the day page too.
- Wood found before the first truck took the price of the wood in a full kiln.
- After "Empty the books", going back to the saved file did not find the scanned papers, or showed the paper of another customer.
- On a new PC the files of the USB stick were not listed at once, and the newest one in the list was empty.
- Exit in the hidden menu stopped the books before the last backup. The menu is gone. Its keys for bigger and smaller letters work.
- Home showed cash that came in as less than nothing after a wrong line of the first day was cancelled.
- A first day in the middle of a month let him type days before it. A wrong year on an empty page locked every month before it.
- An older backup brought the sample company back on the export papers.
- In books of the older program the first page offered to take back what they knew before that day, a debt of nothing blocked the real one, and books with a closed month could be emptied.
- A man who worked on a line and on one kiln of it: the pay of his own kiln was spread over the line.
- The first page asked for the age of the wood when it came, and used it as its age now.
- Wages paid in a closed month left the list of that month when they were corrected.
- What the browser says about an empty box was in English.
- "Put the last backup back", stopped in the middle, left new and empty books without a word. The next start goes on with it.
- A backup of an evening that was typed and not posted was called empty, and not offered.
- When the newest backup is damaged, the one before it is put back, and the program names it.
- One scanned paper that could not be read led the program to an older backup. A paper never decides about the books now.
- New books are on the disk before the first line is typed. When the disk fails, the program ends at once instead of standing still.
- A slow start after a power cut was taken for damaged books after five minutes.
- Wood that a count found before the first truck lost the price of the piles when one of them was added, cancelled or corrected.
- Goods typed wrong and then counted could not be put right, or were counted as a loss twice or in the wrong month: too much or too little, twice, late, another kind or another day, also in a closed month. The count stands now, and the first count since that day takes the difference in its own month. Sales, loads and sorting orders typed late are taken in the same way, also for the day of the count itself, and use the goods that were there on that day.
- When a price was corrected after a count, and then a document from before that count was cancelled, the count kept its bags at a wrong price. Empty bags typed late took the average price of today, not of their day.
- In a comparison of random weeks with such mistakes, wrong prices too, books that were put right had the same stock and the same months as books typed right. Every kind had one price there: a kiln keeps the trucks it took, so a truck typed late with another price can leave a difference between the kiln and the pile.
- Wood that was typed twice could not be cancelled once a kiln had burned some of it. The kiln gets the wood of the next truck now.
- A message says which counts missed or found something else now. When a count does not fit the books any more, Home, the day page and the list for closing the month name it.
- The buttons to finish a kiln and to ship a container stayed off, although a count had missed what they needed.
- A container without an invoice could not keep its day when it was taken back after its month was closed, and a kiln that was open again when its month was closed neither. The counts of that month were wrong then. The empty bags of a container can be corrected now.
- Two kilns with the same charcoal, opened again at the same time: the loss of the first count came into a later month.
- After a load was corrected, the form to finish the kiln still showed the old wood, cost and yield.
- The sorting page did not offer bags that a count had missed.
- Sorting of a day before the bags came was refused. It is taken now, and the program says that a date looks wrong, like for a sale.
- Empty bags could be counted on a day before their last move.
- A refused correction of the number names the price that gives the right cost.
- Books that could not be put aside, because another program held them, were replaced by the older backup at the next start.
- The program ended while it put a backup back, and the next start showed empty books. It goes on with it now, or he chooses empty books.
- A paper that was damaged on the USB stick replaced the good one on the PC.

---

## 2026-12-27 — the day page, month close, backup, Arabic

- **One page for the whole day.** Each notebook is a small table: wood in, charcoal and empty bags bought, kilns loaded, steps, kilns finished, sorting, wages, shop, sales, containers, spending, money, and what is left. He checks the day, then posts it. All lines go into the books or none does, and a refused line says why. A page that is not posted is kept as a draft. A day without work can be marked.
- **The notebook and page** of every line follow it to the cash book, the statements and the sales reports.
- **Close the month.** A list shows what is missing: days, counts, open pages, rates, runs, book checks. Anything missing needs a written reason. The close takes the monthly part of the assets and the income tax, shows sales, cost, profit and the markup, and locks the month for good. Under 10% is an alert, 20% is the target. Months close in order, and there is no "soft" close and no reopening. Months that were closed "for the time being" are open again.
- **Income tax** is estimated from the year so far, with the percent in Settings, and gives back after a losing month. What he pays to the tax office comes off it.
- **Home and the profit reports show open months as if they closed today.**
- **Backups by itself:** after a posted day, after a month is closed, and when the program closes. Into the program's folder and a second one (a USB stick), with the scans of the containers. The last 30 days and the last one of every month are kept. A restore saves the present books first.
- **Arabic first,** right to left, with a button for English. Every screen, message and report. Export papers stay English. Fonts are inside the program, so nothing is read from the internet.
- **Fast after years.** The program tidies its database when it starts and after every backup. Lists show the newest 100 lines, or every line of a month.
- **The number and date on an invoice stay** when it is corrected, on the paper, in the lists and in the reports.

Found by the review of the last step and fixed:

- The dust of a raw sale kept its old price when a cost was corrected.
- A container of a closed month, taken back and shipped again, was not this month's work.
- A bank fee that he put right came back when its payment was corrected.
- A purchase corrected after a count counted the difference twice, and nothing said so.
- Reports moved a corrected document of a closed month to the next month.
- A correction of the number of bags cut the wrong dust.
- A line with "2,5" was left out without a word, and "0,500" was read as 500.
- A debt looked older than it was in a report up to the end of the month.
- Cancelling a container of a closed month charged its bills again.
- Empty bags typed on a container after its invoice went to the wrong month.
- A payment on the first day of a month was taken for the month before.
- The profit table left out a month with a finished kiln and no sale.
- A sale, a container or a kiln load dated before its goods came is taken with a warning. A kiln burns the wood that was there first.

---

## 2026-12-27 — export, transfers, assets, reports

- **Export invoices in USD, EUR or EGP,** by the ton or by the bag, at the rate of that day. He types the EGP that really arrived, and the difference is an exchange profit or loss. Money before the invoice is an advance.
- **A container carries its own costs and charcoal** in account 1420 until its invoice, so the profit falls in the month of the invoice. Bills that come later count in their own month. Each container shows its profit.
- **Take a container back.** Unshipping returns the charcoal and keeps the customer's money as an advance. A cancelled container is kept with its papers, and its money goes back only when he chooses to.
- **Export papers** in English: commercial invoice and packing list. Rebates count when the money arrives.
- **Move money** between the cash boxes and banks. The bank's fee on a payment by transfer (1%, in Settings) is added by itself and can be corrected.
- **Assets** with a cost, a life in months, and the center that uses them. Each closed month takes its part. A sold or broken asset charges what is left.
- **25 reports** with print and Excel: profit by month, spending, balance sheet, cash flow, cash book, statements, wood, kilns, yields, wages, stock, and sales by invoice, customer, grade and place.
- **A corrected cost follows the charcoal all the way:** kiln, sorting, sale, container, empty bags and counts, each in its own month. Books with a price put right end the same as books where it was right from the start. A new test types random months both ways and compares them.
- **Later costs of bought charcoal** can be corrected and cancelled.
- **Numbers.** Arabic digits can be typed. "12,50" is refused instead of read as 1,250.
- **Checks T24 and T26**: containers without an invoice equal account 1420, and the balance sheet balances. T27 covers workers too.

Found by the review of the last step and fixed:

- A second correction of a closed month counted as this month's own work, and moved the day the wood came.
- Correcting the price of empty bags made a profit or a loss out of nothing.
- A corrected cost was charged to the month of the delivery and not of the sale.
- Wood or charcoal found by a count kept a wrong price after it was corrected.
- A run opened again after its bags were counted moved the profit of the wrong month, and forgot its empty bags.
- Correcting a sale of raw charcoal cut the dust a second time.
- Prices with three decimals were rounded to two.
- Books of the old version: charcoal paid at once could not be corrected, and a document reversed in Settings never gave its cash back.
- Sorting could be typed in a closed month, or before its charcoal was made.
- A load could not be cancelled when its line had wages in a closed month.
- Dust sales had no Correct or Cancel.

---

## 2026-12-27 — sorting, sales by the kilo, empty bags, corrections

- **Sorting.** Raw bags go in, and lump charcoal, coarse, chips and dust come out by the scale. The cost is shared by kilograms × the relative value of each grade (Settings). A gap above 5% from the expected weight warns. The sorting wages of a day belong to the orders of that day.
- **Sorted charcoal is held and sold by the kilo.** A sale takes bags × their average weight and a price per kilo, with up to five decimals. It has a channel (shop, local market, export), its own costs, and the empty bags it used. The list shows the profit of every invoice.
- **Empty bags are a stock of their own** (account 1410), at average cost: bought, counted, and used at a kiln, a sale or a container. Empty bags that the old version kept as charcoal can be moved there.
- **Containers take sorted charcoal only,** by grade. Nothing more is cut as dust.
- **Correct or cancel any document** from its own list: deliveries, purchases, sales, receipts, payments, expenses, run costs, wages paid, the owner's money. The old one is taken back and the new one stands in its place. A corrected wood price follows the wood into the kilns, the charcoal in stock and the charcoal already sold.
- **Closed months never move.** A correction of a closed month is posted in the oldest open month and shown apart, so it does not change the markup of that month.
- **A mistake on a kiln can be put right.** A wrong load can be cancelled, the date of a step can be fixed, and a finished run can be opened again even while its kiln burns the next load.
- **Count charcoal** by grade. Typing a count again first undoes the one before it, for wood too.
- **Checks T25 and T27**: empty bags equal account 1410, and every statement equals its account. T23 also checks the hand-over price and cost of every run.

Found by the reviews of the first days and fixed:

- Typing a wood count again made a profit or a loss that never happened.
- A kiln run could close before a day whose wages it holds, and a day of a closed month could not be corrected.
- The wages of a line went to the wrong place when they were typed before the kiln was started.
- A comma in an amount ("1,000") was refused, or read as 1.
- A second click on Save posted a document twice in some forms.
- A payment to a supplier for a kiln cost went to the first supplier of the list.
- After a restore, the numbers of new documents could repeat old ones.

---

## 2026-12-27 — kilns, overhead, Factory and Trading

- **Several species in one kiln.** Each keeps the cost of its own wood. Other costs and the bags are shared by tons, and each species gets its own lot.
- **Start a whole line** in one step. Each kiln shows its step (loading, in progress, cooling, unloading) and how long it has been in it.
- **Average bag weight** measured at packing decides tons and yield. Stock is still found by the listed bag size.
- **Factory overhead** per ton of wood is charged to each run when it finishes, from a dated rate. Settings has a small form to work out the first rate.
- **Factory and Trading profit.** Finished charcoal is handed over at the market price of that day. Reports shows both centers, Admin, the profit on charcoal not sold yet, and the company. Nothing of this is posted.
- **Cost of a run, line by line**: wood, unloading, wages, bought costs, overhead, the cost after the wood count, and the figure worked out by hand.
- **Reopen a finished run** from the Chambers page. Its lots are kept as cancelled.
- **Missing and found bags** are a Trading cost (5700), no longer a Factory expense.
- **Check T23**: Factory + Trading − Admin − profit on unsold charcoal = company. T21 also covers open kilns and containers.
- A new test types random months in a random order and checks every figure after each document.
- Fixed: a sale that needed part of a bag left over by a container was refused with a database error.

---

## 2026-12-27 — wallets, wood and labor

- **Four cash boxes.** The vault, two banks and the shop box. Every payment, receipt, opening and count can use any of them. An unknown one is refused.
- **Owner took / Owner put in** on Treasury. It moves cash against the owner's accounts (3100, 3000) and never touches profit.
- **Truck unloading is part of the wood cost.** Paid from a cash box, or owed to the wood supplier. Every wood lot now carries its value in piastres, so using the last of a lot empties it exactly.
- **Count a wood pile** at the end of the day. Missing wood leaves the oldest cut first and is a Factory cost of that month (4150). Found wood enters at the cost of the last delivery. The screen shows what the runs since the last count really cost per bag, and warns above 5%.
- **Wages reach the work that was done.** A day can be charged to a kiln run, a line, a container, sorting or general work, and split over several. Wages of a closed run stay with it. Later pay changes go to Factory expense.
- **Night pay, advances and worker editing.** A new rate counts from the next day typed. Days already typed keep their pay.
- **"Buy bags" is now "Buy charcoal",** because it always added full bags of charcoal to stock.
- **Check T22**: every wage is charged once, to the work it belongs to.
- Fixed: the demo showed dates without a year and an empty labor sheet.

---

## 2026-12-27 — foundation for the full ERP

- **Home shows real profit.** Net now subtracts the cost of the charcoal sold. It equals the net on Reports. Before, Home showed revenue minus period costs only.
- **Company profit from the ledger** (`company-pnl.ts`). Stock is held at real cost, so an internal Factory-to-Trading price can never move company profit.
- **Monthly markup rule** (`monthlyMarkup`): profit after estimated income tax divided by cost. Under 10% alerts, 20% is the target, above 30% asks for a data check. Not on a screen yet.
- **Accounts** (migration `0016`): 20 new accounts, one reporting class per account, and a cost center (Factory, Trading, Admin). The Admin expense category now posts to 5600 instead of 5200. Past journals do not change.
- **Months after 2026** are created on first use, so they can be closed.
- **Backup version 3** also holds wood species, grades, expense categories, kilns and month locks. Version 2 files still restore. A file from a newer program is refused.
- **Checks T19 to T21** compare profit, cash and stock on screen with the ledger.
- **No outside script.** The pages no longer load `grok.com/grok-app-builder/extensions.js`. It was on by default.
- Fixed: demo reset and demo zero called functions that were never imported.

Found by the design review and fixed the same day:

- **A reopened kiln can be closed again,** and an unshipped container can be shipped again (migration `0017`). Before, the second close or ship was refused and the cost stayed in work in progress.
- **Real books start empty.** The March 2026 demo used to load into any empty data folder, including on the factory PC. It now loads only with `PLANT_DEMO=1`.
- **Demo mode has its own scans folder.** "Zero all books" in demo mode deleted the real scanned export papers.
- **Backup files name their own tables,** so they still restore after an update adds a table. A restore keeps list entries the file does not know, and frees kilns that have no open run.
- **A date before the first month is refused.** A mistyped year used to open a new year that no monthly report shows.
- **A refused second copy of the program leaves the lock file alone.**

Known fault, fixed with the corrections above: reversing a sale, delivery or payment in Settings corrected the ledger but not the stock, the cash screen or the document. T20 and T21 now show it.

---

## 2026-09-14 — desktop package (PlantLedger.exe)

Windows factory PC: double-click **PlantLedger.exe**. Books stay in `%AppData%\PlantLedger` (or `.\data` when `portable.lock` sits next to the exe). Replacing the exe does not wipe lots or cut dates. Local API is 127.0.0.1 only; a second instance focuses the first window.

See [DESKTOP_README.md](DESKTOP_README.md). Posting math unchanged.

---

## 2026-09-13 — wood cut-date FIFO

Wood lots store how old the **patch** was at receipt (Now / days / weeks / months). Kiln issue takes **oldest cut first**, not the earliest supplier invoice.

- `cut_date` is computed and frozen on the lot. Current age = today − cut date.
- One delivery can split into several patches (e.g. 8 t now + 12 t aged 6 months).
- Existing lots: cut date = receipt date, flagged assumed.
- Costing unchanged (FIFO layer cost on the same lots).

---

## 2026-09-13 — docs pass

Full plant-PC README plus `DOCS.md` (journals, dust cut, container lifecycle, March pin, T1–T17). No posting-math change.

---

## 2026-09-11 — v10 dust cut from bags, container files, unship/delete

Dust is a **cut of the bags leaving the yard**, not extra bags on top. Mass is conserved: good kg + dust kg = yard kg.

### Dust percent
- Settings **Dust percent of bags** default **15**. `15` means 15%. Range 0–20 typical; 0 books no dust.
- Sale: user types **bags taken from the yard**. Invoice quantity = good bags. 1000 × 10 kg at 15% → invoice 850, dust 1,500 kg, yard −10,000 kg.
- Export pack lines are **good** kg in the container. Yard pull = good / (1 − p), millibags so kg = bags × weight. 4 × 5 kg from 20 kg source at 15% → yard **1.176 bags / 23.520 kg**, dust **3.520 kg**.
- Cost: FIFO consumes yard bags. Sale/export COGS = cost of good bags; remainder on the dust lot. `goodCogs + dustValue = consumed`.
- Dust lots keep the **source bag weight**. Dust page shows **kg** first (bag count secondary). Selling dust does not create more dust.
- March demo sale of 100 × 20 kg at 15%: invoice **85 × 250 = 21,250.00**, paid 15,000.00, remaining **6,250.00**. Sale COGS **13,033.33**, dust **2,300.00**, charcoal book **9,966.67**, bags 50 yard + 15 dust. View B net **8,216.67**.
- Live persist that already ran the old March demo migrates `sift_per_10` 1.80 → **18%**. Fresh books stay 15.

### Container document
- Preparing: lines, costs, files. Inventory untouched until Ship.
- Shipped: Admin may edit header (container no, booking, ports, BL, customer, notes). Pack lines stay frozen.
- Unship (Admin, no payments): reverse FIFO + unused dust + product journals, status back to Preparing. Port costs stay unless also reversed.
- Delete: Preparing hard-deletes. Shipped → Void (idempotent). Packed charcoal returns. Dust from that ship is removed if unused. Blocked if the export invoice has payments unless Admin confirms write-off. Optional “also reverse port costs.”
- Files tray: Commercial invoice, Packing list, Shipping request, Bill of lading, Other. PDF/JPG/PNG/WebP, max 15 MB, no `.exe`. Stored under `Data/container-files/{id}/` (not in JSON backup). Deleted with the container.

### Tests
- `pack-math.test.ts`: 1000×10 → 850 / 1,500 kg; 100×20 → 85 / 300 kg; 4×5 pull 23.520 kg; 10×5 still legal; rate 0; delete shipped returns stock; Preparing delete is a no-op on inventory; files upload/list/delete/void.
- T1–T17 green at the new 15% pins. P0 pack-by-kg even-divide throw stays gone.

### Leftover
- Desktop / Electron bind not started. Do not reseed March after Zero all books.

---

## 2026-09-11 — v9 pack by kilograms (P0)

Export pack fills small SKUs **from yard bags by weight**. 10 × 5 kg = 50 kg = 2.5 × 20 kg bags. That is legal. The even-divide throw is gone.

### Store rule
- `charcoal_lots.bags_original` / `bags_remaining` are `numeric(18,3)`.
- kg on hand = bags × bag weight.
- FIFO consumes millibags derived from net kg: `yardBags3 = (netKg × 1000) / sourceKg`.
- 10 × 20 kg yard, pack 10 × 5 kg → remaining **7.5 bags / 150 kg**.

### Module
- `src/lib/plant/pack-math.ts` — `planPack()` is the only net-kg / yard-bags / dust calculator. Preview and `shipContainer` both call it.
- Error codes: `INSUFFICIENT_BAGS`, `INVALID_QTY`, `INVALID_SOURCE_KG`, `NO_LOADS`. Never `PACK_DIVIDE`.
- Export UI hint uses `planPack` (no second even-divide memo). Ship is disabled only when yard is short.

### Migration
- `0009_pack_kg.sql` — fractional bags on lots, shipment loads, consumed lines, and auto-sift yard bags.

### Tests
- `pack-math.test.ts`: 10×5 → 2.5 does not throw; 4×5 → 1; 400×5 → 100 / dust 18; 400×5+50×20 = 3000 kg; 10×3 → 1.5; empty / qty 0 / source 0; sift 10@1.8=2, 100@1.8=18, rate 0=0.
- Posting: 10×5 from 10×20 → 7.5 bags / 150 kg; 4×5 from 1×20 → yard 0; 10×5 from 1×20 → `INSUFFICIENT_BAGS`; mixed 2×5+1×10 consume 1 bag; journals balance; dust sale does not sift again.
- T1–T17 still green. View B net after auto-sift remains **12,005.65** (sale COGS 12,994.35).

### Also this pass
- Chambers: Line 1 and Line 2 same paper; title **Chamber n** full and centered; one centered Start / Open; no maintenance button.
- Bags-on-hand queries no longer `::int` (would have truncated 7.5 → 7).
- `posting-ops.ts` restored (labor / payroll / expenses / legacy shipment) and re-wired through `planPack`.

### Leftover risks
- Desktop / Electron bind and tray (P7) not started. Persistence path and signup lock already exist.
- Live persist books that predate `0009` need a restart so the glob applies the alter.
- Fractional bags show as 7.5; labor recount (`postAdjustment`) is still whole bags.
- Do not reseed March after Zero all books.

---

## 2026-09-11 — v8 export customer, chamber color, zero books

- Export container form lists every customer and has **New customer** (name, phone, type default Export) so a container can be saved without leaving the page. Confirm stays disabled until a real customer is selected.
- Chambers Line 2 uses the same paper as Line 1 (moss tint removed). Two groups of four kilns stay.
- Settings **Zero all books** (Admin) deletes movements and on-hand, keeps catalogs, staff, workers, suppliers, customers, company name. `demo_seeded` stays true so March numbers do not reload. Load-demo remains only when `PLANT_DEMO=1`.

---

## 2026-09-11 — v7 automatic dust-on-sale and export containers

### Automatic sift
- Manual Sift document is gone. Every local sale or export pack that takes yard bags also books dust.
- `dust_Q = round_half_away(Q × sift_per_10 / 10)` (default 1.80; Settings, Admin; 0 allowed).
- `cost_each = consumed_value / (Q + dust_Q)` at 6 d.p. Remainder piastres on the Dust lot so FIFO consumed value = sale/export COGS + dust value.
- Dust is grade `fines` / Small / dust (10 kg). Selling dust does not generate more dust.
- New **Dust** page under Charcoal bags: on-hand bags/kg, selling price, dust sales only. Supervisor sees counts, not cost.
- Charcoal bags footnote: “Dust is booked automatically at {rate} per 10 bags sold or packed.”
- Demo sale of 100 × 20 kg: dust +18, sale COGS 12,994.35, dust value 2,338.98, charcoal book 10,005.65, bags 50 yard + 18 dust. View B net 12,005.65. Wood + batch still equal the lot before the sale.

### Export containers
- Container is the document: Preparing | Shipped. Pack lines in 3/5/10/20 kg (or custom) filled from yard bags by weight.
- Example: 400 × 5 kg + 50 × 20 kg = 3,000 kg → 150 × 20 kg yard + auto-sift dust.
- Costs (Labor, THC, Permit, Local shipping, Broker, Other) post to WIP; on ship they move to COGS with product FIFO in the ship month.
- Revenue posts when the export invoice is issued. Payments follow v6 remaining / OVERPAY.
- Print packing list + commercial invoice (Total due / Amount paid / Balance due). Never “Revenue” on the PDF. Margin Admin-only on screen.
- Supervisor packs counts and labor notes only.

### Migration
- `0008_auto_sift_export.sql` — `sift_per_10`, pack sizes, container status/seal/ship date, pack lines, container costs, export payments, auto_sift_events.

---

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
