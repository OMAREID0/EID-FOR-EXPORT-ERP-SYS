import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, Select, todayISO } from "@/components/ui";
import { getAttendanceDay, saveLabor } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/attendance")({ component: Page });

function Page() {
  return (
    <AppShell>
      <AttendanceInner />
    </AppShell>
  );
}

function AttendanceInner() {
  const { tr, allow } = usePlant();
  const [docDate, setDocDate] = useState(todayISO());
  const [data, setData] = useState<Awaited<ReturnType<typeof getAttendanceDay>> | null>(null);

  async function load(d = docDate) {
    setData(await getAttendanceDay({ data: { docDate: d } }));
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docDate]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="font-display text-3xl">{tr("todayAttendance")}</h1>
        <Field label={tr("docDate")}>
          <Input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} />
        </Field>
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">{tr("worker")}</th>
              <th>{tr("attendance")}</th>
              {allow("seeMoney") ? <th>{tr("amount")}</th> : null}
              <th></th>
            </tr>
          </thead>
          <tbody>
            {(data?.workers ?? []).map((w) => (
              <Row key={w.id} w={w} docDate={docDate} batches={data?.openBatches ?? []} onSaved={() => void load()} />
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

function Row({
  w,
  docDate,
  batches,
  onSaved,
}: {
  w: {
    id: number;
    name: string;
    attendance: string | null;
    bonus: string | null;
    deduction: string | null;
    batch_id: number | null;
  };
  docDate: string;
  batches: { id: number; chamber: string }[];
  onSaved: () => void;
}) {
  const { tr, allow } = usePlant();
  const [attendance, setAttendance] = useState(w.attendance ?? "Full");
  const [bonus, setBonus] = useState(w.bonus ?? "0");
  const [deduction, setDeduction] = useState(w.deduction ?? "0");
  const [batchId, setBatchId] = useState<string>(w.batch_id ? String(w.batch_id) : "");
  return (
    <tr className="border-t border-line">
      <td className="py-2">{w.name}</td>
      <td>
        <Select value={attendance} onChange={(e) => setAttendance(e.target.value)}>
          <option value="Full">{tr("full")}</option>
          <option value="Half">{tr("half")}</option>
          <option value="Absent">{tr("absent")}</option>
        </Select>
      </td>
      {allow("seeMoney") ? (
        <td>
          <div className="flex gap-1">
            <Input className="w-20" value={bonus} onChange={(e) => setBonus(e.target.value)} placeholder="+" />
            <Input className="w-20" value={deduction} onChange={(e) => setDeduction(e.target.value)} placeholder="-" />
          </div>
        </td>
      ) : null}
      <td>
        <div className="flex gap-2">
          <Select value={batchId} onChange={(e) => setBatchId(e.target.value)}>
            <option value="">—</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                B{b.id} {b.chamber}
              </option>
            ))}
          </Select>
          <Button
            type="button"
            onClick={async () => {
              try {
                await saveLabor({
                  data: {
                    docDate,
                    workerId: w.id,
                    attendance: attendance as "Full" | "Half" | "Absent",
                    bonus,
                    deduction,
                    chamberId: null,
                    batchId: batchId ? Number(batchId) : null,
                    notes: "",
                  },
                });
                toast.success(tr("success"));
                onSaved();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : "Error");
              }
            }}
          >
            {tr("save")}
          </Button>
        </div>
      </td>
    </tr>
  );
}
