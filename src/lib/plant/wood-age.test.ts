import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { PlantError } from "./errors.ts";
import { consumeWoodFifo } from "./fifo.ts";
import { formatTons, parseCents, parseTons } from "./decimal.ts";
import {
  addMonthsIso,
  ageDaysNow,
  daysBetween,
  formatCalendarAge,
  normalizeCutAge,
} from "./wood-age.ts";
import type { Q } from "./posting-core.ts";

describe("normalizeCutAge", () => {
  it("NOW", () => {
    const n = normalizeCutAge({ receiptDate: "2026-09-13", unit: "NOW", value: 0 });
    assert.equal(n.cutDate, "2026-09-13");
    assert.equal(n.ageDaysAtReceipt, 0);
    assert.equal(n.coercedToNow, false);
  });
  it("10 DAYS", () => {
    const n = normalizeCutAge({ receiptDate: "2026-09-13", unit: "DAYS", value: 10 });
    assert.equal(n.cutDate, "2026-09-03");
    assert.equal(n.ageDaysAtReceipt, 10);
  });
  it("2 WEEKS", () => {
    const n = normalizeCutAge({ receiptDate: "2026-09-13", unit: "WEEKS", value: 2 });
    assert.equal(n.cutDate, "2026-08-30");
    assert.equal(n.ageDaysAtReceipt, 14);
  });
  it("3 MONTHS", () => {
    const n = normalizeCutAge({ receiptDate: "2026-09-13", unit: "MONTHS", value: 3 });
    assert.equal(n.cutDate, "2026-06-13");
    assert.equal(n.ageDaysAtReceipt, daysBetween("2026-06-13", "2026-09-13"));
  });
  it("month clamp Mar 31 minus 1", () => {
    const n = normalizeCutAge({ receiptDate: "2026-03-31", unit: "MONTHS", value: 1 });
    assert.equal(n.cutDate, "2026-02-28");
    assert.equal(addMonthsIso("2024-03-31", -1), "2024-02-29");
    assert.equal(addMonthsIso("2026-01-31", -1), "2025-12-31");
    assert.equal(addMonthsIso("0000-03-31", -3), "-0001-12-31");
  });
  it("coerce zero weeks to NOW", () => {
    const n = normalizeCutAge({ receiptDate: "2026-09-13", unit: "WEEKS", value: 0 });
    assert.equal(n.unit, "NOW");
    assert.equal(n.cutDate, "2026-09-13");
    assert.equal(n.coercedToNow, true);
  });
  it("reject negative", () => {
    assert.throws(
      () => normalizeCutAge({ receiptDate: "2026-09-13", unit: "DAYS", value: -2 }),
      (e: unknown) => e instanceof PlantError && e.code === "INVALID_AGE",
    );
  });
  it("reject > 10 years", () => {
    assert.throws(
      () => normalizeCutAge({ receiptDate: "2026-09-13", unit: "MONTHS", value: 121 }),
      (e: unknown) => e instanceof PlantError && e.code === "AGE_TOO_OLD",
    );
  });
  it("admin override allows old cut", () => {
    const n = normalizeCutAge({
      receiptDate: "2026-09-13",
      unit: "MONTHS",
      value: 121,
      adminOverride: true,
    });
    assert.ok(n.cutDate < "2016-09-13");
  });
  it("current age after 20 days", () => {
    const n = normalizeCutAge({ receiptDate: "2026-09-13", unit: "DAYS", value: 10 });
    assert.equal(ageDaysNow(n.cutDate, "2026-10-03"), 10 + 20);
  });
  it("calendar display", () => {
    assert.equal(formatCalendarAge("2026-09-13", "2026-09-13"), "0 days");
    assert.match(formatCalendarAge("2026-06-13", "2026-09-13"), /3 months/);
  });
});

describe("oldest cut allocator", () => {
  it("takes Jun before Aug/Sep", () => {
    const { takes } = consumeWoodFifo(
      [
        {
          id: 3,
          tonsRemaining: parseTons("4.0000"),
          unitCostCents: parseCents("2000.00"),
          docDate: "2026-09-13",
          cutDate: "2026-09-13",
        },
        {
          id: 1,
          tonsRemaining: parseTons("6.0000"),
          unitCostCents: parseCents("1900.00"),
          docDate: "2026-09-13",
          cutDate: "2026-06-13",
        },
        {
          id: 2,
          tonsRemaining: parseTons("5.0000"),
          unitCostCents: parseCents("1950.00"),
          docDate: "2026-09-01",
          cutDate: "2026-08-01",
        },
      ],
      parseTons("2.0000"),
    );
    assert.equal(takes[0]?.lotId, 1);
    assert.equal(takes[0]?.cutDate, "2026-06-13");
  });
  it("split issue 6+4", () => {
    const lots = [
      {
        id: 1,
        tonsRemaining: parseTons("6.0000"),
        unitCostCents: parseCents("2000.00"),
        docDate: "2026-09-13",
        cutDate: "2026-06-01",
      },
      {
        id: 2,
        tonsRemaining: parseTons("8.0000"),
        unitCostCents: parseCents("2100.00"),
        docDate: "2026-09-13",
        cutDate: "2026-08-01",
      },
    ];
    const { takes } = consumeWoodFifo(lots, parseTons("10.0000"));
    assert.equal(takes.length, 2);
    assert.equal(takes[0]?.lotId, 1);
    assert.equal(takes[0]?.takeTons, parseTons("6.0000"));
    assert.equal(takes[1]?.lotId, 2);
    assert.equal(takes[1]?.takeTons, parseTons("4.0000"));
  });
  it("return restores the same lot snap", () => {
    const lots = [
      {
        id: 7,
        tonsRemaining: parseTons("5.0000"),
        unitCostCents: parseCents("2000.00"),
        docDate: "2026-09-13",
        cutDate: "2026-06-01",
      },
    ];
    const { takes } = consumeWoodFifo(lots, parseTons("2.0000"));
    assert.equal(lots[0]?.tonsRemaining, parseTons("3.0000"));
    lots[0]!.tonsRemaining += takes[0]!.takeTons;
    assert.equal(lots[0]?.id, 7);
    assert.equal(lots[0]?.tonsRemaining, parseTons("5.0000"));
  });
});

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

async function makeDb() {
  const pg = new PGlite();
  await pg.waitReady;
  for (const f of [
    "0002_plant_schema.sql",
    "0003_plant_lookups.sql",
    "0004_erp_units_categories.sql",
    "0005_staff_wood_bag_purchases.sql",
    "0006_v3_persist_rbac.sql",
    "0007_sale_payments_sift.sql",
    "0008_auto_sift_export.sql",
    "0009_pack_kg.sql",
    "0010_dust_cut_files.sql",
    "0011_wood_cut_age.sql",
    "0012_lot_value.sql",
    "0013_visibility.sql",
    "0014_fiscal_periods.sql",
    "0015_journal_immutability.sql",
    "0016_foundation.sql",
  ]) {
    await pg.exec(readFileSync(join(root, "migrations", f), "utf8"));
  }
  const q: Q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
    const r = await pg.query(text, params);
    return r.rows as T[];
  };
  return { pg, q };
}

describe("wood delivery lots", () => {
  it("split GRN 8 now + 12 of 6 months", async () => {
    const { q } = await makeDb();
    const { postWoodDelivery } = await import("./posting.ts");
    const sup = (await q<{ id: number }>(`insert into suppliers (name) values ('Age Co') returning id`))[0]!;
    const wt = (await q<{ id: number }>(`select id from wood_types where code='lemon'`))[0]!;
    const created = await postWoodDelivery(q, {
      docDate: "2026-09-13",
      supplierId: sup.id,
      woodTypeId: wt.id,
      weightTons: "20.0000",
      pricePerTon: "2000.00",
      notes: "",
      createdBy: "test",
      clientNonce: "age-split-1",
      patches: [
        { weightTons: "8.0000", ageUnit: "NOW", ageValue: 0 },
        { weightTons: "12.0000", ageUnit: "MONTHS", ageValue: 6 },
      ],
    });
    const lots = await q<{ cut_date: string; tons_original: string; age_assumed: boolean }>(
      `select cut_date::text as cut_date, tons_original::text as tons_original, age_assumed
         from wood_lots where delivery_id = $1 order by cut_date`,
      [created.id],
    );
    assert.equal(lots.length, 2);
    assert.equal(formatTons(parseTons(lots[0]!.tons_original)), "12.0000");
    assert.equal(lots[0]!.cut_date.slice(0, 10), "2026-03-13");
    assert.equal(formatTons(parseTons(lots[1]!.tons_original)), "8.0000");
    assert.equal(lots[1]!.cut_date.slice(0, 10), "2026-09-13");
    assert.equal(lots[0]!.age_assumed, false);
  });

  it("FIFO issue oldest cut first then split", async () => {
    const { q } = await makeDb();
    const { postWoodDelivery, startBatch } = await import("./posting.ts");
    const sup = (await q<{ id: number }>(`insert into suppliers (name) values ('Age Co') returning id`))[0]!;
    const wt = (await q<{ id: number }>(`select id from wood_types where code='casuarina'`))[0]!;
    await postWoodDelivery(q, {
      docDate: "2026-09-13",
      supplierId: sup.id,
      woodTypeId: wt.id,
      weightTons: "6.0000",
      pricePerTon: "2000.00",
      notes: "",
      createdBy: "test",
      clientNonce: "age-jun",
      ageUnit: "MONTHS",
      ageValue: 3,
    });
    await postWoodDelivery(q, {
      docDate: "2026-09-13",
      supplierId: sup.id,
      woodTypeId: wt.id,
      weightTons: "8.0000",
      pricePerTon: "2100.00",
      notes: "",
      createdBy: "test",
      clientNonce: "age-aug",
      ageUnit: "MONTHS",
      ageValue: 1,
    });
    const batch = await startBatch(q, {
      chamberId: 1,
      woodTypeId: wt.id,
      woodConsumedTons: "10.0000",
      startDocDate: "2026-09-13",
      createdBy: "test",
    });
    const layers = await q<{ wood_lot_id: number; take_tons: string; cut_date: string }>(
      `select w.wood_lot_id, w.take_tons::text as take_tons, l.cut_date::text as cut_date
         from batch_wood_layers w join wood_lots l on l.id = w.wood_lot_id
        where w.batch_id = $1 order by l.cut_date, w.id`,
      [batch.id],
    );
    assert.equal(layers.length, 2);
    assert.equal(formatTons(parseTons(layers[0]!.take_tons)), "6.0000");
    assert.equal(layers[0]!.cut_date.slice(0, 10), "2026-06-13");
    assert.equal(formatTons(parseTons(layers[1]!.take_tons)), "4.0000");
  });

  it("second issue of last ton fails INSUFFICIENT_WOOD", async () => {
    const { q } = await makeDb();
    const { postWoodDelivery, startBatch } = await import("./posting.ts");
    const sup = (await q<{ id: number }>(`insert into suppliers (name) values ('Age Co') returning id`))[0]!;
    const wt = (await q<{ id: number }>(`select id from wood_types where code='mango'`))[0]!;
    await postWoodDelivery(q, {
      docDate: "2026-09-13",
      supplierId: sup.id,
      woodTypeId: wt.id,
      weightTons: "1.0000",
      pricePerTon: "2000.00",
      notes: "",
      createdBy: "test",
      clientNonce: "age-last",
      ageUnit: "NOW",
      ageValue: 0,
    });
    await startBatch(q, {
      chamberId: 2,
      woodTypeId: wt.id,
      woodConsumedTons: "1.0000",
      startDocDate: "2026-09-13",
      createdBy: "test",
    });
    await assert.rejects(
      () =>
        startBatch(q, {
          chamberId: 3,
          woodTypeId: wt.id,
          woodConsumedTons: "1.0000",
          startDocDate: "2026-09-13",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_WOOD",
    );
  });

  it("assumed migration: omitted age → cut_date = receipt, age_assumed", async () => {
    const { q } = await makeDb();
    const { postWoodDelivery } = await import("./posting.ts");
    const sup = (await q<{ id: number }>(`insert into suppliers (name) values ('Legacy') returning id`))[0]!;
    const wt = (await q<{ id: number }>(`select id from wood_types limit 1`))[0]!;
    const created = await postWoodDelivery(q, {
      docDate: "2026-01-10",
      supplierId: sup.id,
      woodTypeId: wt.id,
      weightTons: "5.0000",
      pricePerTon: "2000.00",
      notes: "",
      createdBy: "test",
      clientNonce: "age-assumed",
    });
    const lot = (await q<{ cut_date: string; age_assumed: boolean; age_input_unit: string }>(
      `select cut_date::text as cut_date, age_assumed, age_input_unit
         from wood_lots where delivery_id = $1`,
      [created.id],
    ))[0]!;
    assert.equal(lot.cut_date.slice(0, 10), "2026-01-10");
    assert.equal(lot.age_assumed, true);
    assert.equal(lot.age_input_unit, "NOW");
  });
});
