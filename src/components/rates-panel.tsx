import { usePlant } from "@/components/plant-state";
import { Button, Card, DateInput, Field, Input, Money, Select, confirmAction, todayISO } from "@/components/ui";
import { listRates, removeRateValue, saveRateValue } from "@/lib/plant/api";
import { locName, type DictKey } from "@/lib/plant/i18n";
import { SORTED_GRADES } from "@/lib/plant/types";
import { typedNumber, weightLabel } from "@/lib/plant/units";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";

type Rate = Awaited<ReturnType<typeof listRates>>[number];
type Kind = Rate["kind"];

const errorText = (err: unknown) => (err instanceof Error ? err.message : "Error");
/** Rates are stored with six decimals. */
const plain = (value: string) => String(Number(value));

export function RatesPanel() {
  const { tr, lang, boot, reload } = usePlant();
  const [rates, setRates] = useState<Rate[]>([]);
  const load = useCallback(async () => setRates(await listRates()), []);
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);

  async function save(kind: Kind, key: string, fromDate: string, value: string) {
    try {
      await saveRateValue({ data: { kind, key, fromDate, value } });
      toast.success(tr("success"));
      await load();
      if (kind === "BankFee") await reload();
    } catch (err) {
      toast.error(errorText(err));
    }
  }
  async function remove(id: number) {
    if (!confirmAction(tr("confirmDeleteRate"))) return;
    try {
      await removeRateValue({ data: { id } });
      await load();
    } catch (err) {
      toast.error(errorText(err));
    }
  }

  const of = (kind: Kind) => rates.filter((r) => r.kind === kind);
  const types = boot?.woodTypes ?? [];
  const sizes = [...new Set((boot?.bagTypes ?? []).filter((b) => b.code !== "small_dust").map((b) => String(b.weight_kg)))];
  const priceName = (key: string) => {
    const [code, kg] = key.split(":");
    const type = types.find((t) => t.code === code);
    return `${type ? locName(lang, type) : code} · ${weightLabel(kg ?? "0", "kg", tr("kg"), tr("ton"))}`;
  };

  const gradeName = (code: string) => {
    const grade = (boot?.grades ?? []).find((g) => g.code === code);
    return grade ? locName(lang, grade) : code;
  };

  return (
    <Card>
      <h2 className="font-medium">{tr("ratesTitle")}</h2>
      <p className="mt-1 text-sm text-ink-soft">{tr("ratesHint")}</p>
      <div className="form-stack mt-5">
        <RateSection title="marketPrice" rates={of("MarketPrice")} name={priceName} onRemove={remove}>
          <form
            className="form-grid-pack"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              void save("MarketPrice", `${fd.get("species")}:${fd.get("kg")}`, String(fd.get("from")), String(fd.get("value")));
            }}
          >
            <Field label={tr("woodType")}>
              <Select name="species">
                {types.map((t) => <option key={t.code} value={t.code}>{locName(lang, t)}</option>)}
              </Select>
            </Field>
            <Field label={tr("bagType")}>
              <Select name="kg">
                {sizes.map((kg) => <option key={kg} value={kg}>{weightLabel(kg, "kg", tr("kg"), tr("ton"))}</option>)}
              </Select>
            </Field>
            <RateInputs />
          </form>
        </RateSection>
        <RateSection title="overheadRate" rates={of("Overhead")} onRemove={remove}>
          <OverheadForm onSave={(from, value) => save("Overhead", "", from, value)} />
        </RateSection>
        <RateSection title="gradeValue" rates={of("GradeValue")} name={gradeName} onRemove={remove} plainValue>
          <p className="mb-3 text-sm text-ink-soft">{tr("gradeValueHint")}</p>
          <form
            className="form-grid-pack"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              void save("GradeValue", String(fd.get("grade")), String(fd.get("from")), String(fd.get("value")));
            }}
          >
            <Field label={tr("grade")}>
              <Select name="grade">
                {SORTED_GRADES.map((code) => <option key={code} value={code}>{gradeName(code)}</option>)}
              </Select>
            </Field>
            <RateInputs />
          </form>
        </RateSection>
        <RateSection title="adminShare" rates={of("AdminShare")} onRemove={remove} percent>
          <PlainForm onSave={(from, value) => save("AdminShare", "Factory", from, value)} />
        </RateSection>
        <RateSection title="taxRate" rates={of("Tax")} onRemove={remove} percent>
          <PlainForm onSave={(from, value) => save("Tax", "", from, value)} />
        </RateSection>
        <RateSection title="bankFeePercent" rates={of("BankFee")} onRemove={remove} percent>
          <PlainForm onSave={(from, value) => save("BankFee", "", from, value)} />
        </RateSection>
      </div>
    </Card>
  );
}

function RateSection({
  title,
  rates,
  name,
  percent,
  plainValue,
  onRemove,
  children,
}: {
  title: DictKey;
  rates: Rate[];
  name?: (key: string) => string;
  percent?: boolean;
  /** Neither money nor a percent. */
  plainValue?: boolean;
  onRemove: (id: number) => Promise<void>;
  children: ReactNode;
}) {
  const { tr } = usePlant();
  return (
    <section className="border-t border-line pt-4">
      <h3 className="mb-3 text-sm font-medium">{tr(title)}</h3>
      {children}
      {rates.length ? (
        <table className="mt-3 w-full text-sm">
          <tbody>
            {rates.map((r) => (
              <tr key={r.id} className="border-t border-line">
                {name ? <td>{name(r.key)}</td> : null}
                <td>{tr("fromDate")} {r.from_date}</td>
                <td>{plainValue ? plain(r.value) : percent ? `${plain(r.value)}%` : <Money value={r.value} />}</td>
                <td className="text-end">
                  <Button type="button" variant="ghost" onClick={() => void onRemove(r.id)}>{tr("delete")}</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}

/** Date, value and the save button of a rate form. */
function RateInputs({ value, onValue }: { value?: string; onValue?: (v: string) => void }) {
  const { tr } = usePlant();
  return (
    <>
      <Field label={tr("fromDate")}><DateInput name="from" defaultValue={todayISO()} /></Field>
      <Field label={tr("value")}>
        {onValue ? (
          <Input name="value" value={value} onChange={(e) => onValue(e.target.value)} inputMode="decimal" required />
        ) : (
          <Input name="value" inputMode="decimal" required />
        )}
      </Field>
      <div className="form-align-end"><Button type="submit">{tr("save")}</Button></div>
    </>
  );
}

function PlainForm({ onSave }: { onSave: (from: string, value: string) => Promise<void> }) {
  return (
    <form
      className="form-grid-pack"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void onSave(String(fd.get("from")), String(fd.get("value")));
      }}
    >
      <RateInputs />
    </form>
  );
}

const MONTH_COSTS = ["ohYard", "ohWages", "ohRepairs", "ohDepreciation", "ohUtilities"] as const satisfies readonly DictKey[];

/** The first rate has no history, so it is worked out from one normal month. */
function OverheadForm({ onSave }: { onSave: (from: string, value: string) => Promise<void> }) {
  const { tr } = usePlant();
  const [value, setValue] = useState("");
  const [month, setMonth] = useState<Record<string, string>>({});
  const typed = (k: string) => typedNumber(month[k] ?? "");
  const total = MONTH_COSTS.reduce((sum, k) => sum + typed(k), 0);
  const tons = typed("ohTons");
  const bad = !Number.isFinite(total) || !Number.isFinite(tons);
  const rate = !bad && tons > 0 ? (total / tons).toFixed(2) : "";
  return (
    <>
      <form
        className="form-grid-pack"
        onSubmit={(e) => {
          e.preventDefault();
          void onSave(String(new FormData(e.currentTarget).get("from")), value);
        }}
      >
        <RateInputs value={value} onValue={setValue} />
      </form>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-ink-soft">{tr("overheadHelper")}</summary>
        <div className="form-grid-pack mt-3">
          {[...MONTH_COSTS, "ohTons" as const].map((k) => (
            <Field key={k} label={tr(k)} error={Number.isFinite(typed(k)) ? null : tr("notANumber")}>
              <Input
                value={month[k] ?? ""}
                onChange={(e) => setMonth((m) => ({ ...m, [k]: e.target.value }))}
                inputMode="decimal"
              />
            </Field>
          ))}
        </div>
        {rate ? (
          <p className="mt-3 flex items-center gap-3">
            <span><Money value={rate} /> {tr("perTonOfWood")}</span>
            <Button type="button" variant="ghost" onClick={() => setValue(rate)}>{tr("useThis")}</Button>
          </p>
        ) : null}
      </details>
    </>
  );
}
