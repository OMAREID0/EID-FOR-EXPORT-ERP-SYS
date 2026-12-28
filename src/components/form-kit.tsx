/** Small parts shared by the entry forms. */
import { countMovedText, countNames, errorText } from "@/components/language";
import { usePlant } from "@/components/plant-state";
import { Button, Field, Input, Select, confirmAction, nonce } from "@/components/ui";
import { methodOptions, type PayMethod, walletOptions } from "@/components/wallet-options";
import { listPacking, saveCancelDocument } from "@/lib/plant/api";
import type { DictKey } from "@/lib/plant/i18n";
import type { CountNews } from "@/lib/plant/counts";
import type { PaymentMethod, Wallet } from "@/lib/plant/types";
import { savedNumber } from "@/lib/plant/units";
import { History, Pencil, Trash2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

/** Runs one save at a time. A second click while it runs does nothing, however fast it comes. */
export function useSave() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const save = useCallback(async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await work();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, save };
}

/** What this work changed for the counts that were typed before. */
export function sayCounts(tr: (key: DictKey) => string, counts: CountNews[]) {
  const again = counts.filter((c) => c.again);
  if (again.length) toast.warning(tr("countAgain").replace("{what}", countNames(again)), { duration: 15_000 });
  for (const count of counts) if (!count.again) toast.info(countMovedText(count), { duration: 15_000 });
}

type DocKind = Parameters<typeof saveCancelDocument>[0]["data"]["kind"];

const ICON_BUTTON = "inline-flex size-11 items-center justify-center rounded-full hover:bg-surface-2 disabled:opacity-40";

/** Correct and cancel, at the end of a row of a list. */
export function RowActions({
  kind,
  id,
  replaces,
  onCorrect,
  onDone,
}: {
  kind: DocKind;
  id: number;
  replaces?: number | null;
  onCorrect?: () => void;
  onDone: () => Promise<void> | void;
}) {
  const { tr, allow } = usePlant();
  const { busy, save } = useSave();
  return (
    <span className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
      {replaces ? (
        <span className="text-warn" title={tr("corrected")} aria-label={tr("corrected")}>
          <History className="size-4" />
        </span>
      ) : null}
      {onCorrect ? (
        <button type="button" className={ICON_BUTTON} title={tr("correct")} aria-label={tr("correct")} onClick={onCorrect}>
          <Pencil className="size-4" />
        </button>
      ) : null}
      {allow("reopen") ? (
        <button
          type="button"
          disabled={busy}
          className={`${ICON_BUTTON} text-danger`}
          title={tr("cancelDoc")}
          aria-label={tr("cancelDoc")}
          onClick={() => {
            if (!confirmAction(tr("confirmCancelDoc"))) return;
            void save(async () => {
              const { counts } = await saveCancelDocument({ data: { kind, id, reason: "" } });
              toast.success(tr("success"));
              sayCounts(tr, counts);
              await onDone();
            });
          }}
        >
          <Trash2 className="size-4" />
        </button>
      ) : null}
    </span>
  );
}

/** Shown on top of a form that corrects a document. */
export function CorrectNote({ show }: { show: boolean }) {
  const { tr } = usePlant();
  return show ? <p className="span-all text-sm text-ink-soft">{tr("correctHint")}</p> : null;
}

export function SupplierField({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { tr, boot } = usePlant();
  return (
    <Field label={tr("supplier")}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {(boot?.suppliers ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </Select>
    </Field>
  );
}

/** How something is paid. For a bank it also says what the bank takes for the transfer. */
export function PayField<Method extends string = PayMethod>({
  label,
  name,
  initial,
  value,
  onChange,
  credit,
  children,
}: {
  label?: string;
  name?: string;
  /** For a form that reads the field by its name. */
  initial?: string | null;
  value?: Method;
  onChange?: (method: Method) => void;
  /** Can also be left on the supplier's account. */
  credit?: boolean;
  /** More choices, as option elements. */
  children?: ReactNode;
}) {
  const { tr, boot } = usePlant();
  const [own, setOwn] = useState<string>(initial ?? "CashVault");
  const method = value ?? own;
  const percent = Number(boot?.bankFee ?? 0);
  return (
    <Field label={label ?? tr("paymentMethod")}>
      <Select
        name={name}
        value={method}
        onChange={(e) => {
          setOwn(e.target.value);
          onChange?.(e.target.value as Method);
        }}
      >
        {methodOptions(tr, credit ? ["CreditOnAccount"] : [])}
        {children}
      </Select>
      {percent > 0 && (method === "Bank" || method === "Bank2") ? (
        <span className="text-xs text-ink-faint">{tr("bankTakes").replace("{percent}", String(percent))}</span>
      ) : null}
    </Field>
  );
}

/** What an invoice was paid with at once, for a form that corrects it. */
type PaidRow = { paid_with_sale: string; paid_wallet: Wallet | null; payment_method: string };

/** How an invoice is paid at once: nothing, all of it, or a part. */
export function usePaid(row?: PaidRow) {
  const had = Number(row?.paid_with_sale ?? 0) > 0;
  const [how, setHow] = useState<"none" | "full" | "part">(!had ? "none" : row?.payment_method === "Mixed" ? "part" : "full");
  const [part, setPart] = useState(had ? row!.paid_with_sale : "");
  const [wallet, setWallet] = useState<Wallet>(row?.paid_wallet ?? "Vault");
  /** The same three answers, the way they are saved. */
  const saved = (total: string): { amountPaid: string; paymentMethod: PaymentMethod; paidWallet?: Wallet } => {
    if (how === "none") return { amountPaid: "0", paymentMethod: "CreditOnAccount" };
    if (how === "part") return { amountPaid: part, paymentMethod: "Mixed", paidWallet: wallet };
    return { amountPaid: total, paymentMethod: wallet === "Vault" ? "CashVault" : wallet };
  };
  return { how, setHow, part, setPart, wallet, setWallet, saved };
}

export function PaidFields({ paid }: { paid: ReturnType<typeof usePaid> }) {
  const { tr } = usePlant();
  return (
    <>
      <Field label={tr("howPaid")}>
        <Select value={paid.how} onChange={(e) => paid.setHow(e.target.value as typeof paid.how)}>
          <option value="none">{tr("payNone")}</option>
          <option value="full">{tr("payFull")}</option>
          <option value="part">{tr("payPart")}</option>
        </Select>
      </Field>
      {paid.how === "part" ? (
        <Field label={tr("amountPaid")}>
          <Input value={paid.part} onChange={(e) => paid.setPart(e.target.value)} inputMode="decimal" required />
        </Field>
      ) : null}
      {paid.how !== "none" ? (
        <Field label={tr("paidInto")}>
          <Select value={paid.wallet} onChange={(e) => paid.setWallet(e.target.value as Wallet)}>{walletOptions(tr)}</Select>
        </Field>
      ) : null}
    </>
  );
}

export type PackingItem = Awaited<ReturnType<typeof listPacking>>["items"][number];
export type PackingRow = { key: string; itemId: string; quantity: string };

export const packingRows = (uses: { itemId: number; quantity: number }[] | null | undefined): PackingRow[] =>
  (uses ?? []).map((u) => ({ key: nonce(), itemId: String(u.itemId), quantity: String(u.quantity) }));

export const packingUses = (rows: PackingRow[]) =>
  rows
    .map((r) => ({ itemId: Number(r.itemId), quantity: savedNumber(r.quantity) }))
    .filter((r) => r.itemId && r.quantity > 0);

/** Empty bags taken from their stock by a kiln, a sale or a container. */
export function PackingPicker({ rows, onChange }: { rows: PackingRow[]; onChange: (rows: PackingRow[]) => void }) {
  const { tr } = usePlant();
  const [items, setItems] = useState<PackingItem[]>([]);
  useEffect(() => {
    void listPacking()
      .then((p) => setItems(p.items.filter((i) => i.is_active)))
      .catch((e) => toast.error(errorText(e)));
  }, []);
  const patch = (key: string, next: Partial<PackingRow>) =>
    onChange(rows.map((r) => (r.key === key ? { ...r, ...next } : r)));
  // An empty shelf is no reason to leave them out: a count can give some back for the day of this document.
  const others = items.filter((i) => !rows.some((r) => r.itemId === String(i.id)));
  const free = others.find((i) => i.quantity > 0) ?? others[0];
  if (!rows.length && !free) return null;
  return (
    <div className="span-all form-stack">
      {rows.map((row) => (
        <div key={row.key} className="form-grid">
          <Field label={tr("emptyBagsUsed")}>
            <Select value={row.itemId} onChange={(e) => patch(row.key, { itemId: e.target.value })}>
              {items.map((i) => (
                <option key={i.id} value={i.id}>{i.name} · {i.quantity} {tr("inStock")}</option>
              ))}
            </Select>
          </Field>
          <Field label={tr("howMany")}>
            <span className="flex items-center gap-2">
              <Input value={row.quantity} onChange={(e) => patch(row.key, { quantity: e.target.value })} inputMode="numeric" />
              <Button type="button" variant="ghost" onClick={() => onChange(rows.filter((r) => r.key !== row.key))}>
                {tr("removeRow")}
              </Button>
            </span>
          </Field>
        </div>
      ))}
      {free ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onChange([...rows, { key: nonce(), itemId: String(free.id), quantity: "" }])}
          >
            {tr("addEmptyBags")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
