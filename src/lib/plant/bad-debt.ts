/**
 * A customer who will never pay. It is booked the way it would be done by hand: the money comes
 * into the vault and leaves it again as a cost on the same day. All the papers are in their lists,
 * and taking them back brings the debt back.
 */
import { livePayments, loadContainer } from "./container-books.ts";
import { type Cents, formatCents } from "./decimal.ts";
import { PlantError } from "./errors.ts";
import { customerBalanceCents, owedBesideContainers } from "./party-balance.ts";
import { one, postCustomerPayment, postExpense, postExportPayment, type Q } from "./posting.ts";

/** Everything he still owes: each open container in its own money, and the rest on his account. */
export async function giveUpDebt(q: Q, args: { customerId: number; docDate: string; notes: string; createdBy: string }) {
  const { customerId, ...paper } = args;
  const { name } = await one<{ name: string }>(q, `select name from customers where id = $1`, [customerId]);
  const beside = (await owedBesideContainers(q, customerId))?.owed ?? (await customerBalanceCents(q, customerId));
  const boxes = await q<{ id: number }>(
    `select e.id from export_shipments e join export_invoices i on i.shipment_id = e.id and i.reversed_on is null
      where e.customer_id = $1 order by e.id`,
    [customerId],
  );
  let lost: Cents = 0n;
  for (const { id } of boxes) {
    const { invoice } = await loadContainer(q, id);
    const paid = await livePayments(q, id);
    const open = paid.reduce((left, p) => left - p.amountFc, invoice!.totalFc);
    if (open <= 0n) continue;
    // At the rate of the invoice, so nothing of it counts as an exchange difference.
    const egp = paid.reduce((left, p) => left - p.cleared, invoice!.revenue);
    await postExportPayment(q, { ...paper, shipmentId: id, amount: formatCents(open), received: formatCents(egp), wallet: "Vault" });
    lost += egp;
  }
  if (lost > 0n && beside < 0n) {
    throw new PlantError("EXPORT_MONEY", "This customer also has money on his account. Cancel that receipt and type it on his container first.");
  }
  if (beside > 0n) {
    // He can have paid ahead on a container without an invoice. That is not taken off this debt.
    await postCustomerPayment(q, { ...paper, customerId, amount: formatCents(beside), paymentMethod: "CashVault", advance: true });
    lost += beside;
  }
  if (lost === 0n) throw new PlantError("NOT_FOUND", "This customer owes nothing.");
  const { id: categoryId } = await one<{ id: number }>(q, `select id from expense_categories where code = 'BadDebt'`);
  await postExpense(q, {
    docDate: args.docDate, createdBy: args.createdBy, categoryId, amount: formatCents(lost), paymentMethod: "CashVault",
    description: name, chamberId: null, batchId: null,
  });
  return { lost: formatCents(lost) };
}
