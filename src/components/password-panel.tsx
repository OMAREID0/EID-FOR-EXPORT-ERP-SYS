/** Settings: a new password, typed after the one he has now. */
import { useSave } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input } from "@/components/ui";
import { savePassword } from "@/lib/plant/api";
import { useState } from "react";
import { toast } from "sonner";

const EMPTY = { current: "", password: "", again: "" };

export function PasswordPanel() {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const [typed, setTyped] = useState(EMPTY);
  const box = (name: keyof typeof EMPTY, autoComplete: string) => (
    <Input
      type="password"
      autoComplete={autoComplete}
      required
      value={typed[name]}
      onChange={(e) => setTyped((old) => ({ ...old, [name]: e.target.value }))}
    />
  );
  return (
    <Card>
      <h2 className="font-medium">{tr("changePassword")}</h2>
      <form
        className="form-grid mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save(async () => {
            if (typed.password !== typed.again) throw new Error(tr("passwordsDiffer"));
            await savePassword({ data: { current: typed.current, password: typed.password } });
            setTyped(EMPTY);
            toast.success(tr("passwordChanged"));
          });
        }}
      >
        <Field label={tr("passwordNow")}>{box("current", "current-password")}</Field>
        <Field label={tr("newPassword")}>{box("password", "new-password")}</Field>
        <Field label={tr("passwordAgain")}>{box("again", "new-password")}</Field>
        <div className="form-actions span-all">
          <Button type="submit" disabled={busy}>{tr("save")}</Button>
        </div>
      </form>
    </Card>
  );
}
