import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, Modal, Money, WeightInput, WeightPair } from "@/components/ui";
import { listInventory, saveBagType } from "@/lib/plant/api";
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
  async function load() {
    setData(await listInventory());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);

  const bagTypes = (data?.bagTypes ?? boot?.bagTypes ?? []) as BagTypeRow[];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-display text-3xl">{tr("charcoalBags")}</h1>
          <p className="mt-1 text-sm text-ink-soft">
            <Link to="/wood" className="underline-offset-2 hover:underline">{tr("woodInventory")}</Link>
          </p>
        </div>
        {allow("sales") ? <Button onClick={() => setEditing("new")}>{tr("addBagType")}</Button> : null}
      </div>

      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("bagType")}</h2>
        <table className="mt-3 w-full text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">{tr("name")}</th>
              <th>{tr("weight")}</th>
              <th>{tr("bagPrice")}</th>
              {allow("sales") ? <th></th> : null}
            </tr>
          </thead>
          <tbody>
            {bagTypes.map((b) => (
              <tr key={b.id} className="border-t border-line">
                <td className="py-2">{locName(lang, b)}</td>
                <td><WeightPair kg={String(b.weight_kg)} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td className="tabular">{b.unit_price} EGP</td>
                {allow("sales") ? (
                  <td className="text-end">
                    <Button type="button" variant="ghost" className="min-h-9 px-3" onClick={() => setEditing(b)}>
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
        <table className="mt-3 w-full text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">Lot</th>
              <th>{tr("grade")}</th>
              <th>{tr("weight")}</th>
              <th>{tr("bags")}</th>
              {allow("seeCost") ? <th>{tr("costPerBag")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {(data?.charcoal ?? []).map((l) => (
              <tr key={l.id as number} className="border-t border-line">
                <td className="py-2">{String(l.id)}</td>
                <td>{lang === "ar" ? String(l.grade_ar ?? l.grade) : String(l.grade)}</td>
                <td><WeightPair kg={String(l.bag_weight_kg)} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td className="tabular">{String(l.bags_remaining)}</td>
                {allow("seeCost") ? <td className="tabular">{String(l.cost_per_bag)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("chambers")}</h2>
        <table className="mt-3 w-full text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">B</th>
              <th>{tr("chamber")}</th>
              <th>{tr("yield")}</th>
              {allow("seeCost") ? <th>{tr("totalBatchCost")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {(data?.batches ?? []).map((b) => (
              <tr key={b.id as number} className="border-t border-line">
                <td className="py-2">{String(b.id)}</td>
                <td>{String(b.chamber)} · {String(b.status)}</td>
                <td className="tabular">{b.yield_percent ? `${Number(b.yield_percent).toFixed(2)}%` : "—"}</td>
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
    </div>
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
      className="space-y-3"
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
      <Button type="submit">{tr("save")}</Button>
    </form>
  );
}

function trimKgInput(raw: string): string {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  return String(n);
}
