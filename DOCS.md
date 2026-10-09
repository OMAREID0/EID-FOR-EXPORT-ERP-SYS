# eid erp — posting, math, and operations

Companion to [README.md](README.md). This file is the plant-PC accounting handbook: what posts, how dust is cut, how a container lives, and the March pin.

Currency is **EGP**. Money is integer piastres. Rounding is **midpoint away from zero**. The only costing method is **FIFO**.

---

## 1. What posts, and when

| Action | Inventory | Money |
|---|---|---|
| Wood delivery | + wood lots | Dr 1300, Cr 1100/1110/2100 |
| Supplier payment | — | Dr 2100, Cr 1100/1110 |
| Chamber start | − wood FIFO, + WIP 1350 | Dr 1350, Cr 1300 |
| Running expense on a kiln | — | Dr 1350, Cr 1100/1110/2100 |
| Chamber finish | − WIP, + charcoal lot 1400 | Dr 1400, Cr 1350. `cost_per_bag` 6 d.p. |
| Local sale | − yard bags FIFO, + dust lot | Dr 1200 (+ wallet if paid), Cr 4000; Dr 4100 good COGS, Cr 1400 |
| Dust sale | − dust kg (bags of source weight) | Same shape as a sale. **No second sift** |
| Container cost while Preparing | — | Cash leaves at entry (Dr 1350). Costs sit in WIP until ship, which moves them to 5300 |
| Container ship | − yard kg FIFO, + dust | Product COGS + logistics in the **ship month** |
| Container invoice | — | Dr 1200, Cr 4000 (pack or per-ton) |
| Unship / void | + yard kg, − unused dust | Reverse product journals. Port costs optional |
| Labor pay | — | Dr 5100, Cr 1100/1110/2200 |
| Period expense | — | Dr 5200 or 5300, Cr wallet/AP. Credit needs a supplier |

Retries: unique `(source_type, source_id)` plus a client nonce. A second save of the same document returns the original id. It does not consume twice.

---

## 2. Dust cut (mass conserved)

Dust is a **percent of the bags that leave the yard**, not extra bags on top.

```
good kg + dust kg = yard kg
```

Settings field: `company_settings.sift_percent` (numeric 9,2). Default **15.00**. `0` books no dust. Typical 0–20.

### Local sale

User types **Q = bags taken from the yard**.

```
dust_bags = round_half_away(Q × percent / 100)     whole bags
good_bags = Q − dust_bags                          invoice quantity
dust_kg   = dust_bags × bag_weight
good_kg   = good_bags × bag_weight
yard_kg   = Q × bag_weight
```

Worked:

| Yard | % | Invoice (good) | Dust kg | Yard kg |
|---|---|---|---|---|
| 1000 × 10 kg | 15 | 850 | 1,500 | 10,000 |
| 100 × 20 kg | 15 | 85 | 300 | 2,000 |
| 100 × 20 kg | 0 | 100 | 0 | 2,000 |
| March demo 100 × 20 kg | 15 | 85 | 300 | 2,000 |

### Export pack

Pack lines are **good kilograms in the container**. The yard must give more than the packed kg so the dust can be cut.

```
good_kg     = Σ (pack_size_kg × bags)
yard_bags_3 = ceil-style millibags of  good_kg / (1 − p)  in 3 d.p.
yard_kg     = yard_bags_3 × source_kg / 1000
dust_kg     = yard_kg − good_kg
```

`planPack()` is the only calculator. Preview and `shipContainer` both call it.

Worked at 15%, source 20 kg:

| Pack | Good kg | Yard bags (3 d.p.) | Yard kg | Dust kg |
|---|---|---|---|---|
| 10 × 5 kg | 50 | 2.941 | 58.820 | 8.820 |
| 4 × 5 kg | 20 | 1.176 | 23.520 | 3.520 |
| 400 × 5 + 50 × 20 | 3,000 | 176.471 | 3,529.420 | 529.420 |
| 10 × 5 kg, rate 0 | 50 | 2.500 | 50.000 | 0 |

10 × 5 kg from a 20 kg yard bag is **legal**. There is no even-divide throw. If the yard does not have enough kg, the error is `INSUFFICIENT_BAGS`.

### Cost split

FIFO consumes the **yard** bags (physical millibags). Journal 4100 gets **good** COGS only.

```
cost_each  = consumed / yard_bags          (6 d.p.)
goodCogs   = round(good_bags × cost_each)
dustValue  = consumed − goodCogs           remainder piastres on the dust lot
```

Invariant: `goodCogs + dustValue = consumed`.

March demo (100 × 20 kg, cost/bag 153.333333):

| | EGP |
|---|---|
| FIFO consumed | 15,333.33 |
| Sale COGS (85 good) | 13,033.33 |
| Dust 15 bags | 2,300.00 |
| Remaining charcoal book (50 yard + 15 dust) | 9,966.67 |

Dust lots keep the **source bag weight**. Dust page shows **kg first**. Selling 100 kg of dust does not change the 10 kg (or 20 kg) yard catalog except the dust kg on hand.

---

## 3. Container lifecycle

```
Preparing ──ship──► Shipped ──delete──► Void
    │                   │
    │                   └──unship──► Preparing   (Admin, no payments)
    └──delete──► gone            (inventory never moved)
```

| | Preparing | Shipped | Void |
|---|---|---|---|
| Yard bags | untouched | consumed FIFO | returned |
| Dust | none | booked | unused dust lot removed |
| Product journals | none | posted in ship month | reversed |
| Port costs | rows only | posted (5300) | stay unless “also reverse” |
| Files | yes | yes | deleted from disk + rows |
| Header edit | anyone with export | Admin only | no |
| Pack lines | editable | frozen (unship first) | no |

**Invoice payments** block unship / void unless Admin confirms a write-off.

Files: `CommercialInvoice | PackingList | ShippingRequest | BillOfLading | Other`. MIME allow-list PDF/JPEG/PNG/WebP. Max 15 MB. Path `Data/container-files/{shipmentId}/{fileId}`.

---

## 4. FIFO

- Wood lots: oldest `received_at` first, tons 4 d.p.
- Charcoal lots: oldest first, bags **3 d.p. millibags**.
- kg on hand = `bags_remaining × bag_weight_kg`.
- Consume: `yardBags3 = (needKg × 1000) / sourceKg` integer millibags.
- Last consumed line takes leftover piastres so the lot value hits zero when bags hit zero.

Do not change FIFO order. Sale/export COGS may peel dust cost; the **physical take** is still the yard millibags.

---

## 5. Journals (shape)

Local sale, mixed pay, with dust:

```
Dr 1100/1110   amount paid
Dr 1200        remaining
   Cr 4000               invoice (good bags × price)
Dr 4100        goodCogs
   Cr 1400               consumed yard value
```

The dust lot is a **split of 1400**, not a second Cr. `sale_lines_consumed` stores the physical yard bags. Invoice quantity is the good bags.

Export ship (product):

```
Dr 4100        goodCogs of packed good kg
   Cr 1400               yard pull
(+ dust lot as above)
```

Export logistics on ship:

```
Dr 5300        sum of container costs
   Cr 1350/wallet/AP     as posted when the cost was saved
```

Sale payment after the document:

```
Dr 1100/1110   amount
   Cr 1200
```

Every journal: Σ Dr = Σ Cr.

---

## 6. View A vs View B

- **View A** (cash net) = cash in − cash out for the period. March pin **4,000.00**.
- **View B** (accounting net) = revenue − COGS − period costs, inventory-adjusted. March pin **8,216.67** after 15% dust.

Home always says: cash net is not accounting net. Supervisor does not see View B.

---

## 7. March 2026 demo path (fresh `makeDb`)

1. Opening vault 100,000.00.
2. Lemon 10.0000 t × 2,000.00 = 20,000.00. Pay 8,000.00. Supplier payable 12,000.00. Vault 92,000.00.
3. Start chamber, fuel 2,000 + covers 1,000. Vault 89,000.00. Batch cost 23,000.00.
4. Finish 150 × 20 kg. Output 3.0000 t. Yield 30%. `cost_per_bag` 153.333333.
5. Sale 100 yard bags × 250.00 at 15% dust:
   - Invoice 85 × 250 = 21,250.00
   - Paid 15,000.00 on 2026-03-10
   - Remaining 6,250.00
   - Vault 104,000.00
   - COGS 13,033.33 + dust 2,300.00 = FIFO 15,333.33
   - Bags left: 50 yard + 15 dust = 65
   - Charcoal book 9,966.67
   - View B 8,216.67

Live persist that already ran the **old** extra-bags demo migrates `sift_per_10` 1.80 → **18%**. Fresh books stay **15%**. Do not treat extra rows on a live plant PC as this pin. Do not reseed after Zero all books.

---

## 8. Zero all books

Admin only. Deletes movements, lots, journals, sales, shipments, files on disk. Keeps:

- wood types, grades, bag types
- staff logins, workers
- suppliers, customers
- company name / settings (including dust percent)
- `demo_seeded = true` so March does **not** come back

`PLANT_DEMO=1` is the only path that reloads the demo on empty books.

---

## 9. Tests that lock this

```
npm test
```

Includes:

- `decimal.test.ts` — cents, tons, 15% cut pins
- `pack-math.test.ts` — 1000×10, 100×20, 4×5 = 23.520 kg, rate 0, 10×5 legal, delete shipped returns stock, Preparing delete is a no-op, files upload/list/delete/void
- `invariants.test.ts` — T1–T17 on a fresh `makeDb` with migrations 0002–0010

---

## 10. Schema additions (v7–v10)

| File | What |
|---|---|
| `0008_auto_sift_export.sql` | auto-sift events, export shipments / loads / costs / payments |
| `0009_pack_kg.sql` | `charcoal_lots.bags_*` and related qty columns → `numeric(18,3)` |
| `0010_dust_cut_files.sql` | `sift_percent` default 15, `sales.yard_bags`, `export_shipments.voided_at`, `export_container_files` |

New `.sql` files are picked up by `import.meta.glob`. Restart the process after adding one.

---

## 11. What is frozen / leftover

Frozen unless a later spec says otherwise:

- FIFO order
- Journal balance
- Integer cents
- Email/password only
- No Ledgers screen
- No even-divide pack rule

Not started: desktop / Electron bind and tray. Persistence path and signup lock already exist.
