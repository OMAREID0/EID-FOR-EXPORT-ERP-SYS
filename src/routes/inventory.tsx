import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, Modal, Money, PageHead, PageStack, Select, WeightInput, WeightPair, nonce, todayISO } from "@/components/ui";
import { listInventory, saveBagType, saveCharcoalPurchase } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { kgInputToKg } from "@/lib/plant/units";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/inventory")({ component: Page });

type BagTypeRow = {
  id: number;
  name_en: string;
  name_ar: string;
  weight_kg: string;
  unit_price: string;
};

function Page() {
  return (
    <AppShell>
      <Inv />
    </AppShell>
  );
}

function Inv() {
  const { tr, allow, lang, boot, reload } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listInventory>> | null>(null);
  const [editing, setEditing] = useState<BagTypeRow | "new" | null>(null);
  const [buying, setBuying] = useState(false);
  async function load() {
    setData(await listInventory());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);

  const bagTypes = (data?.bagTypes ?? boot?.bagTypes ?? []) as BagTypeRow[];

  return (
    <PageStack>
      <PageHead
        title={tr("charcoalBags")}
        sub={<Link to="/wood" className="underline-offset-2 hover:underline">{tr("woodInventory")}</Link>}
      >
        {allow("sales") || allow("wood") || allow("chambers") ? (
          <>
            <Button type="button" variant="ghost" onClick={() => setBuying(true)}>{tr("buyBags")}</Button>
            {allow("sales") ? <Button onClick={() => setEditing("new")}>{tr("addBagType")}</Button> : null}
          </>
        ) : null}
      </PageHead>

      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("bagType")}</h2>
        <table className="mt-4 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("name")}</th>
              <th>{tr("weight")}</th>
              <th>{tr("bagPrice")}</th>
              {allow("sales") ? <th></th> : null}
            </tr>
          </thead>
          <tbody>
            {bagTypes.map((b) => (
              <tr key={b.id} className="border-t border-line">
                <td>{locName(lang, b)}</td>
                <td><WeightPair kg={String(b.weight_kg)} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td className="tabular">{b.unit_price} EGP</td>
                {allow("sales") ? (
                  <td className="text-end align-middle">
                    <Button type="button" variant="ghost" className="my-2 min-h-11 px-4" onClick={() => setEditing(b)}>
                      {tr("edit")}
                    </Button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("bagsOnHand")}</h2>
        <table className="mt-4 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>Lot</th>
              <th>{tr("grade")}</th>
              <th>{tr("weight")}</th>
              <th>{tr("bags")}</th>
              {allow("seeCost") ? <th>{tr("costPerBag")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {(data?.charcoal ?? []).map((l) => (
              <tr key={l.id as number} className="border-t border-line">
                <td>{String(l.id)}</td>
                <td>{lang === "ar" ? String(l.grade_ar ?? l.grade) : String(l.grade)}</td>
                <td><WeightPair kg={String(l.bag_weight_kg)} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td className="tabular">{String(l.bags_remaining)}</td>
                {allow("seeCost") ? <td className="tabular">{String(l.cost_per_bag)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {(data?.purchases ?? []).length ? (
        <Card className="overflow-x-auto">
          <h2 className="font-medium">{tr("buyBags")}</h2>
          <table className="mt-4 w-full text-sm">
            <thead className="text-start text-ink-faint">
              <tr>
                <th>{tr("docDate")}</th>
                <th>{tr("supplier")}</th>
                <th>{tr("grade")}</th>
                <th>{tr("weight")}</th>
                <th>{tr("bags")}</th>
                {allow("seeCost") ? <th>{tr("amount")}</th> : null}
              </tr>
            </thead>
            <tbody>
              {(data?.purchases ?? []).map((p) => (
                <tr key={p.id} className="border-t border-line">
                  <td>{p.doc_date}</td>
                  <td>{p.supplier}</td>
                  <td>{lang === "ar" ? p.grade_ar : p.grade}</td>
                  <td><WeightPair kg={String(p.bag_weight_kg)} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                  <td className="tabular">{p.bags}</td>
                  {allow("seeCost") ? <td className="tabular">{p.total_amount ?? "—"}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("chambers")}</h2>
        <table className="mt-4 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>B</th>
              <th>{tr("chamber")}</th>
              <th>{tr("bags")}</th>
              {allow("seeCost") ? <th>{tr("totalBatchCost")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {(data?.batches ?? []).map((b) => (
              <tr key={b.id as number} className="border-t border-line">
                <td>{String(b.id)}</td>
                <td>{String(b.chamber)} · {String(b.status)}</td>
                <td className="tabular">{b.total_bags_produced ?? "—"}</td>
                {allow("seeCost") ? <td><Money value={b.total_batch_cost ? String(b.total_batch_cost) : null} /></td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Modal
        open={editing != null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing && editing !== "new" ? tr("editBagType") : tr("addBagType")}
      >
        <BagTypeForm
          initial={editing && editing !== "new" ? editing : null}
          onDone={async () => {
            setEditing(null);
            await reload();
            await load();
          }}
        />
      </Modal>
      <Modal
        open={buying}
        onOpenChange={(o) => !o && setBuying(false)}
        title={tr("buyBags")}
      >
        <BuyBagsForm
          onDone={async () => {
            setBuying(false);
            await reload();
            await load();
          }}
        />
      </Modal>
    </PageStack>
  );
}

function BagTypeForm({
  initial,
  onDone,
}: {
  initial: BagTypeRow | null;
  onDone: () => void;
}) {
  const { tr } = usePlant();
  const [weight, setWeight] = useState(() => trimKgInput(initial?.weight_kg ?? "20"));
  const [nameEn, setNameEn] = useState(initial?.name_en ?? "");
  const [nameAr, setNameAr] = useState(initial?.name_ar ?? "");
  const [price, setPrice] = useState(initial?.unit_price ?? "0.00");
  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await saveBagType({
            data: {
              id: initial?.id,
              nameEn,
              nameAr,
              weightKg: kgInputToKg(weight),
              unitPrice: price,
            },
          });
          toast.success(tr("success"));
          onDone();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Error");
        }
      }}
    >
      <Field label={tr("nameEn")}><Input value={nameEn} onChange={(e) => setNameEn(e.target.value)} required /></Field>
      <Field label={tr("nameAr")}><Input value={nameAr} onChange={(e) => setNameAr(e.target.value)} /></Field>
      <WeightInput
        label={tr("weightKg")}
        value={weight}
        onChange={setWeight}
      />
      <Field label={tr("bagPrice")}><Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" /></Field>
      <div className="form-actions"><Button type="submit">{tr("save")}</Button></div>
    </form>
  );
}

function trimKgInput(raw: string): string {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  return String(n);
}

function BuyBagsForm({ onDone }: { onDone: () => void }) {
  const { tr, boot, lang } = usePlant();
  const bagTypes = (boot?.bagTypes ?? []) as BagTypeRow[];
  const grades = boot?.grades ?? [];
  const suppliers = boot?.suppliers ?? [];
  const [docDate, setDocDate] = useState(todayISO());
  const [bagTypeId, setBagTypeId] = useState(bagTypes[0] ? String(bagTypes[0].id) : "");
  const [gradeId, setGradeId] = useState(grades[0] ? String(grades[0].id) : "");
  const [bags, setBags] = useState("10");
  const [price, setPrice] = useState(bagTypes[0]?.unit_price ?? "0.00");

  const selectedBag = bagTypes.find((b) => String(b.id) === bagTypeId);

  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const qty = Number(bags);
        const weightKg = selectedBag?.weight_kg ?? "20";
        try {
          await saveCharcoalPurchase({
            data: {
              docDate,
              supplierId: Number(fd.get("supplierId")),
              gradeId: Number(gradeId),
              bagWeightKg: kgInputToKg(trimKgInput(String(weightKg))),
              bags: qty,
              pricePerBag: price,
              paymentMethod: String(fd.get("paymentMethod")) as "CashVault" | "Bank" | "CreditOnAccount",
              notes: String(fd.get("notes") ?? ""),
              clientNonce: nonce(),
            },
          });
          toast.success(tr("success"));
          onDone();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Error");
        }
      }}
    >
      <Field label={tr("docDate")}>
        <Input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} />
      </Field>
      <Field label={tr("supplier")}>
        <Select name="supplierId">
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </Select>
      </Field>
      <Field label={tr("bagType")}>
        <Select
          value={bagTypeId}
          onChange={(e) => {
            setBagTypeId(e.target.value);
            const next = bagTypes.find((b) => String(b.id) === e.target.value);
            if (next) setPrice(next.unit_price);
          }}
        >
          {bagTypes.map((b) => (
            <option key={b.id} value={b.id}>{locName(lang, b)}</option>
          ))}
        </Select>
      </Field>
      <Field label={tr("grade")}>
        <Select value={gradeId} onChange={(e) => setGradeId(e.target.value)}>
          {grades.map((g) => (
            <option key={g.id} value={g.id}>{locName(lang, g)}</option>
          ))}
        </Select>
      </Field>
      <Field label={tr("qtyBags")}>
        <Input value={bags} onChange={(e) => setBags(e.target.value)} inputMode="numeric" />
      </Field>
      <Field label={tr("bagPrice")}>
        <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" />
      </Field>
      <Field label={tr("paymentMethod")}>
        <Select name="paymentMethod">
          <option value="CreditOnAccount">{tr("credit")}</option>
          <option value="CashVault">{tr("cashVault")}</option>
          <option value="Bank">{tr("bank")}</option>
        </Select>
      </Field>
      <Field label={tr("notes")}><Input name="notes" /></Field>
      <div className="form-actions"><Button type="submit">{tr("confirm")}</Button></div>
    </form>
  );
}

