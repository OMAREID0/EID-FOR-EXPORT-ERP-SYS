# What the documents do in the books

Money is held in whole piastres. Rounding goes away from zero at the half. Weights are typed in kilograms and held in tons with four decimals. Codes in this file are the accounts of the ledger.

## Accounts

| Code | Account | Code | Account |
|---|---|---|---|
| 1100 | Vault | 4000 | Sales |
| 1110, 1120 | The two banks | 4100 | Charcoal sold, at its cost |
| 1130 | Shop box | 4150 | Wood count differences |
| 1200 | Customers | 4160 | Overhead charged to the kilns |
| 1300 | Wood | 4200 | Exchange differences |
| 1350 | Kilns that are not finished | 4300 | Export rebates |
| 1400 | Charcoal | 5100 | Wages that are not of one kiln |
| 1410 | Empty bags | 5200 | Factory expenses |
| 1420 | Containers without an invoice | 5300 | Costs of containers |
| 1500, 1590 | Assets, and what they lost | 5400 | Bank fees |
| 2100 | Suppliers | 5500, 5510 | Monthly part of the assets: factory, trading |
| 2200 | Workers | 5600, 5610 | Office, manager salaries |
| 2300 | Income tax | 5700 | Charcoal count differences |
| 3000, 3100, 3900 | Owner put in, owner took, opening balances | 5710 | Selling costs |
| 5900 | Income tax | 5720 | Cash count differences |

## Documents

| Document | Debit | Credit |
|---|---|---|
| Wood comes, with its unloading | 1300 | supplier or cash |
| Kiln is loaded | 1350 | 1300, the oldest wood first |
| Cost of a kiln run | 1350 | cash or supplier |
| A day's work | 1350 for kilns, 1400 for sorting, 1420 for a container, 5100 for the yard | 2200 |
| Wages paid | 2200 | cash |
| Kiln is finished | 1400 | 1350, with the overhead (4160) and the empty bags (1410) |
| Charcoal is bought | 1400 | supplier or cash |
| Sorting | inside 1400 | |
| Sale | 1200 or cash; 4100 | 4000; 1400 |
| Cost of a sale, and its empty bags | 5710 | cash or supplier; 1410 |
| Container is shipped, or has a cost | 1420 | 1400, cash or supplier |
| Export invoice | 1200; 4100 and 5300 | 4000; 1420 |
| Export payment | cash | 1200, the difference in 4200 |
| Rebate arrives | cash | 4300 |
| Monthly part of the assets | 5500 or 5510 | 1590 |
| Cash that is missing at the end of a month | 5720 | cash |
| Income tax of a month, and of its rebates | 5900, 4300 | 2300 |

An entry is never changed or deleted. A second click on Save gives back the first document.

## Cost of a bag

```
cost of a run = wood + wages + its other costs + overhead per ton of wood
cost of a bag = cost of the run ÷ bags
```

- **Wood.** The oldest wood burns first. A count at the end of the month finds what is missing or too much, and the pile keeps its price per ton. Found wood costs like the last truck, or like the piles of the first day when there was no truck yet.
- **Wages.** The pay of a man is split equally over the jobs of his day. A line of kilns is split again over its runs that were open that day. A wage typed after its kiln was finished goes to factory expense.
- **Overhead.** A rate per ton of wood, typed in Settings with its day. It is charged to the runs and taken off again in 4160, so the company is charged only what it really spent. A rate that is too high is profit that is not there until the bags are sold, so the list for closing a month compares the two and gives the rate that fits the last three months.
- **Yield** is the weight of the charcoal ÷ the weight of the wood. Outside the usual range, the program warns.
- **Two woods in one kiln.** The bags are shared by the tons of each wood, and each keeps the cost of its own wood. Nobody knows which wood gave which bags, so such a kiln is left out of the report of yields.
- **A kiln that burned to ash.** The program finishes no run with 0 bags. Finish it with 1 bag of a size that is never used, and count that size as 0. The whole cost of the run is then missing at the count, so it is a cost of that month.

## Factory and trading

The kilns hand every bag to the store at the market price of that day. The factory earns the difference between that price and its cost, and the trading earns the difference between the sale and that price. The hand-over is not a sale: the ledger and the profit of the company do not see it.

## Sorting

Raw bags go in. Lump charcoal, coarse, chips and dust come out by the scale. The cost of what went in, and the wages of sorting, are shared by

```
kilograms of the grade × relative value of the grade
```

The relative values are in Settings. They only share a cost, and a sale at any price may follow. Sorted charcoal is held and sold by the kilo.

## Dust in a sale of raw bags

Raw bags lose dust when they leave the yard. The percent in Settings is the part of the bags that goes to dust: with 15%, of 100 bags the customer gets and pays 85, and 15 go to the dust pile with their cost. On the first day of the books it becomes 0, because the factory sorts its charcoal now. Sorted charcoal and containers never lose dust.

## Containers

Everything a container costs waits in 1420 until its invoice, so the profit falls in the month of the invoice. A bill that comes after the invoice counts in its own month. The invoice is in USD, EUR or EGP at the rate of its day. The customer pays in the same money, and the owner types the EGP that arrived. The difference is an exchange profit or loss. Money before the invoice is an advance. A receipt on the account of an export customer is refused when it is more than his other debts, or his dollars would stay open. Dollars that he owed on the first day have no container. When the bank pays more EGP for them than was typed then, he ticks on the Sales page that all of it is for the old debt, and the rest is exchange profit (4200). Without the tick it is refused, because money of a container that is typed there would turn into profit. All of it together can be as much as the old debt, no more. When an earlier receipt is corrected, the last one is corrected too, or its exchange profit stays as it was.

A container that was taken back and shipped again gets a new invoice with the number of the old one.

## A debt that nobody pays

The button on the card of a customer writes two papers on one day: the money comes into the vault, and leaves it again as the expense "Debt that nobody will pay" in 5600. An open container is paid at the rate of its invoice, so no exchange difference comes out of it. Taking the papers back brings the debt back. Money in advance for a supplier who never brings his goods is typed as that expense on his account.

## Corrections

**Correct** takes the document back in full and posts a new one in its place. The new one keeps the number, the day and the notebook page. A price that was put right follows the goods: from the wood into the kilns, the store, sorting, sales, containers and counts, each in its own month.

**A count stands.** It says what was there on the evening of its day. When something from before it is put right, cancelled or typed late, the books held more or less on that evening than they said. The first count since then takes the whole difference: it missed or found that much more or less, in its own month. The stock of today and the counts after it stay as they are. It is the same for wood, charcoal and empty bags, and for what came, was loaded, sorted or sold.

**Example.** Three trucks of 10 tons are in the books, and one of them was typed twice. 16 tons were burned, and he counted 4. The books held 14, so the count missed 10. He cancels the truck that never came: the count missed nothing now, and 4 tons are on the pile.

Something that was used before a count and is typed after it can be posted, also when nothing is left. The count missed it, so it gives it back.

Rarely the stock of today is too small for the difference. The count does not fit the books any more then. Home, the page of the day and the list for closing the month ask to count again.

**What was used stays used.** A kiln keeps the trucks that it took its wood from, also when an older truck is typed late. When a truck brought less, came later or was another kind, the kiln gets the rest from the next truck, or a count since then has found it. Only when neither can give it is the correction refused. Bags of charcoal that were sold or sorted stay with their own purchase, so fewer bags than that, another kind, or a later day is refused. The refusal names the price that gives the right cost on the number that was typed. Empty bags have one average price: a document typed late pays the average of its own day, and the ones after it are priced again.

**A load that is put right keeps its run:** the number, the steps, the wages and the costs. A finished run is opened again first. In a closed month a load, a finished run, a sorting order, a container that left and its empty bags also keep their day. Do not cancel one and type it again in the next month, because it would come after the counts then.

A document of a closed month is taken back and posted again on the first day of the oldest open month. Its profit is shown apart as a correction, with its tax, and does not change the markup of that month. The markup of three months and of the year has it.

## Closing a month

Months close in order, and a closed month is never opened again. First a list names what may be missing: days, wages, costs that came in both months before, kilns that are full for more than 45 days, containers that hold costs and did not leave, containers without an invoice or without their costs, debts and advances older than 90 days, counts of cash, wood and charcoal, rates and assets. The month can be closed without them, with a reason. In the first two months there is nothing to compare the usual costs with, so the list asks him to look for them himself. The close takes the monthly part of the assets, the cash that is missing and the income tax:

```
income tax = percent × profit since 1 January − percent × profit of the months before
markup     = profit after income tax ÷ costs of the month
```

The costs of the month are the charcoal that was sold and the expenses. The income tax is not one of them. The tax gives back after a losing month and is never below zero for the year. It is an estimate for the owner. The accountant decides the real one, and what is paid to the tax office comes off the estimate. When the percent is typed or changed later, the difference for the months before stands with the corrections.

The real tax of a year is known with its last payment. That payment has a tick for it. What the estimate of that year was too high or too low goes to 5900 as a correction, and the estimate of this year stays as it is. The books must hold the year from its start, and its December must be closed.

While a month runs, its figures are what the close would give today: the assets cost it only the days that are gone.

**Cash.** What he counts in the evening is compared with the books at the end of that day, and most differences are lines that he forgot. What the last count of the month still misses or finds becomes a cost or a gain on its last day, in 5720: trading for the shop box, administration for the others. It is never more than the box holds. From then on that count stands, like one of wood: when a paper from before it is put right, the box keeps what was counted, and the first count since the day of that paper takes the difference, against 5720. Money that a closed month had as missing, and that a later count finds, is no gain. It stands with the corrections, also when he found its paper and typed it on a day of the open month. What was missing is remembered for all boxes together: a transfer that is typed late made one box too full and the other too empty, and nothing was lost. For the same reason a box that has as much too much as another one misses has found nothing.

**A mistake of an older count.** Ten tons that a count did not see in March are a cost of March. When a later month finds them, that gain is no work of that month: it stands with the corrections. The program remembers what the closed months missed until it is found. It is the same for charcoal and empty bags. What a count misses is always a cost of the month that misses it. What it finds, and no closed month had missed, is a gain. The page shows the percent without it too, because a pile that is counted too high makes a bad month look good. Every pile is looked at by itself for that, so extra wood of one kind does not hide missing wood of another, or missing charcoal. The cash boxes stay together. A machine that was sold for more than its value in the books is shown the same way.

**Rebates and corrections** are profit, but not of this month's work. They stand beside it with their own tax and outside its markup, or an old rebate would hide a month that lost money. For more than one month, the markup is all the profit of that time ÷ all its costs, with both of them in it.

**Example.** March: sales of 15,000. The charcoal in them cost 10,000. Diesel 1,000, and a sorting machine of 12,000 that lasts 12 months loses 1,000. Costs are 12,000 and the profit before tax is 3,000. With 20% tax, 600, the profit is 2,400. The markup is 2,400 ÷ 12,000 = 20%, which is the target.

## The first day

What the factory had is debited to its own account and credited to 3900, so it is never profit. Debts of the factory stand the other way round. Kilns that were full come with the wood and the money already in them, and are finished like every other run. The days before the first day are locked.

Until the month of the first day is closed, its money, debts, wood, charcoal and empty bags can be corrected, also after some of it was used. The difference follows the goods, like the price of a truck. Everything else on that page can be cancelled while nothing of it was used.

## The day page

The lines are posted in an order that works, whatever the order of the notebooks: wood and goods that came, counts that found more, loads, steps, wages, costs, kilns that were finished, kilns that were filled again, sorting, sales, containers, money, and the other counts. The cash boxes are looked at once, at the end. When one line is refused, nothing of the day is posted.

## Checks

| Check | What must be true |
|---|---|
| T1, T2 | Wood and charcoal are never below zero |
| T3 | One open run in each kiln |
| T8, T22 | The pay of a day is its rate, bonus and deduction, and is charged once |
| T9 | Every entry is balanced |
| T12 to T15 | Wood, cost, tons and yield of each run |
| T18 | What came out of sorting is what went in |
| T19 | The profit is what the company gained |
| T20, T21, T24, T25, T28 | Cash, wood, charcoal, kilns, containers, empty bags and assets match the ledger |
| T23 | Factory and trading together are the company |
| T26 | The balance sheet is balanced |
| T27 | The statements of suppliers, customers and workers match the ledger |

`random-books.test.ts` types random months in two ways, once right from the start and once wrong and then corrected, and both must end the same. `cash-stands.test.ts` closes random months, puts their papers right later, and checks every cash box on every day against plain arithmetic.
