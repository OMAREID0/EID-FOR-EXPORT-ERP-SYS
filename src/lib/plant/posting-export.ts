/** Export containers: packing them, their costs, shipping, the invoice, payments, and taking them back. */
import { letCashCountsStand } from "./cash-count.ts";
import {
  applyCharcoalGives,
  applyCharcoalTakes,
  leftTooEarly,
  logCharcoalMoves,
  logLeftLots,
  logSoldBy,
  type LotTake,
  movesOf,
} from "./charcoal-stock.ts";
import {
  type Container,
  charcoalOf,
  clearPayment,
  countedSince,
  expenseCost,
  expenseWaitingLateCosts,
  holdCost,
  holdLateCosts,
  liveCosts,
  livePayments,
  loadContainer,
  oneCost,
  unclearPayments,
} from "./container-books.ts";
import {
  CONTAINER_FILE_TYPES,
  assertContainerFile,
  removeContainerFile,
  writeContainerFile,
} from "./container-files.ts";
import {
  type Cents,
  allocateByWeight,
  bagsTimesPrice,
  divAway,
  formatCents,
  formatKg,
  formatRate6,
  parseCents,
  parseKg,
  parseRate6,
  toEgp,
} from "./decimal.ts";
import { assertDocumentDate, localTodayISO } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { consumeCharcoalFifo } from "./fifo.ts";
import { refreshLotRate, returnLateCosts, signedLine } from "./late-cost.ts";
import { planContainer } from "./pack-math.ts";
import { assertPeriodOpen, correctionDay } from "./periods.ts";
import {
  type JournalLine,
  type Q,
  assertWalletCovers,
  audit,
  cashBankLines,
  correctsOn,
  findNonceId,
  money,
  one,
  postJournal,
  postTreasury,
  requireNonce,
  reverseEntries,
  reverseOnOwnDay,
  withSetting,
} from "./posting-core.ts";
import { releaseContainerWages } from "./posting-labor.ts";
import { lotsFor } from "./posting-ops.ts";
import { type PackingUse, returnPacking, takePacking } from "./posting-packing.ts";
import {
  ACCOUNTS,
  CONTAINER_COST_KINDS,
  type Currency,
  EXPORT_GRADES,
  KILO_BAG,
  type PaymentMethod,
  type SortedGrade,
  type Wallet,
  isWallet,
  paymentWallet,
  walletAccount,
} from "./types.ts";

export type PackLineArg = {
  packSizeKg: string;
  bags: number;
  /** Price of one bag in the invoice currency. */
  unitPrice?: string;
  /** Lump charcoal when left out. Coarse and chips go in only when their line says so. */
  gradeId?: number | null;
};

type ExportGrade = { id: number; code: SortedGrade; name_en: string; name_ar: string };

async function exportGrades(q: Q): Promise<ExportGrade[]> {
  return q<ExportGrade>(`select id, code, name_en, name_ar from charcoal_grades where code = any($1::text[])`, [
    [...EXPORT_GRADES],
  ]);
}

function gradeOf(line: PackLineArg, grades: ExportGrade[]): number {
  if (line.gradeId == null) return grades.find((g) => g.code === "natural")!.id;
  if (!grades.some((g) => g.id === line.gradeId)) {
    throw new PlantError("VALIDATION", "Only sorted lump charcoal, coarse or chips can go in a container.");
  }
  return line.gradeId;
}

/**
 * Kilograms of each grade a container needs, next to what the store has. A count can give some
 * back for a day before it, so the caller undoes the work.
 */
export async function previewContainerTake(q: Q, args: { lines: PackLineArg[]; shipDate?: string }) {
  const grades = await exportGrades(q);
  const lines = args.lines.filter((l) => l.bags > 0).map((l) => ({ ...l, gradeId: gradeOf(l, grades) }));
  if (!lines.length) return { packBags: 0, netKg: "0.000", grades: [], short: false };
  const plan = planContainer(lines);
  const needs = [];
  for (const need of plan.byGrade) {
    const grade = grades.find((g) => g.id === need.gradeId)!;
    const { have: onHand } = await lotsFor(q, {
      docDate: args.shipDate ?? localTodayISO(), createdBy: "preview", gradeId: need.gradeId, bagKg: KILO_BAG, need: formatKg(need.kg),
    });
    needs.push({ ...grade, kg: formatKg(need.kg), onHandKg: formatKg(onHand), short: need.kg > onHand });
  }
  return { packBags: plan.packBags, netKg: formatKg(plan.netKg), grades: needs, short: needs.some((n) => n.short) };
}

async function assertContainerNumberFree(q: Q, containerNo: string, exceptId?: number) {
  const no = containerNo.trim();
  if (!no) return;
  const rows = await q<{ id: number }>(
    `select id from export_shipments
      where container_number = $1
        and status <> 'Void'
        and ($2::int is null or id <> $2)
      limit 1`,
    [no, exceptId ?? null],
  );
  if (rows[0]) {
    throw new PlantError("DUPLICATE_CONTAINER", "That container number is already in use.");
  }
}

export async function replacePackLines(q: Q, shipmentId: number, lines: PackLineArg[]) {
  const ship = await one<{ status: string }>(q, `select status from export_shipments where id = $1`, [shipmentId]);
  if (ship.status === "Shipped" || ship.status === "Void") {
    throw new PlantError("IMMUTABLE", "Shipped container pack lines cannot be changed.");
  }
  const grades = await exportGrades(q);
  const packs = lines.map((l) => ({ ...l, gradeId: gradeOf(l, grades) }));
  planContainer(packs);
  await q(`delete from export_pack_lines where shipment_id = $1`, [shipmentId]);
  for (const l of packs) {
    const pk = parseKg(l.packSizeKg);
    const net = pk * BigInt(l.bags);
    await q(
      `insert into export_pack_lines (shipment_id, pack_size_kg, bags, line_net_kg, unit_price, grade_id)
       values ($1,$2,$3,$4,$5,$6)`,
      [
        shipmentId,
        formatKg(pk),
        l.bags,
        formatKg(net),
        formatCents(parseCents(l.unitPrice ?? "0")),
        l.gradeId,
      ],
    );
  }
}

export async function createContainer(
  q: Q,
  args: {
    customerId: number;
    docDate: string;
    containerNo: string;
    containerType: string;
    sealNo: string;
    booking: string;
    vesselBl: string;
    loadingPort: string;
    dischargePort: string;
    incoterm: string;
    /** The currency of its prices, its invoice and the customer's payments. */
    currency?: Currency;
    expectedRebate?: string;
    laborNotes: string;
    notes: string;
    lines: PackLineArg[];
    createdBy: string;
    clientNonce?: string;
  },
) {
  await one<{ id: number }>(q, `select id from customers where id = $1`, [args.customerId]);
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "export_shipments", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const containerNo = args.containerNo.trim();
  await assertContainerNumberFree(q, containerNo);
  const row = await one<{ id: number }>(
    q,
    `insert into export_shipments
      (customer_id, doc_date, container_type, container_number, loading_port, discharge_port,
       booking_ref, incoterm, revenue_egp, notes, created_by, status, seal_no, vessel_bl,
       source_bag_weight_kg, labor_notes, client_nonce, currency, expected_rebate)
     values ($1,$2,$3,$4,$5,$6,$7,$8,0,$9,$10,'Preparing',$11,$12,$13,$14,$15,$16,$17)
     returning id`,
    [
      args.customerId,
      args.docDate,
      args.containerType,
      containerNo,
      args.loadingPort,
      args.dischargePort,
      args.booking,
      args.incoterm,
      args.notes,
      args.createdBy,
      args.sealNo,
      args.vesselBl,
      KILO_BAG,
      args.laborNotes,
      nonce ?? null,
      args.currency ?? "EGP",
      formatCents(readRebate(args.expectedRebate)),
    ],
  );
  await replacePackLines(q, row.id, args.lines);
  return { id: row.id };
}

function readRebate(typed: string | undefined): Cents {
  const amount = parseCents(typed?.trim() || "0");
  if (amount < 0n) throw new PlantError("INVALID_AMOUNT", "The expected rebate cannot be negative.");
  return amount;
}

export async function updateContainerHeader(
  q: Q,
  args: {
    shipmentId: number;
    customerId?: number;
    containerNo?: string;
    containerType?: string;
    sealNo?: string;
    booking?: string;
    vesselBl?: string;
    loadingPort?: string;
    dischargePort?: string;
    incoterm?: string;
    currency?: Currency;
    expectedRebate?: string;
    notes?: string;
    laborNotes?: string;
  },
) {
  const box = await loadContainer(q, args.shipmentId);
  if (box.status === "Void") throw new PlantError("IMMUTABLE", "A cancelled container cannot be edited.");
  const paid = (await livePayments(q, box.id)).length > 0;
  if (args.customerId != null && args.customerId !== box.customerId) {
    if (box.status !== "Preparing" || paid) {
      throw new PlantError("IMMUTABLE", "The customer cannot change after the container shipped or was paid for.");
    }
    await one<{ id: number }>(q, `select id from customers where id = $1`, [args.customerId]);
  }
  if (args.currency && args.currency !== box.currency && (box.invoice || paid)) {
    throw new PlantError("IMMUTABLE", "The currency cannot change after the invoice or a payment.");
  }
  if (args.containerNo !== undefined) await assertContainerNumberFree(q, args.containerNo, args.shipmentId);
  await q(
    `update export_shipments set
        customer_id = coalesce($2, customer_id),
        container_number = coalesce($3, container_number),
        container_type = coalesce($4, container_type),
        seal_no = coalesce($5, seal_no),
        booking_ref = coalesce($6, booking_ref),
        vessel_bl = coalesce($7, vessel_bl),
        loading_port = coalesce($8, loading_port),
        discharge_port = coalesce($9, discharge_port),
        incoterm = coalesce($10, incoterm),
        notes = coalesce($11, notes),
        labor_notes = coalesce($12, labor_notes),
        currency = coalesce($13, currency),
        expected_rebate = coalesce($14::numeric, expected_rebate)
      where id = $1`,
    [
      args.shipmentId,
      args.customerId ?? null,
      args.containerNo !== undefined ? args.containerNo.trim() : null,
      args.containerType ?? null,
      args.sealNo ?? null,
      args.booking ?? null,
      args.vesselBl ?? null,
      args.loadingPort ?? null,
      args.dischargePort ?? null,
      args.incoterm ?? null,
      args.notes ?? null,
      args.laborNotes ?? null,
      args.currency ?? null,
      args.expectedRebate === undefined ? null : formatCents(readRebate(args.expectedRebate)),
    ],
  );
  return { id: args.shipmentId };
}

/* ─────────────── costs ─────────────── */

export type ContainerCostArgs = {
  shipmentId: number;
  kind: string;
  docDate: string;
  amount: string;
  paymentMethod: PaymentMethod;
  supplierId?: number | null;
  notes: string;
  createdBy: string;
  clientNonce?: string;
};

/** A cost of one container, before or after it shipped. Bills often come weeks later. */
export async function postContainerCost(q: Q, args: ContainerCostArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "export_container_costs", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const box = await loadContainer(q, args.shipmentId);
  if (box.status === "Void") {
    throw new PlantError("IMMUTABLE", "This container was cancelled. Type this cost on the Expenses page, as a late bill of a cancelled container.");
  }
  if (!(CONTAINER_COST_KINDS as readonly string[]).includes(args.kind)) {
    throw new PlantError("VALIDATION", "Unknown container cost kind.");
  }
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  const credit = args.paymentMethod === "CreditOnAccount";
  if (credit && !args.supplierId) {
    throw new PlantError("VALIDATION", "Credit on account requires a supplier.", 400);
  }
  const wallet = paymentWallet(args.paymentMethod);
  if (wallet) await assertWalletCovers(q, wallet, amt);
  const row = await one<{ id: number }>(
    q,
    `insert into export_container_costs
      (shipment_id, kind, doc_date, amount, payment_method, supplier_id, notes, client_nonce, created_by, asset_account)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
    [
      args.shipmentId,
      args.kind,
      args.docDate,
      formatCents(amt),
      args.paymentMethod,
      credit ? args.supplierId : null,
      args.notes,
      nonce ?? null,
      args.createdBy,
      ACCOUNTS.ContainersNotInvoiced,
    ],
  );
  const source = { sourceType: "ContainerCost", sourceId: row.id, docDate: args.docDate, createdBy: args.createdBy };
  const memo = `${args.kind} of container ${box.number || box.id}`;
  await postJournal(q, {
    ...source,
    memo,
    lines: [
      { account: ACCOUNTS.ContainersNotInvoiced, debit: amt, credit: 0n },
      ...(credit ? [{ account: ACCOUNTS.AP, debit: 0n, credit: amt }] : cashBankLines(args.paymentMethod, amt, "pay").lines),
    ],
  });
  if (wallet) {
    await postTreasury(q, { ...source, direction: "Outflow", wallet, amount: amt, description: memo });
  }
  await expenseCost(q, await oneCost(q, row.id), countedSince(box), source);
  return { id: row.id };
}

/** Empty bags for a container. They are one of its costs, at what they cost in stock. */
export async function packContainerBags(
  q: Q,
  args: { shipmentId: number; docDate: string; uses: PackingUse[]; notes: string; createdBy: string },
) {
  assertDocumentDate(args.docDate);
  if (!args.uses.length) throw new PlantError("VALIDATION", "Choose the empty bags.");
  const box = await loadContainer(q, args.shipmentId);
  if (box.status === "Void") throw new PlantError("IMMUTABLE", "This container was cancelled.");
  const next = await one<{ id: number }>(q, `select nextval('export_container_costs_id_seq')::int as id`);
  const source = { docDate: args.docDate, sourceType: "ContainerCost", sourceId: next.id };
  const cost = await takePacking(q, { ...source, createdBy: args.createdBy }, "Container", args.uses);
  if (cost <= 0n) throw new PlantError("PRICE_NEEDED", "These empty bags have no cost yet. Type their purchase first.");
  await q(
    `insert into export_container_costs
      (id, shipment_id, kind, doc_date, amount, payment_method, notes, created_by, asset_account)
     values ($1,$2,'Packing',$3,$4,'Stock',$5,$6,$7)`,
    [
      next.id, args.shipmentId, args.docDate, formatCents(cost), args.notes, args.createdBy,
      ACCOUNTS.ContainersNotInvoiced,
    ],
  );
  await postJournal(q, {
    ...source,
    createdBy: args.createdBy,
    memo: "Empty bags for a container",
    lines: [
      { account: ACCOUNTS.ContainersNotInvoiced, debit: cost, credit: 0n },
      { account: ACCOUNTS.PackingMaterials, debit: 0n, credit: cost },
    ],
  });
  await expenseCost(q, await oneCost(q, next.id), countedSince(box), { docDate: args.docDate, createdBy: args.createdBy });
  return { id: next.id, amount: formatCents(cost) };
}

type TakeBack = { id: number; docDate: string; createdBy: string; reason: string };

/** Take one cost back: out of the profit where it counted, and the money or the empty bags return. */
export async function takeBackContainerCost(q: Q, args: TakeBack) {
  const cost = await oneCost(q, args.id);
  if (cost.method === "Wages") {
    throw new PlantError("VALIDATION", "This wage comes from the attendance sheet. Change it there.");
  }
  const oldWay = await holdCost(q, cost, args);
  if (oldWay !== 0n) {
    const { ship_date } = await one<{ ship_date: string }>(
      q,
      `select e.ship_date::text as ship_date from export_container_costs c join export_shipments e on e.id = c.shipment_id
        where c.id = $1`,
      [args.id],
    );
    const day = await correctionDay(q, ship_date.slice(0, 10));
    await withSetting(q, "app.corrects_on", day.correctsOn ?? "", () =>
      postJournal(q, {
        sourceType: "ContainerCostBack",
        sourceId: args.id,
        docDate: day.date,
        createdBy: args.createdBy,
        memo: args.reason,
        lines: [signedLine(cost.account, oldWay), signedLine(ACCOUNTS.ShippingExport, -oldWay)],
      }),
    );
  }
  const source = { docDate: args.docDate, sourceType: "ContainerCost", sourceId: args.id };
  if (cost.method === "Stock") await returnPacking(q, source);
  await reverseEntries(q, { ...args, ...source });
}

/* ─────────────── shipping ─────────────── */

/** Oldest lots first, inside each chosen grade. */
async function takeForContainer(q: Q, shipmentId: number, by: { docDate: string; createdBy: string }) {
  const packs = await q<{ pack_size_kg: string; bags: number; grade_id: number | null }>(
    `select pack_size_kg::text as pack_size_kg, bags, grade_id from export_pack_lines where shipment_id = $1 order by id`,
    [shipmentId],
  );
  const grades = await exportGrades(q);
  const lines = packs.map((l) => ({ packSizeKg: l.pack_size_kg, bags: Number(l.bags), gradeId: l.grade_id }));
  const plan = planContainer(lines.map((l) => ({ ...l, gradeId: gradeOf(l, grades) })));
  const takes: LotTake[] = [];
  for (const need of plan.byGrade) {
    const { lots, have: onHand } = await lotsFor(q, { ...by, gradeId: need.gradeId, bagKg: KILO_BAG, need: formatKg(need.kg) });
    if (onHand < need.kg) {
      const name = grades.find((g) => g.id === need.gradeId)!.name_en;
      throw new PlantError(
        "INSUFFICIENT_BAGS",
        `Only ${Number(formatKg(onHand))} kg of ${name} are in stock, and this container needs ${Number(formatKg(need.kg))} kg.`,
      );
    }
    takes.push(...consumeCharcoalFifo(lots, Number(formatKg(need.kg))).lines);
    await q(`insert into shipment_loads (shipment_id, grade_id, bag_weight_kg, bags) values ($1,$2,$3,$4)`, [
      shipmentId,
      need.gradeId,
      KILO_BAG,
      formatKg(need.kg),
    ]);
  }
  return { netKg: plan.netKg, taken: await applyCharcoalTakes(q, takes) };
}

/** The real days of a container: when its charcoal left last, and of its last invoice that was taken back. */
async function daysBefore(q: Q, shipmentId: number): Promise<{ ship: string | null; invoice: string | null }> {
  const { ship, invoice } = await one<{ ship: string | null; invoice: string | null }>(
    q,
    `select (select coalesce(m.corrects_on, m.doc_date)::text from internal_moves m
              where m.source_type = 'Shipment' and m.source_id = $1 and m.lot_id is not null and m.bags < 0
              order by m.id desc limit 1) as ship,
            (select plant_day_of('ExportInvoice', i.id, i.doc_date)::text from export_invoices i
              where i.shipment_id = $1 and i.reversed_on is not null order by i.id desc limit 1) as invoice`,
    [shipmentId],
  );
  return { ship: ship?.slice(0, 10) ?? null, invoice: invoice?.slice(0, 10) ?? null };
}

/**
 * The day a container's step is posted. A container that was taken back out of a closed month may
 * keep its old dates: it posts on the first day of the oldest open month, as a correction. `was` is
 * the day of this step before that. An invoice that never was has none, so it is new.
 */
async function stepDay(q: Q, was: string | null, date: string) {
  assertDocumentDate(date);
  if (!was) {
    await assertPeriodOpen(q, date);
    return { date, correctsOn: await correctsOn(q) };
  }
  const day = await correctionDay(q, date);
  // On the day the program itself put it on, it still stands for its old date. Any other open day is real.
  const old = await correctionDay(q, was);
  return { date: day.date, correctsOn: day.correctsOn ?? (await correctsOn(q)) ?? (date === old.date ? old.correctsOn : null) };
}

/**
 * The days the forms offer for a container that was taken back. He mostly takes one back to put a
 * number right, so it keeps its shipping day and its invoice day until he types others.
 */
export async function daysToOffer(q: Q, shipmentId: number): Promise<{ ship: string | null; invoice: string | null }> {
  const { held } = await one<{ held: boolean }>(
    q,
    `select corrects_on is not null as held from export_shipments where id = $1`,
    [shipmentId],
  );
  const old = await daysBefore(q, shipmentId);
  // stepDay takes a day of a closed month only from a container that was taken back out of one.
  const open = async (date: string | null) => date && (await correctionDay(q, date)).date;
  const ship = held ? old.ship : await open(old.ship);
  const invoice = held && old.invoice ? old.invoice : await open(old.invoice ?? ship);
  return { ship, invoice: invoice && ship && invoice < ship ? ship : invoice };
}

/** The charcoal leaves the store and waits in the account of containers without an invoice. */
export async function shipContainer(
  q: Q,
  args: { shipmentId: number; shipDate: string; createdBy: string },
) {
  const box = await loadContainer(q, args.shipmentId);
  if (box.status !== "Preparing") {
    throw new PlantError("IMMUTABLE", box.status === "Void" ? "This container was cancelled." : "Container is already shipped.");
  }
  // Also when it was taken back before that month was closed.
  const { ship: before } = await daysBefore(q, box.id);
  const held = before && (await correctionDay(q, before)).correctsOn;
  const day = await stepDay(q, held ?? box.correctsOn, args.shipDate);
  const { netKg, taken } = await withSetting(q, "app.corrects_on", day.correctsOn ?? "", () =>
    takeForContainer(q, box.id, { docDate: day.date, createdBy: args.createdBy }),
  );
  const cost = taken.reduce((sum, t) => sum + t.cogsCents, 0n);
  const source = { docDate: day.date, sourceType: "Shipment", sourceId: box.id };
  await withSetting(q, "app.corrects_on", day.correctsOn ?? "", async () => {
    await logLeftLots(
      q,
      source,
      taken.map((t) => ({ lotId: t.lotId, bags: t.bags, cost: t.cogsCents, internal: t.internalCents })),
    );
    if (cost !== 0n) {
      await postJournal(q, {
        ...source,
        repeatable: true,
        createdBy: args.createdBy,
        memo: `Container ${box.number || box.id} shipped`,
        lines: [signedLine(ACCOUNTS.ContainersNotInvoiced, cost), signedLine(ACCOUNTS.CharcoalInventory, -cost)],
      });
    }
  });
  for (const t of taken) {
    await q(
      `insert into shipment_load_consumed
        (shipment_id, charcoal_lot_id, bags, cogs_amount, consumed_value, internal_piastres)
       values ($1,$2,$3,$4,$4,$5)`,
      [box.id, t.lotId, formatKg(parseKg(String(t.bags))), formatCents(t.cogsCents), t.internalCents.toString()],
    );
  }
  await q(`update export_shipments set status = 'Shipped', ship_date = $2, cost_held = true where id = $1`, [
    box.id,
    day.date,
  ]);
  const tooEarly = await leftTooEarly(q, taken.map((t) => t.lotId), args.shipDate);
  return { id: box.id, netKg: formatKg(netKg), cost: formatCents(cost), tooEarly };
}

/** The charcoal of a shipped container goes back to its lots, at the cost it left with. */
async function returnCharcoal(q: Q, box: Container, doc: Omit<TakeBack, "id">): Promise<Cents> {
  const consumed = await q<{ lot_id: number; bags: string; value: string; cogs: string; internal: string }>(
    `select charcoal_lot_id as lot_id, bags::text as bags, consumed_value::text as value,
            cogs_amount::text as cogs, internal_piastres::text as internal
       from shipment_load_consumed where shipment_id = $1 order by id`,
    [box.id],
  );
  const source = { docDate: doc.docDate, sourceType: "Shipment", sourceId: box.id };
  if (box.costHeld) {
    await applyCharcoalGives(
      q,
      consumed.map((c) => ({
        lotId: c.lot_id, bags: Number(c.bags), valueCents: money(c.cogs), internalCents: BigInt(c.internal),
      })),
    );
    await logLeftLots(
      q,
      source,
      consumed.map((c) => ({
        lotId: c.lot_id, bags: -Number(c.bags), cost: -money(c.cogs), internal: -BigInt(c.internal),
      })),
    );
  } else {
    const dust = await takeDustBack(q, box.id);
    const cogs = consumed.map((c) => money(c.cogs));
    const dustBack = allocateByWeight(cogs, dust);
    const sold = await movesOf(q, "Shipment", box.id);
    await applyCharcoalGives(
      q,
      consumed.map((c, i) => ({
        lotId: c.lot_id,
        bags: Number(c.bags),
        valueCents: dust > 0n ? cogs[i]! + dustBack[i]! : money(c.value) > 0n ? money(c.value) : cogs[i]!,
        internalCents: -(sold.find((m) => m.lotId === c.lot_id)?.internalCents ?? 0n),
      })),
    );
    await logCharcoalMoves(
      q,
      { ...source, kind: "Reversal" },
      sold.map((m) => ({ lotId: m.lotId, bags: -m.bags, costCents: -m.costCents, internalCents: -m.internalCents })),
    );
  }
  for (const c of consumed) await refreshLotRate(q, c.lot_id);
  await q(`delete from shipment_load_consumed where shipment_id = $1`, [box.id]);
  await q(`delete from shipment_loads where shipment_id = $1`, [box.id]);
  return consumed.reduce((sum, c) => sum + money(c.cogs), 0n);
}

/** Older versions cut a percent of dust from every container, into a lot of its own. */
async function takeDustBack(q: Q, shipmentId: number): Promise<Cents> {
  const lot = (
    await q<{ id: number; original: string; remaining: string; value: string }>(
      `select l.id, l.bags_original::text as original, l.bags_remaining::text as remaining, l.value_piastres::text as value
         from auto_sift_events e join charcoal_lots l on l.id = e.dust_lot_id
        where e.source_type = 'Shipment' and e.source_id = $1`,
      [shipmentId],
    )
  )[0];
  if (lot && Number(lot.remaining) !== Number(lot.original)) {
    throw new PlantError("STOCK_USED", "The dust of this container was already sold, so it cannot be taken back.");
  }
  await q(`delete from auto_sift_events where source_type = 'Shipment' and source_id = $1`, [shipmentId]);
  if (!lot) return 0n;
  await q(`delete from charcoal_lots where id = $1`, [lot.id]);
  return BigInt(lot.value);
}

/**
 * Back to preparing: the invoice is taken back when there is one, the charcoal returns to the
 * store, and the costs wait again. Money of the customer stays as an advance on this container.
 */
export async function unshipContainer(
  q: Q,
  args: { shipmentId: number; createdBy: string; reason?: string },
) {
  const box = await loadContainer(q, args.shipmentId);
  if (box.status !== "Shipped") throw new PlantError("IMMUTABLE", "Only a shipped container can be taken back.");
  const doc = { createdBy: args.createdBy, reason: args.reason?.trim() || "Shipping taken back" };
  if (box.invoice) {
    const day = await correctionDay(q, box.invoice.docDate);
    await withSetting(q, "app.corrects_on", box.invoice.correctsOn ?? day.correctsOn ?? "", () =>
      takeBackExportInvoice(q, { ...doc, id: box.invoice!.id, docDate: day.date }),
    );
  }
  const day = await correctionDay(q, (await daysBefore(q, box.id)).ship ?? box.shipDate!);
  await withSetting(q, "app.corrects_on", day.correctsOn ?? "", async () => {
    const source = { docDate: day.date, sourceType: "ShipmentReverse", sourceId: box.id };
    const goods = await returnCharcoal(q, box, { ...doc, docDate: day.date });
    const late = await returnLateCosts(q, { ...source, ...doc }, { shipmentId: box.id });
    const lines: JournalLine[] = [];
    if (box.costHeld) {
      if (goods + late !== 0n) lines.push(signedLine(ACCOUNTS.ContainersNotInvoiced, -goods - late));
    } else {
      if (goods !== 0n) lines.push(signedLine(ACCOUNTS.SalesCOGS, -goods));
      const oldWay = new Map<string, Cents>();
      for (const cost of await liveCosts(q, box.id)) {
        const part = await holdCost(q, cost, doc);
        if (part !== 0n) oldWay.set(cost.account, (oldWay.get(cost.account) ?? 0n) + part);
      }
      for (const [account, part] of oldWay) {
        lines.push(signedLine(account, part), signedLine(ACCOUNTS.ShippingExport, -part));
      }
    }
    if (goods + late !== 0n) lines.push(signedLine(ACCOUNTS.CharcoalInventory, goods + late));
    if (lines.length) {
      await postJournal(q, {
        ...source,
        repeatable: true,
        createdBy: args.createdBy,
        memo: `Container ${box.number || box.id} taken back`,
        lines,
      });
    }
  });
  await q(
    `update export_shipments
        set status = 'Preparing', ship_date = null, cost_held = false, product_cogs = 0, logistics_cogs = 0,
            corrects_on = coalesce($2, corrects_on)
      where id = $1`,
    [box.id, day.correctsOn],
  );
  await audit(q, args.createdBy, "ExportShipment", box.id, "Unship", { shipDate: box.shipDate }, { status: "Preparing" });
  return { id: box.id };
}

/* ─────────────── the invoice ─────────────── */

export type ExportInvoiceArgs = {
  shipmentId: number;
  docDate: string;
  currency?: Currency;
  /** EGP for one unit of the currency. Not used for an invoice in EGP. */
  fxRate?: string | null;
  /** One price for the whole container by its net weight. Left out: the price of each bag. */
  pricePerTon?: string | null;
  /** Bag prices typed on the invoice form. */
  prices?: { lineId: number; unitPrice: string }[];
  createdBy: string;
  clientNonce?: string;
};

async function invoiceTotal(q: Q, shipmentId: number, perTon: Cents | null): Promise<Cents> {
  const packs = await q<{ bags: number; price: string; kg: string }>(
    `select bags, unit_price::text as price, line_net_kg::text as kg from export_pack_lines where shipment_id = $1`,
    [shipmentId],
  );
  if (perTon != null) {
    const netKg = packs.reduce((sum, p) => sum + parseKg(p.kg), 0n);
    return divAway(netKg * perTon, 1_000_000n);
  }
  return packs.reduce((sum, p) => sum + bagsTimesPrice(Number(p.bags), parseCents(p.price)), 0n);
}

/** The sale of a container, with everything it cost so far. */
export async function postExportInvoice(q: Q, args: ExportInvoiceArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "export_invoices", nonce);
    if (replay != null) return { id: replay };
  }
  const box = await loadContainer(q, args.shipmentId);
  if (box.status !== "Shipped") throw new PlantError("IMMUTABLE", "Ship the container first, then type its invoice.");
  if (box.invoice) throw new PlantError("IMMUTABLE", "This container has an invoice already.");
  const day = await stepDay(q, box.correctsOn && (await daysBefore(q, box.id)).invoice, args.docDate);
  if (day.date < box.shipDate!) {
    throw new PlantError("VALIDATION", `The invoice cannot be older than the shipping day, ${box.shipDate}.`);
  }
  const payments = await livePayments(q, box.id);
  const currency = args.currency ?? box.currency;
  if (currency !== box.currency) {
    if (payments.length) {
      throw new PlantError("IMMUTABLE", `The customer already paid in ${box.currency}. Cancel those payments first.`);
    }
    await q(`update export_shipments set currency = $2 where id = $1`, [box.id, currency]);
  }
  const rate = currency === "EGP" ? 1_000_000n : parseRate6(args.fxRate?.trim() || "0");
  if (rate < 1_000_000n) {
    throw new PlantError("INVALID_AMOUNT", `Type how many EGP one ${currency} was worth on the day of the invoice.`);
  }
  for (const line of args.prices ?? []) {
    const price = parseCents(line.unitPrice);
    if (price < 0n) throw new PlantError("INVALID_AMOUNT", "Price cannot be negative.");
    await q(`update export_pack_lines set unit_price = $3 where id = $1 and shipment_id = $2`, [
      line.lineId,
      box.id,
      formatCents(price),
    ]);
  }
  const perTon = args.pricePerTon?.trim() ? parseCents(args.pricePerTon) : null;
  const total = await invoiceTotal(q, box.id, perTon);
  if (total <= 0n) throw new PlantError("PRICE_NEEDED", "Type the price of the bags, or one price per ton.");
  const revenue = toEgp(total, rate);
  const paidFc = payments.reduce((sum, p) => sum + p.amountFc, 0n);
  if (paidFc > total) {
    throw new PlantError(
      "OVERPAY",
      `The customer already paid ${formatCents(paidFc)} ${currency} on this container, more than this invoice of ${formatCents(total)}. Correct the prices or the payments.`,
    );
  }

  const goods = await charcoalOf(q, box.id);
  const id = await withSetting(q, "app.corrects_on", day.correctsOn ?? "", async () => {
    const row = await one<{ id: number }>(
      q,
      // The customer may hold the paper of an invoice that was taken back, so the new one keeps its number.
      `insert into export_invoices
        (shipment_id, doc_date, currency, fx_rate, price_per_ton, total_fc, revenue_egp, client_nonce, created_by, replaces_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9, (select max(id) from export_invoices where shipment_id = $1)) returning id`,
      [
        box.id,
        day.date,
        currency,
        formatRate6(rate),
        perTon == null ? null : formatCents(perTon),
        formatCents(total),
        formatCents(revenue),
        nonce ?? null,
        args.createdBy,
      ],
    );
    const lines: JournalLine[] = [
      { account: ACCOUNTS.AR, debit: revenue, credit: 0n },
      { account: ACCOUNTS.SalesRevenue, debit: 0n, credit: revenue },
    ];
    const withGoods = box.costHeld && goods.cost !== 0n;
    if (withGoods) {
      lines.push(signedLine(ACCOUNTS.SalesCOGS, goods.cost), signedLine(ACCOUNTS.ContainersNotInvoiced, -goods.cost));
    }
    const entryId = await postJournal(q, {
      sourceType: "ExportInvoice",
      sourceId: row.id,
      docDate: day.date,
      createdBy: args.createdBy,
      memo: `Invoice of container ${box.number || box.id}`,
      lines,
    });
    if (box.costHeld) await logSoldBy(q, entryId, day.date, goods);
    return row.id;
  });
  await q(`update export_shipments set invoice_date = $2, revenue_egp = $3, corrects_on = null where id = $1`, [
    box.id,
    day.date,
    formatCents(revenue),
  ]);

  // Each cost, and each payment made before, counts on its own terms. See matchDay.
  await withSetting(q, "app.corrects_on", "", async () => {
    const invoiced = await loadContainer(q, box.id);
    const since = countedSince(invoiced);
    for (const cost of await liveCosts(q, box.id)) {
      await expenseCost(q, cost, since, { docDate: cost.docDate, createdBy: args.createdBy });
    }
    if (box.costHeld) await expenseWaitingLateCosts(q, invoiced, args.createdBy);
    const cleared: typeof payments = [];
    for (const payment of payments) {
      await clearPayment(q, invoiced, payment, cleared, args.createdBy);
      cleared.push(payment);
    }
  });
  await refreshExportPaid(q, box.id);
  return { id, total: formatCents(total), revenue: formatCents(revenue) };
}

/** The container is shipped and not invoiced again. Its costs wait, and payments become advances. */
export async function takeBackExportInvoice(q: Q, args: TakeBack) {
  const { shipment_id: shipmentId } = await one<{ shipment_id: number }>(
    q,
    `update export_invoices set reversed_on = coalesce(reversed_on, $2) where id = $1 returning shipment_id`,
    [args.id, args.docDate],
  );
  await reverseEntries(q, { ...args, sourceType: "ExportInvoice", sourceId: args.id });
  // Older versions named this entry after the container.
  await reverseEntries(q, { ...args, sourceType: "ShipmentInvoice", sourceId: shipmentId });
  const box = await loadContainer(q, shipmentId);
  if (box.costHeld) {
    for (const cost of await liveCosts(q, shipmentId)) await holdCost(q, cost, args);
    await holdLateCosts(q, shipmentId, args);
  }
  await unclearPayments(q, shipmentId, args);
  await refreshExportPaid(q, shipmentId);
  await q(`update export_shipments set invoice_date = null, revenue_egp = 0, corrects_on = $2 where id = $1`, [
    shipmentId,
    await correctsOn(q),
  ]);
}

/* ─────────────── money from the customer, and rebates ─────────────── */

async function refreshExportPaid(q: Q, shipmentId: number) {
  await q(
    `update export_shipments
        set amount_paid = (select coalesce(sum(amount), 0) from export_payments where shipment_id = $1 and reversed_on is null)
      where id = $1`,
    [shipmentId],
  );
}

export type ExportPaymentArgs = {
  shipmentId: number;
  docDate: string;
  /** In the currency of the invoice. */
  amount: string;
  /** EGP that arrived in the bank or the cash box. The same as the amount for an invoice in EGP. */
  received?: string | null;
  wallet: Wallet;
  notes: string;
  createdBy: string;
  clientNonce?: string;
};

/** Money of the customer for one container. Before the invoice it is an advance. */
export async function postExportPayment(q: Q, args: ExportPaymentArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "export_payments", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const box = await loadContainer(q, args.shipmentId);
  if (box.status === "Void") throw new PlantError("IMMUTABLE", "This container was cancelled.");
  if (!isWallet(args.wallet)) throw new PlantError("INVALID_METHOD", "Choose a cash box or a bank.");
  const amount = parseCents(args.amount);
  const cash = box.currency === "EGP" ? amount : parseCents(args.received?.trim() || "0");
  if (amount <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (cash <= 0n) throw new PlantError("INVALID_AMOUNT", "Type the EGP that arrived in the bank or the cash box.");
  const rate = divAway(cash * 1_000_000n, amount);
  const usual = box.invoice ? parseRate6(box.invoice.rate) : null;
  if (box.currency !== "EGP" && (usual ? rate * 2n < usual || rate > usual * 2n : rate < 1_000_000n)) {
    throw new PlantError(
      "INVALID_AMOUNT",
      `This makes one ${box.currency} worth ${Number(formatRate6(rate)).toFixed(2)} EGP. Check the two amounts.`,
    );
  }
  const others = await livePayments(q, box.id);
  if (box.invoice) {
    const open = box.invoice.totalFc - others.reduce((sum, p) => sum + p.amountFc, 0n);
    if (amount > open) {
      throw new PlantError("OVERPAY", `Only ${formatCents(open)} ${box.currency} of this invoice is still open.`);
    }
  }
  const row = await one<{ id: number }>(
    q,
    `insert into export_payments
      (shipment_id, doc_date, amount, wallet, notes, client_nonce, created_by, amount_fc, fx_rate, cash_egp)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$3) returning id`,
    [
      box.id,
      args.docDate,
      formatCents(cash),
      args.wallet,
      args.notes,
      nonce ?? null,
      args.createdBy,
      formatCents(amount),
      formatRate6(rate),
    ],
  );
  const source = { sourceType: "ExportPayment", sourceId: row.id, docDate: args.docDate, createdBy: args.createdBy };
  const memo = `Payment for container ${box.number || box.id}`;
  await postJournal(q, {
    ...source,
    memo,
    lines: [
      { account: walletAccount(args.wallet), debit: cash, credit: 0n },
      { account: ACCOUNTS.AR, debit: 0n, credit: cash },
    ],
  });
  await postTreasury(q, { ...source, direction: "Inflow", wallet: args.wallet, amount: cash, description: memo });
  await clearPayment(q, box, { id: row.id, docDate: args.docDate, amountFc: amount, cash, cleared: cash }, others, args.createdBy);
  await refreshExportPaid(q, box.id);
  return { id: row.id };
}

export async function takeBackExportPayment(q: Q, args: TakeBack) {
  const { shipment_id: shipmentId } = await one<{ shipment_id: number }>(
    q,
    `update export_payments set reversed_on = coalesce(reversed_on, $2) where id = $1 returning shipment_id`,
    [args.id, args.docDate],
  );
  await reverseOnOwnDay(q, { ...args, sourceType: "ExportFx", sourceId: args.id });
  await reverseEntries(q, { ...args, sourceType: "ExportPayment", sourceId: args.id });
  await refreshExportPaid(q, shipmentId);
}

export type RebateArgs = {
  docDate: string;
  /** Left out when one payment covers many containers. */
  shipmentId?: number | null;
  amount: string;
  wallet: Wallet;
  notes: string;
  createdBy: string;
  clientNonce?: string;
};

/** An export rebate counts as income on the day its money arrives. */
export async function postRebate(q: Q, args: RebateArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "export_rebates", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const amount = parseCents(args.amount);
  if (amount <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (!isWallet(args.wallet)) throw new PlantError("INVALID_METHOD", "Choose a cash box or a bank.");
  if (args.shipmentId) {
    const box = await loadContainer(q, args.shipmentId);
    if (box.status === "Void") throw new PlantError("IMMUTABLE", "This container was cancelled.");
  }
  const row = await one<{ id: number }>(
    q,
    `insert into export_rebates (doc_date, shipment_id, amount, wallet, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [args.docDate, args.shipmentId ?? null, formatCents(amount), args.wallet, args.notes, nonce ?? null, args.createdBy],
  );
  const source = { sourceType: "Rebate", sourceId: row.id, docDate: args.docDate, createdBy: args.createdBy };
  await postJournal(q, {
    ...source,
    memo: "Export rebate",
    lines: [
      { account: walletAccount(args.wallet), debit: amount, credit: 0n },
      { account: ACCOUNTS.ExportRebates, debit: 0n, credit: amount },
    ],
  });
  await postTreasury(q, { ...source, direction: "Inflow", wallet: args.wallet, amount, description: "Export rebate" });
  return { id: row.id };
}

/* ─────────────── cancelling a container ─────────────── */

/**
 * Cancel a container. Its charcoal is in the store again, and its papers stay with it.
 * keepCosts  the money was spent, so its costs become a Trading expense on this day.
 *            Without it they were typed by mistake, and are taken back.
 * refund     money the customer paid goes back to him on this day.
 * Wages were worked either way. They become a Trading expense of the day they were worked.
 */
export async function voidContainer(
  q: Q,
  args: { shipmentId: number; docDate: string; createdBy: string; keepCosts?: boolean; refund?: boolean },
) {
  const box = await loadContainer(q, args.shipmentId);
  if (box.status === "Void") return { id: box.id, already: true };
  assertDocumentDate(args.docDate);
  const payments = await livePayments(q, box.id);
  if (payments.length && !args.refund) {
    const paid = payments.reduce((sum, p) => sum + p.cash, 0n);
    throw new PlantError(
      "HAS_PAYMENTS",
      `The customer already paid ${formatCents(paid)} EGP on this container. Choose to give it back, or cancel those payments first.`,
    );
  }
  const doc = { createdBy: args.createdBy, reason: "Container cancelled" };
  // A cost that a closed month carries already stays there: taken back and charged again, both as corrections.
  const since = countedSince(box);
  const charged = new Map<number, { date: string; correctsOn: string | null }>();
  for (const cost of since ? await liveCosts(q, box.id) : []) {
    const was = cost.docDate > since!.date ? cost.docDate : since!.date;
    const at = await correctionDay(q, was);
    if (cost.expensed !== 0n && (at.correctsOn || since!.correctsOn)) charged.set(cost.id, { date: at.date, correctsOn: at.correctsOn ?? since!.correctsOn });
  }
  if (box.status === "Shipped") await unshipContainer(q, { shipmentId: box.id, ...doc });
  for (const payment of payments) await takeBackExportPayment(q, { ...doc, id: payment.id, docDate: args.docDate });

  // A cost that was never paid is taken back in its own month. The money he counted then stays.
  await letCashCountsStand(q, args.createdBy, async () => {
    for (const cost of await liveCosts(q, box.id)) {
      const day = await correctionDay(q, cost.docDate);
      if (cost.method !== "Wages" && args.keepCosts) {
        const old = charged.get(cost.id);
        const on = old ?? { date: args.docDate, correctsOn: null };
        await expenseCost(q, cost, on, { docDate: old ? cost.docDate : args.docDate, createdBy: args.createdBy });
        continue;
      }
      await withSetting(q, "app.corrects_on", day.correctsOn ?? "", async () => {
        await q(`update export_container_costs set reversed_on = $2 where id = $1`, [cost.id, day.date]);
        if (cost.method !== "Wages") {
          await takeBackContainerCost(q, { ...doc, id: cost.id, docDate: day.date });
          return;
        }
        await postJournal(q, {
          sourceType: "ContainerWageBack",
          sourceId: cost.id,
          docDate: day.date,
          createdBy: args.createdBy,
          memo: `Wage of the cancelled container ${box.number || box.id}`,
          lines: [
            { account: ACCOUNTS.LaborPeriod, debit: cost.amount, credit: 0n, center: "Trading" },
            { account: cost.account, debit: 0n, credit: cost.amount },
          ],
        });
      });
    }
  });
  await releaseContainerWages(q, box.id);
  await q(`update export_shipments set status = 'Void', voided_at = now(), corrects_on = null where id = $1`, [box.id]);
  await audit(q, args.createdBy, "ExportShipment", box.id, "Void", { status: box.status }, {
    status: "Void",
    keepCosts: Boolean(args.keepCosts),
    refund: Boolean(args.refund),
  });
  return { id: box.id, voided: true };
}

export async function addContainerFile(
  q: Q,
  args: {
    shipmentId: number;
    fileType: string;
    originalName: string;
    mime: string;
    base64: string;
    uploadedBy: string;
  },
) {
  const ship = await one<{ status: string }>(
    q,
    `select status from export_shipments where id = $1`,
    [args.shipmentId],
  );
  if (ship.status === "Void") throw new PlantError("IMMUTABLE", "This container was cancelled. It keeps its papers, and takes no new ones.");
  if (!(CONTAINER_FILE_TYPES as readonly string[]).includes(args.fileType)) {
    throw new PlantError("VALIDATION", "Unknown file type.");
  }
  const raw = args.base64.includes(",") ? args.base64.slice(args.base64.indexOf(",") + 1) : args.base64;
  const bytes = Buffer.from(raw, "base64");
  assertContainerFile({ mime: args.mime, size: bytes.length, name: args.originalName });
  const row = await one<{ id: number }>(
    q,
    `insert into export_container_files
      (shipment_id, file_type, original_name, stored_name, mime, size_bytes, uploaded_by)
     values ($1,$2,$3,'pending',$4,$5,$6) returning id`,
    [
      args.shipmentId,
      args.fileType,
      args.originalName,
      args.mime,
      bytes.length,
      args.uploadedBy,
    ],
  );
  const stored = writeContainerFile(args.shipmentId, row.id, bytes);
  await q(`update export_container_files set stored_name = $2 where id = $1`, [row.id, stored]);
  return { id: row.id };
}

export async function deleteContainerFile(q: Q, args: { fileId: number }) {
  const row = await one<{ id: number; shipment_id: number; stored_name: string }>(
    q,
    `select id, shipment_id, stored_name from export_container_files where id = $1`,
    [args.fileId],
  );
  removeContainerFile(row.shipment_id, row.stored_name);
  await q(`delete from export_container_files where id = $1`, [args.fileId]);
  return { ok: true };
}
