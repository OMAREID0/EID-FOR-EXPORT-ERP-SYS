import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import {
  cutDustFromYard,
  dustBagsCut,
  formatKg,
  parseKg,
  yardPullFromGoodKg,
} from "./decimal.ts";
import { PlantError } from "./errors.ts";
import { planPack, yardBagsFromNetKg } from "./pack-math.ts";
import { type Q } from "./posting.ts";
import { seedDemo } from "./seed.ts";
import { containerFilesRoot } from "./container-files.ts";

describe("planPack math — dust cut from bags", () => {
  it("1000 × 10 kg at 15% → good 850, dust 1,500 kg", () => {
    const c = cutDustFromYard({ yardBags: 1000, bagKg: parseKg("10"), percent: "15.00" });
    assert.equal(c.goodBags, 850);
    assert.equal(c.dustBags, 150);
    assert.equal(c.dustKgText, "1500.000");
    assert.equal(c.goodKgText, "8500.000");
    assert.equal(c.yardKgText, "10000.000");
  });

  it("100 × 20 kg at 15% → good 85, dust 300 kg", () => {
    const c = cutDustFromYard({ yardBags: 100, bagKg: parseKg("20"), percent: "15.00" });
    assert.equal(c.goodBags, 85);
    assert.equal(c.dustBags, 15);
    assert.equal(c.dustKgText, "300.000");
  });

  it("rate 0 → good = all, dust 0", () => {
    const p = planPack({
      lines: [{ packSizeKg: "5", bags: 10 }],
      sourceBagWeightKg: "20",
      siftPercent: "0",
    });
    assert.equal(p.yardBags, 2.5);
    assert.equal(p.yardKgText, "50.000");
    assert.equal(p.dustKgText, "0.000");
    assert.equal(dustBagsCut(1000, "0"), 0);
  });

  it("10×5 from 20 does not throw; pack kg is good, yard pull includes dust", () => {
    const p = planPack({
      lines: [{ packSizeKg: "5", bags: 10 }],
      sourceBagWeightKg: "20",
      siftPercent: "15.00",
    });
    assert.equal(p.netKgText, "50.000");
    assert.equal(p.goodKgText, "50.000");
    assert.equal(p.yardBags, 2.941);
    assert.equal(p.yardKgText, "58.820");
    assert.equal(p.dustKgText, "8.820");
  });

  it("4×5 from 20 → millibag pull 1.176 / 23.520 kg, dust 3.520 kg", () => {
    const p = planPack({
      lines: [{ packSizeKg: "5", bags: 4 }],
      sourceBagWeightKg: "20",
      siftPercent: "15.00",
    });
    assert.equal(p.goodKgText, "20.000");
    assert.equal(p.yardBags, 1.176);
    assert.equal(p.yardKgText, "23.520");
    assert.equal(p.dustKgText, "3.520");
    const pull = yardPullFromGoodKg(parseKg("20"), parseKg("20"), "15.00");
    assert.equal(formatKg(pull.yardKg), "23.520");
    assert.equal(formatKg(pull.dustKg), "3.520");
  });

  it("400×5 + 50×20 → 3000 kg good, yard 176.471 bags", () => {
    const p = planPack({
      lines: [
        { packSizeKg: "5", bags: 400 },
        { packSizeKg: "20", bags: 50 },
      ],
      sourceBagWeightKg: "20",
      siftPercent: "15.00",
    });
    assert.equal(p.netKgText, "3000.000");
    assert.equal(p.yardBags, 176.471);
    assert.equal(p.yardKgText, "3529.420");
    assert.equal(yardBagsFromNetKg(parseKg("3000"), parseKg("20")), 150);
  });

  it("[] → NO_LOADS", () => {
    assert.throws(
      () => planPack({ lines: [], sourceBagWeightKg: "20" }),
      (e: unknown) => e instanceof PlantError && e.code === "NO_LOADS",
    );
  });

  it("bags 0 → INVALID_QTY", () => {
    assert.throws(
      () => planPack({ lines: [{ packSizeKg: "5", bags: 0 }], sourceBagWeightKg: "20" }),
      (e: unknown) => e instanceof PlantError && e.code === "INVALID_QTY",
    );
  });

  it("source 0 → INVALID_SOURCE_KG", () => {
    assert.throws(
      () => planPack({ lines: [{ packSizeKg: "5", bags: 10 }], sourceBagWeightKg: "0" }),
      (e: unknown) => e instanceof PlantError && e.code === "INVALID_SOURCE_KG",
    );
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

async function yardBagQty(q: Q) {
  const row = (
    await q<{ n: string }>(
      `select coalesce(sum(l.bags_remaining),0)::text as n
         from charcoal_lots l
         join charcoal_grades g on g.id = l.grade_id
        where g.code <> 'fines'`,
    )
  )[0]!;
  return Number(row.n);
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
  const grade = (await q<{ id: number }>(`select id from charcoal_grades where code='casuarina'`))[0]!;
  const sup = (await q<{ id: number }>(`select id from suppliers limit 1`))[0]!;
  const cust = (await q<{ id: number }>(`select id from customers limit 1`))[0]!;
  return { grade, sup, cust };
}

describe("export pack posting by kg with 15% dust cut", () => {
  it("yard 10×20 kg, pack 10×5 → remaining 7.059 bags / 141.180 kg", async () => {
    const { q } = await makeDb();
    const { postCharcoalPurchase, createContainer, shipContainer } = await import("./posting.ts");
    const { grade, sup, cust } = await setupParties(q);
    await postCharcoalPurchase(q, {
      docDate: "2026-03-20",
      supplierId: sup.id,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 10,
      pricePerBag: "150.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "p0-yard-10",
    });
    assert.equal(await yardKg(q), 200);
    const created = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-03-22",
      containerNo: "P0-A",
      containerType: "20'",
      sealNo: "",
      booking: "",
      vesselBl: "",
      loadingPort: "",
      dischargePort: "",
      incoterm: "FOB",
      sourceBagWeightKg: "20.000",
      laborNotes: "",
      notes: "",
      lines: [{ packSizeKg: "5.000", bags: 10 }],
      createdBy: "test",
      clientNonce: "p0-pack-10x5",
    });
    const shipped = await shipContainer(q, {
      shipmentId: created.id,
      shipDate: "2026-03-25",
      createdBy: "test",
    });
    assert.equal(shipped.yardBags, 2.941);
    assert.equal(shipped.yardKg, "58.820");
    assert.equal(shipped.dustKg, "8.820");
    assert.equal(await yardKg(q), 141.18);
    assert.equal(await yardBagQty(q), 7.059);
  });

  it("yard 2×20, pack 4×5 → remaining 16.480 kg / 0.824 bags", async () => {
    const { q } = await makeDb();
    const { postCharcoalPurchase, createContainer, shipContainer } = await import("./posting.ts");
    const { grade, sup, cust } = await setupParties(q);
    await postCharcoalPurchase(q, {
      docDate: "2026-03-20",
      supplierId: sup.id,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 2,
      pricePerBag: "150.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "p0-yard-2",
    });
    const created = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-03-22",
      containerNo: "P0-B",
      containerType: "20'",
      sealNo: "",
      booking: "",
      vesselBl: "",
      loadingPort: "",
      dischargePort: "",
      incoterm: "FOB",
      sourceBagWeightKg: "20.000",
      laborNotes: "",
      notes: "",
      lines: [{ packSizeKg: "5.000", bags: 4 }],
      createdBy: "test",
      clientNonce: "p0-pack-4x5",
    });
    const shipped = await shipContainer(q, {
      shipmentId: created.id,
      shipDate: "2026-03-25",
      createdBy: "test",
    });
    assert.equal(shipped.yardKg, "23.520");
    assert.equal(shipped.dustKg, "3.520");
    assert.equal(await yardKg(q), 16.48);
    assert.equal(await yardBagQty(q), 0.824);
  });

  it("yard 1×20, pack 4×5 → INSUFFICIENT, not PACK_DIVIDE", async () => {
    const { q } = await makeDb();
    const { postCharcoalPurchase, createContainer, shipContainer } = await import("./posting.ts");
    const { grade, sup, cust } = await setupParties(q);
    await postCharcoalPurchase(q, {
      docDate: "2026-03-20",
      supplierId: sup.id,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 1,
      pricePerBag: "150.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "p0-yard-short",
    });
    const created = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-03-22",
      containerNo: "P0-C",
      containerType: "20'",
      sealNo: "",
      booking: "",
      vesselBl: "",
      loadingPort: "",
      dischargePort: "",
      incoterm: "FOB",
      sourceBagWeightKg: "20.000",
      laborNotes: "",
      notes: "",
      lines: [{ packSizeKg: "5.000", bags: 4 }],
      createdBy: "test",
      clientNonce: "p0-pack-short",
    });
    await assert.rejects(
      () => shipContainer(q, { shipmentId: created.id, shipDate: "2026-03-25", createdBy: "test" }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_BAGS",
    );
  });

  it("2×5 + 1×10 pulls 1.176 bags; journals balance; dust sale does not sift again", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const { createContainer, shipContainer, postSale, accountBalance } = await import("./posting.ts");
    const { ACCOUNTS } = await import("./types.ts");
    const cust = (
      await q<{ id: number }>(`insert into customers (name, customer_type) values ('EU2','Export') returning id`)
    )[0]!;
    const created = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-03-22",
      containerNo: "P0-D",
      containerType: "20'",
      sealNo: "",
      booking: "",
      vesselBl: "",
      loadingPort: "",
      dischargePort: "",
      incoterm: "FOB",
      sourceBagWeightKg: "20.000",
      laborNotes: "",
      notes: "",
      lines: [
        { packSizeKg: "5.000", bags: 2 },
        { packSizeKg: "10.000", bags: 1 },
      ],
      createdBy: "test",
      clientNonce: "p0-mix",
    });
    const yardBefore = await yardBagQty(q);
    const shipped = await shipContainer(q, {
      shipmentId: created.id,
      shipDate: "2026-03-25",
      createdBy: "test",
    });
    assert.equal(shipped.yardBags, 1.176);
    assert.equal(Number((await yardBagQty(q)).toFixed(3)), Number((yardBefore - 1.176).toFixed(3)));
    const unbalanced = await q<{ n: number }>(
      `select count(*)::int as n from journal_entries e
        where (select coalesce(sum(debit),0) from journal_lines where entry_id=e.id)
            <> (select coalesce(sum(credit),0) from journal_lines where entry_id=e.id)`,
    );
    assert.equal(unbalanced[0]!.n, 0);
    const fines = (await q<{ id: number }>(`select id from charcoal_grades where code='fines'`))[0]!;
    const local = (await q<{ id: number }>(`select id from customers where name='Cairo Grill'`))[0]!;
    const dustBefore = await dustKg(q);
    const yardKgBeforeSale = await yardKg(q);
    await postSale(q, {
      docDate: "2026-03-26",
      customerId: local.id,
      gradeId: fines.id,
      bagWeightKg: "20.000",
      quantityBags: 2,
      unitPrice: "80.00",
      amountPaid: "0.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "p0-dust-sale",
    });
    assert.equal(await dustKg(q), dustBefore - 40);
    assert.equal(await yardKg(q), yardKgBeforeSale);
    void accountBalance;
    void ACCOUNTS;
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

describe("container delete, unship, files", () => {
  it("Preparing delete leaves inventory unchanged", async () => {
    const { q } = await makeDb();
    const { postCharcoalPurchase, createContainer, deleteContainer } = await import("./posting.ts");
    const { grade, sup, cust } = await setupParties(q);
    await postCharcoalPurchase(q, {
      docDate: "2026-03-20",
      supplierId: sup.id,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 5,
      pricePerBag: "150.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "prep-yard",
    });
    const created = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-03-22",
      containerNo: "PREP-1",
      containerType: "20'",
      sealNo: "",
      booking: "",
      vesselBl: "",
      loadingPort: "",
      dischargePort: "",
      incoterm: "FOB",
      sourceBagWeightKg: "20.000",
      laborNotes: "",
      notes: "",
      lines: [{ packSizeKg: "5.000", bags: 4 }],
      createdBy: "test",
      clientNonce: "prep-ctr",
    });
    assert.equal(await yardKg(q), 100);
    await deleteContainer(q, {
      shipmentId: created.id,
      docDate: "2026-03-22",
      userId: "admin",
      role: "Admin",
    });
    assert.equal(await yardKg(q), 100);
    const gone = await q<{ n: number }>(`select count(*)::int as n from export_shipments where id = $1`, [
      created.id,
    ]);
    assert.equal(gone[0]!.n, 0);
  });

  it("delete shipped returns yard kg and unused dust; second delete is no-op", async () => {
    const { q } = await makeDb();
    const { postCharcoalPurchase, createContainer, shipContainer, deleteContainer } = await import(
      "./posting.ts"
    );
    const { grade, sup, cust } = await setupParties(q);
    await postCharcoalPurchase(q, {
      docDate: "2026-03-20",
      supplierId: sup.id,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 2,
      pricePerBag: "150.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "ship-yard-2",
    });
    const created = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-03-22",
      containerNo: "SHIP-1",
      containerType: "20'",
      sealNo: "",
      booking: "",
      vesselBl: "",
      loadingPort: "",
      dischargePort: "",
      incoterm: "FOB",
      sourceBagWeightKg: "20.000",
      laborNotes: "",
      notes: "",
      lines: [{ packSizeKg: "5.000", bags: 4 }],
      createdBy: "test",
      clientNonce: "ship-4x5",
    });
    await shipContainer(q, { shipmentId: created.id, shipDate: "2026-03-25", createdBy: "test" });
    assert.equal(await yardKg(q), 16.48);
    assert.ok(await dustKg(q) > 0);
    await deleteContainer(q, {
      shipmentId: created.id,
      docDate: "2026-03-26",
      userId: "admin",
      role: "Admin",
      reverseCosts: true,
    });
    assert.equal(await yardKg(q), 40);
    assert.equal(await dustKg(q), 0);
    const voided = (
      await q<{ status: string }>(`select status from export_shipments where id = $1`, [created.id])
    )[0]!;
    assert.equal(voided.status, "Void");
    const again = await deleteContainer(q, {
      shipmentId: created.id,
      docDate: "2026-03-27",
      userId: "admin",
      role: "Admin",
    });
    assert.equal(again.already, true);
    assert.equal(await yardKg(q), 40);
  });

  it("upload + list + delete file; void container removes files", async () => {
    const { q } = await makeDb();
    const { createContainer, addContainerFile, deleteContainerFile, deleteContainer } = await import(
      "./posting.ts"
    );
    const { grade, sup, cust } = await setupParties(q);
    void grade;
    void sup;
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
      sourceBagWeightKg: "20.000",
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
    const stored = join(containerFilesRoot(), String(created.id), String(added.id));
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
    const path2 = join(containerFilesRoot(), String(created.id), String(added2.id));
    assert.equal(existsSync(path2), true);
    await deleteContainer(q, {
      shipmentId: created.id,
      docDate: "2026-03-22",
      userId: "admin",
      role: "Admin",
    });
    const filesLeft = await q<{ n: number }>(
      `select count(*)::int as n from export_container_files where shipment_id = $1`,
      [created.id],
    );
    assert.equal(filesLeft[0]!.n, 0);
    assert.equal(existsSync(path2), false);
  });
});
