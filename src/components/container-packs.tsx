/** The bags of a container: sizes, counts and grade, and what the store must give for them. */
import { usePlant } from "@/components/plant-state";
import { Button, Field, Input, Select, WeightPair } from "@/components/ui";
import { getContainerPreview } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { EXPORT_GRADES } from "@/lib/plant/types";
import { typedNumber, weightLabel } from "@/lib/plant/units";
import { useEffect, useState } from "react";

export type PackDraft = { packSizeKg: string; bags: string; custom: boolean; gradeId: number | null };

/** The lines that say something. To save them, `read` is savedNumber, which refuses an unclear number. */
export function packLines(lines: PackDraft[], read = typedNumber) {
  return lines
    .map((l) => ({ packSizeKg: String(read(l.packSizeKg)), bags: read(l.bags), gradeId: l.gradeId }))
    .filter((l) => l.bags > 0 && Number(l.packSizeKg) > 0);
}

export const draftOf = (
  packs: { pack_size_kg: string; bags: number; grade_id: number }[],
  sizes: { kg: string }[],
): PackDraft[] =>
  packs.map((p) => ({
    packSizeKg: p.pack_size_kg,
    bags: String(p.bags),
    custom: !sizes.some((s) => Number(s.kg) === Number(p.pack_size_kg)),
    gradeId: p.grade_id,
  }));

export function PackGrid({
  lines,
  setLines,
  locked,
}: {
  lines: PackDraft[];
  setLines: (lines: PackDraft[]) => void;
  /** After shipping the bags are only shown. */
  locked?: boolean;
}) {
  const { tr, boot, lang } = usePlant();
  const packSizes = boot?.packSizes ?? [];
  const grades = EXPORT_GRADES.flatMap((code) => (boot?.grades ?? []).filter((g) => g.code === code));
  const patch = (i: number, next: Partial<PackDraft>) => setLines(lines.map((l, n) => (n === i ? { ...l, ...next } : l)));
  return (
    <div className="form-stack">
      <p className="text-sm font-medium">{tr("pack")}</p>
      {locked ? null : <p className="text-sm text-ink-soft">{tr("containerGradeHint")}</p>}
      {lines.map((line, i) => (
        <div key={i} className="form-grid-pack">
          <Field label={tr("grade")}>
            <Select
              disabled={locked}
              value={String(line.gradeId ?? grades[0]?.id ?? "")}
              onChange={(e) => patch(i, { gradeId: Number(e.target.value) })}
            >
              {grades.map((g) => <option key={g.id} value={g.id}>{locName(lang, g)}</option>)}
            </Select>
          </Field>
          <Field label={tr("packSize")}>
            <Select
              disabled={locked}
              value={line.custom ? "custom" : line.packSizeKg}
              onChange={(e) =>
                patch(i, e.target.value === "custom" ? { custom: true } : { packSizeKg: e.target.value, custom: false })
              }
            >
              {packSizes.map((p) => (
                <option key={p.id} value={p.kg}>{weightLabel(p.kg, "kg", tr("kg"), tr("ton"))}</option>
              ))}
              <option value="custom">{tr("customSize")}</option>
            </Select>
          </Field>
          {line.custom ? (
            <Field label={`${tr("customSize")} (${tr("kg")})`}>
              <Input
                disabled={locked}
                value={line.packSizeKg}
                onChange={(e) => patch(i, { packSizeKg: e.target.value })}
                inputMode="decimal"
              />
            </Field>
          ) : null}
          <Field label={tr("bags")}>
            <Input disabled={locked} value={line.bags} onChange={(e) => patch(i, { bags: e.target.value })} inputMode="numeric" />
          </Field>
          <p className="self-end pb-3 text-sm text-ink-soft">
            {tr("netKg")}:{" "}
            <WeightPair kg={(typedNumber(line.bags) || 0) * (typedNumber(line.packSizeKg) || 0)} kgLabel={tr("kg")} tonLabel={tr("ton")} />
          </p>
        </div>
      ))}
      {locked ? null : (
        <div>
          <Button
            type="button"
            variant="ghost"
            onClick={() =>
              setLines([...lines, { packSizeKg: packSizes[0]?.kg ?? "20.000", bags: "", custom: false, gradeId: null }])
            }
          >
            {tr("addLine")}
          </Button>
        </div>
      )}
    </div>
  );
}

type Need = Awaited<ReturnType<typeof getContainerPreview>>;

/** The kilograms of each grade a container takes, next to what the store has for the day it leaves. */
export function useNeed(lines: PackDraft[], shipDate?: string): Need | null {
  const packed = packLines(lines);
  const key = JSON.stringify(packed);
  const [need, setNeed] = useState<Need | null>(null);
  useEffect(() => {
    let gone = false;
    const wanted = JSON.parse(key) as typeof packed;
    if (!wanted.length) {
      setNeed(null);
      return;
    }
    void getContainerPreview({ data: { lines: wanted, shipDate } })
      .then((n) => !gone && setNeed(n))
      .catch(() => !gone && setNeed(null));
    return () => {
      gone = true;
    };
  }, [key, shipDate]);
  return need;
}

export function NeedText({ need }: { need: Need | null }) {
  const { tr, lang } = usePlant();
  if (!need?.grades.length) return null;
  const kg = (value: string) => weightLabel(value, "kg", tr("kg"), tr("ton"));
  return (
    <div className="span-all text-sm text-ink-soft">
      {need.grades.map((g) => (
        <p key={g.id}>
          {locName(lang, g)}: {tr("needsKilos")} {kg(g.kg)} · {tr("onHand")} {kg(g.onHandKg)}
        </p>
      ))}
      {need.short ? <p className="text-danger">{tr("notEnoughSorted")}</p> : null}
    </div>
  );
}
