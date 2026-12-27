/** The figures of a sale, the same on the sale form and on the day page. */
import { type Cents, formatKg, type Kg3, parseKg, parsePrice, timesPrice } from "./decimal.ts";

export type SaleAmounts = {
  /** Only for sorted charcoal, which is sold by weight. */
  kilos: Kg3;
  /** Bags, or kilograms of sorted charcoal, that leave the store. */
  quantity: number;
  total: Cents;
};

export function saleAmounts(sale: {
  sorted: boolean;
  bags: number;
  averageKg: string;
  price: string;
  /** Raw bags that become dust and are not invoiced. */
  dust: number;
}): SaleAmounts {
  const kilos = sale.sorted ? BigInt(sale.bags) * parseKg(sale.averageKg) : 0n;
  const quantity = sale.sorted ? Number(formatKg(kilos)) : sale.bags;
  return { kilos, quantity, total: timesPrice(quantity - sale.dust, parsePrice(sale.price || "0")) };
}
