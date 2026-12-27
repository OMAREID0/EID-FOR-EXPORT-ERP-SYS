import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { assertBooksSurviveBackup, makeTestDb } from "./test-db.ts";
import { cutDustFromYard, dustBagsCut, formatKg, parseKg } from "./decimal.ts";
import { PlantError } from "./errors.ts";
import { planContainer } from "./pack-math.ts";
import {
  type PackLineArg, type Q, createContainer, voidContainer, postCharcoalPurchase, previewContainerTake,
  unshipContainer, shipContainer,
} from "./posting.ts";
import { containerFilesRoot } from "./container-files.ts";

describe("dust cut from raw bags, until go-live", () => {
  it("1000 × 10 kg at 15% → good 850, dust 1,500 kg", () => {
    const c = cutDustFromYard({ yardBags: 1000, bagKg: parseKg("10"), percent: "15.00" });
    assert.equal(c.goodBags, 850);
    assert.equal(c.dustBags, 150);
    assert.equal(c.dustKgText, "1500.000");
    assert.equal(c.goodKgText, "8500.000");
    assert.equal(c.yardKgText, "10000.000");
  });

  it("rate 0 → no dust", () => {
    assert.equal(dustBagsCut(1000, "0"), 0);
  });
});

describe("what a container needs", () => {
  it("adds up bags, weight, and the kilograms of each grade", () => {
    const p = planContainer([
      { packSizeKg: "5", bags: 400, gradeId: 1 },
      { packSizeKg: "20", bags: 50, gradeId: 1 },
      { packSizeKg: "2.5", bags: 3, gradeId: 2 },
    ]);
    assert.equal(p.packBags, 453);
    assert.equal(formatKg(p.netKg), "3007.500");
    assert.deepEqual(p.byGrade.map((g) => [g.gradeId, formatKg(g.kg)]), [[1, "3000.000"], [2, "7.500"]]);
  });

  for (const [name, lines, code] of [
    ["no lines", [], "NO_LOADS"],
    ["no bags", [{ packSizeKg: "5", bags: 0, gradeId: 1 }], "INVALID_QTY"],
    ["part of a bag", [{ packSizeKg: "5", bags: 1.5, gradeId: 1 }], "INVALID_QTY"],
    ["no weight", [{ packSizeKg: "0", bags: 1, gradeId: 1 }], "INVALID_QTY"],
  ] as const) {
    it(`refuses ${name}`, () => {
      assert.throws(
        () => planContainer([...lines]),
        (e: unknown) => e instanceof PlantError && e.code === code,
      );
    });
  }
});

const makeDb = makeTestDb;

async function yardKg(q: Q) {
  const row = (
    await q<{ kg: string }>(
      `select coalesce(sum(l.bags_remaining * l.bag_weight_kg),0)::text as kg
         from charcoal_lots l
         join charcoal_grades g on g.id = l.grade_id
        where g.code <> 'fines'`,
    )
  )[0]!;
  return Number(row.kg);
}

async function dustKg(q: Q) {
  const row = (
    await q<{ kg: string }>(
      `select coalesce(sum(l.bags_remaining * l.bag_weight_kg),0)::text as kg
         from charcoal_lots l
         join charcoal_grades g on g.id = l.grade_id
        where g.code = 'fines'`,
    )
  )[0]!;
  return Number(row.kg);
}

async function setupParties(q: Q) {
  await q(`insert into suppliers (name) values ('S')`);
  await q(`insert into customers (name, customer_type) values ('E', 'Export')`);
  const sup = (await q<{ id: number }>(`select id from suppliers limit 1`))[0]!;
  const cust = (await q<{ id: number }>(`select id from customers limit 1`))[0]!;
  return { sup, cust };
}

const gradeId = async (q: Q, code: string) =>
  (await q<{ id: number }>(`select id from charcoal_grades where code = $1`, [code]))[0]!.id;

/** Sorted charcoal in the store, bought by the kilo. */
async function buySorted(q: Q, supplierId: number, code: string, kg: number, pricePerKg = "7.50") {
  await postCharcoalPurchase(q, {
    docDate: "2026-03-20", supplierId, gradeId: await gradeId(q, code), bagWeightKg: "1.000", bags: kg,
    pricePerBag: pricePerKg, paymentMethod: "CreditOnAccount", notes: "", createdBy: "test",
  });
}

async function newContainer(q: Q, customerId: number, containerNo: string, lines: PackLineArg[]) {
  const made = await createContainer(q, {
    customerId, docDate: "2026-03-22", containerNo, containerType: "20'", sealNo: "", booking: "", vesselBl: "",
    loadingPort: "", dischargePort: "", incoterm: "FOB", laborNotes: "", notes: "", lines, createdBy: "test",
  });
  return made.id;
}

const ship = (q: Q, shipmentId: number) => shipContainer(q, { shipmentId, shipDate: "2026-03-25", createdBy: "test" });

describe("a container takes sorted charcoal by the kilo", () => {
  it("takes lump charcoal unless a line names another grade, and cuts no dust", async () => {
    const { q } = await makeDb();
    const { sup, cust } = await setupParties(q);
    await buySorted(q, sup.id, "natural", 100, "10.00");
    await buySorted(q, sup.id, "natural", 100, "12.00");
    await buySorted(q, sup.id, "sinn", 30, "3.00");
    const sinn = await gradeId(q, "sinn");
    const lines = [
      { packSizeKg: "5.000", bags: 30 },
      { packSizeKg: "10.000", bags: 2, gradeId: sinn },
    ];
    const preview = await previewContainerTake(q, { lines });
    assert.deepEqual(preview.grades.map((g) => [g.code, g.kg, g.onHandKg, g.short]), [
      ["natural", "150.000", "200.000", false],
      ["sinn", "20.000", "30.000", false],
    ]);
    const shipped = await ship(q, await newContainer(q, cust.id, "A", lines));
    assert.equal(shipped.netKg, "170.000");
    // 100 kg at 10, 50 kg at 12, and 20 kg of chips at 3.
    assert.equal(shipped.cost, "1660.00");
    assert.equal(await yardKg(q), 60);
    assert.equal(await dustKg(q), 0);
  });

  it("refuses raw charcoal, dust, and more kilos than the store has", async () => {
    const { q } = await makeDb();
    const { sup, cust } = await setupParties(q);
    for (const code of ["casuarina", "turaab", "fines"]) {
      const id = await gradeId(q, code);
      await assert.rejects(
        () => newContainer(q, cust.id, code, [{ packSizeKg: "5.000", bags: 1, gradeId: id }]),
        (e: unknown) => e instanceof PlantError && e.code === "VALIDATION",
        code,
      );
    }
    await buySorted(q, sup.id, "natural", 19);
    const id = await newContainer(q, cust.id, "SHORT", [{ packSizeKg: "5.000", bags: 4 }]);
    await assert.rejects(
      () => ship(q, id),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_BAGS" && e.message.includes("Only 19 kg"),
    );
  });

  it("1000 × 10 kg yard sale at 15% → invoice 850, dust 1,500 kg, yard 0", async () => {
    const { q } = await makeDb();
    const { postCharcoalPurchase, postSale } = await import("./posting.ts");
    await q(`insert into suppliers (name) values ('S')`);
    await q(`insert into customers (name, customer_type) values ('Local', 'Local')`);
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code='casuarina'`))[0]!;
    const sup = (await q<{ id: number }>(`select id from suppliers limit 1`))[0]!;
    const cust = (await q<{ id: number }>(`select id from customers limit 1`))[0]!;
    await postCharcoalPurchase(q, {
      docDate: "2026-03-20",
      supplierId: sup.id,
      gradeId: grade.id,
      bagWeightKg: "10.000",
      bags: 1000,
      pricePerBag: "100.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "yard-1000x10",
    });
    const r = await postSale(q, {
      docDate: "2026-03-21",
      customerId: cust.id,
      gradeId: grade.id,
      bagWeightKg: "10.000",
      quantityBags: 1000,
      unitPrice: "250.00",
      amountPaid: "0.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "sale-1000x10",
    });
    assert.equal(r.revenue, "212500.00");
    const sale = (
      await q<{ qty: string; yard: string }>(
        `select quantity_bags::text as qty, yard_bags::text as yard from sales_transactions order by id desc limit 1`,
      )
    )[0]!;
    assert.equal(Number(sale.qty), 850);
    assert.equal(Number(sale.yard), 1000);
    assert.equal(await yardKg(q), 0);
    assert.equal(await dustKg(q), 1500);
  });

  it("dust sale of 100 kg does not change 10 kg yard catalog except dust kg", async () => {
    const { q } = await makeDb();
    const { postCharcoalPurchase, postSale } = await import("./posting.ts");
    await q(`insert into suppliers (name) values ('S')`);
    await q(`insert into customers (name, customer_type) values ('Local', 'Local')`);
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code='casuarina'`))[0]!;
    const fines = (await q<{ id: number }>(`select id from charcoal_grades where code='fines'`))[0]!;
    const sup = (await q<{ id: number }>(`select id from suppliers limit 1`))[0]!;
    const cust = (await q<{ id: number }>(`select id from customers limit 1`))[0]!;
    await postCharcoalPurchase(q, {
      docDate: "2026-03-20",
      supplierId: sup.id,
      gradeId: grade.id,
      bagWeightKg: "10.000",
      bags: 1000,
      pricePerBag: "100.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "yard-1000-b",
    });
    await postSale(q, {
      docDate: "2026-03-21",
      customerId: cust.id,
      gradeId: grade.id,
      bagWeightKg: "10.000",
      quantityBags: 1000,
      unitPrice: "250.00",
      amountPaid: "0.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "sale-1000-b",
    });
    const yardBefore = await yardKg(q);
    await postSale(q, {
      docDate: "2026-03-22",
      customerId: cust.id,
      gradeId: fines.id,
      bagWeightKg: "10.000",
      quantityBags: 10,
      unitPrice: "8.00",
      amountPaid: "0.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "dust-100kg",
    });
    assert.equal(await yardKg(q), yardBefore);
    assert.equal(await dustKg(q), 1400);
  });
});

describe("container cancel, unship, files", () => {
  it("leaves the store alone when a container is cancelled before it ships", async () => {
    const { q } = await makeDb();
    const { sup, cust } = await setupParties(q);
    await buySorted(q, sup.id, "natural", 100);
    const id = await newContainer(q, cust.id, "PREP-1", [{ packSizeKg: "5.000", bags: 4 }]);
    await voidContainer(q, { shipmentId: id, docDate: "2026-03-22", createdBy: "admin" });
    assert.equal(await yardKg(q), 100);
    assert.deepEqual(await q(`select status from export_shipments where id = $1`, [id]), [{ status: "Void" }]);
    // Its number can be used again.
    await newContainer(q, cust.id, "PREP-1", [{ packSizeKg: "5.000", bags: 4 }]);
  });

  it("gives the kilos back at their own cost, and can ship again", async () => {
    const { q } = await makeDb();
    const { sup, cust } = await setupParties(q);
    await buySorted(q, sup.id, "natural", 50, "10.00");
    await buySorted(q, sup.id, "natural", 50, "20.00");
    const id = await newContainer(q, cust.id, "SHIP-1", [{ packSizeKg: "5.000", bags: 14 }]);
    const lots = () =>
      q(`select bags_remaining::float8 as kg, value_piastres::text as value from charcoal_lots order by id`);
    const before = await lots();
    const first = await ship(q, id);
    await unshipContainer(q, { shipmentId: id, createdBy: "admin" });
    assert.deepEqual(await lots(), before);
    assert.equal((await ship(q, id)).cost, first.cost);
    const voided = await voidContainer(q, {
      shipmentId: id, docDate: "2026-03-27", createdBy: "admin", keepCosts: false,
    });
    assert.equal(voided.voided, true);
    assert.deepEqual(await lots(), before);
    const again = await voidContainer(q, { shipmentId: id, docDate: "2026-03-27", createdBy: "admin" });
    assert.equal(again.already, true);
    await assertBooksSurviveBackup(q);
  });

  it("upload, list and delete a paper; a cancelled container keeps its papers", async () => {
    const { q } = await makeDb();
    const { addContainerFile, deleteContainerFile } = await import("./posting.ts");
    const { cust } = await setupParties(q);
    const created = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-03-22",
      containerNo: "FILE-1",
      containerType: "20'",
      sealNo: "",
      booking: "",
      vesselBl: "",
      loadingPort: "",
      dischargePort: "",
      incoterm: "FOB",
      laborNotes: "",
      notes: "",
      lines: [{ packSizeKg: "20.000", bags: 1 }],
      createdBy: "test",
      clientNonce: "file-ctr",
    });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const added = await addContainerFile(q, {
      shipmentId: created.id,
      fileType: "CommercialInvoice",
      originalName: "inv.png",
      mime: "image/png",
      base64: png.toString("base64"),
      uploadedBy: "admin",
    });
    const listed = await q<{ n: number }>(
      `select count(*)::int as n from export_container_files where shipment_id = $1`,
      [created.id],
    );
    assert.equal(listed[0]!.n, 1);
    const pathOf = async (id: number) => {
      const [row] = await q<{ name: string }>(`select stored_name as name from export_container_files where id = $1`, [id]);
      return join(containerFilesRoot(), String(created.id), row!.name);
    };
    const stored = await pathOf(added.id);
    assert.equal(existsSync(stored), true);
    await deleteContainerFile(q, { fileId: added.id });
    assert.equal(existsSync(stored), false);

    const added2 = await addContainerFile(q, {
      shipmentId: created.id,
      fileType: "PackingList",
      originalName: "pl.png",
      mime: "image/png",
      base64: png.toString("base64"),
      uploadedBy: "admin",
    });
    const path2 = await pathOf(added2.id);
    assert.equal(existsSync(path2), true);
    await voidContainer(q, {
      shipmentId: created.id,
      docDate: "2026-03-22",
      createdBy: "admin",
    });
    const filesLeft = await q<{ n: number }>(
      `select count(*)::int as n from export_container_files where shipment_id = $1`,
      [created.id],
    );
    assert.equal(filesLeft[0]!.n, 1);
    assert.equal(existsSync(path2), true);
  });
});
