# On the factory PC

It needs a 64-bit Windows 10 or later. **Settings, System, About** of Windows says which one the PC has.

## The first start

1. Copy **PlantLedger.exe** to the desktop and double-click it. Nothing else has to be installed. The first start takes up to a minute.
2. Windows may warn, because the file has no paid certificate. Choose **More info**, then **Run anyway**.
3. The program asks for a password. Choose one, write it down and keep it safe. The user name is on the same page.
4. In **Settings** (الإعدادات), type the address, the tax number and the phones. They are printed on the export papers.
5. In **Settings**, choose the **Second folder** (المجلد الثاني) for the backups: a USB stick, or a folder that a cloud program copies.

**Books from the old program.** If you typed in the old one in a browser (`npm run start:plant`), its books are in the folder `Data` there. Before the first start, copy `Data\plant` and `Data\container-files` (the scanned papers) into `%AppData%\PlantLedger`. The program copies the old books, then brings them up to date.

## The first day

1. Add the workers on the **Labor** page (العمالة), and the prices in **Settings** (الإعدادات).
2. **Make a test.** Open **First day of the books** (بداية الدفاتر). Choose the day when an old kiln run began, type only some money in the vault, **Check** (راجع), then **Start the books** (ابدأ الدفاتر). Type two or three old runs from the notebooks with their own days, and compare the cost of a bag with your own numbers.
3. **Empty the books** (تفريغ الدفاتر) on the same page. The books are saved first. Names, prices, settings and the page you typed stay, and the numbers start at 1 again.
4. Choose the real first day, and type what the factory had that morning: money, debts, wood, full kilns, charcoal, empty bags, machines and cars. **Check**, then **Start the books**.

This page is there until the first month is closed. Until then something you forgot can be added, and a wrong amount, weight or price can be corrected (تصحيح) although some of it was used since.

**A container that was open on that day** has no line there. Add what was spent on it to the money of the vault, and its charcoal to the charcoal of the store. After the books are started, make it on the **Export** page (التصدير) and type its costs from the vault on that same day. The vault is right again, and so is the profit of the container.

## Every evening

Open the **Day page** (اليومية), type the notebooks, **Check the day** (مراجعة اليوم), then **Post the day** (ترحيل اليوم). All lines go into the books, or none does and the program says which line is wrong. A page that is not posted is kept. Mark a day without work with **No work on this day** (لا عمل في هذا اليوم).

A mistake can be put right any time, also after the wood was burned or the pile was counted. What you counted stays. A message says what that count missed or found now, and what it was before.

Rarely an old count does not fit the books any more. **Home** then says **Count again** (أعد جرد). Count that wood or those bags, and type the number on the day page of that evening.

On the evening of the last day of a month, count the wood, the charcoal, the cash boxes and the banks. If you type the counts later, choose the date of that last day in the form. Then open **Close the month** (إقفال الشهر). It lists what may be missing and shows the result.

## Where everything is

```
%AppData%\PlantLedger\
  plant\              the books
  container-files\    scanned papers
  backups\            one file for each day it was used
  before-upgrade\     the books before a new version opened them
  plant-damaged-...\  books that did not open, kept when a backup took their place
  logs\
```

In Settings, **Open data folder** goes there. To carry the books on a USB disk instead, put an empty text file named `portable.lock` beside the program. The books are then in the folder `data` next to it.

## Backups

The program saves a backup after every posted day, after a month is closed, and when it closes. It goes to `backups` and to the second folder, with the scanned papers. It keeps every file of the last 30 days, and after that the last one of each month. **Home** shows when the last one was made, in red when something is wrong.

To go back: Settings, choose a file, **Restore** (استرجاع). The list shows the last day in each file. The present books are saved first.

## After a power cut

Start the program again. What was posted is there, and so is the page you were typing, up to its last line or two. The start may take a minute longer than usual.

If the books do not open, because the disk is damaged for example, the program says so and offers the last backup. Choose **Try again** first. If it stays so, choose **Put the last backup back** (استرجاع آخر نسخة) and choose a password again. The damaged books are kept in a folder of their own.

## A new version

Close the program, and put the new **PlantLedger.exe** in place of the old one. The books stay where they are. Before a new version opens them the first time, it copies them to `before-upgrade` and keeps the last two copies.

If the new version is bad: close it, rename the folder `plant` to `plant-new`, copy the newest folder of `before-upgrade` in its place, name it `plant`, and use the old program again.

## A new PC

1. Start the program there and choose a password.
2. In Settings, choose the USB stick or the folder with the backups as the second folder.
3. The files on it are in the list now, the newest one on top, with the last day in each. **Restore** that one. The scanned papers come with it.

## A forgotten password

Close the program. In the folder `plant`, make an empty text file named `admin.secret`. The program asks for a new password when it opens.

## Building it

On a PC with Node 22: `npm install`, then `npm run desktop:build`. The file is `dist/desktop/PlantLedger.exe`. On Linux the same command works, but Windows does not show the icon on the file in some places.
