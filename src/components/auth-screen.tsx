import { Button, Field, Input } from "@/components/ui";
import { GROK_PROVIDERS, authClient, authEnabled, signIn } from "@/lib/auth/client";
import { SignInGate } from "@/lib/auth/gates";
import { useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent, type ReactNode } from "react";

const DEMO_EMAIL = "admin@plant.local";
const DEMO_PASSWORD = "ChangeMe!2026";

export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <main className="relative grid min-h-dvh place-items-center bg-rail px-4 text-rail-fg">
      <div className="pointer-events-none absolute inset-0 kiln-grid opacity-[0.18]" />
      <div className="relative w-full max-w-sm rounded-[var(--radius-xl)] border border-rail-line bg-rail-raised p-6 shadow-[var(--shadow-card)]">
        {children}
      </div>
    </main>
  );
}

export function KilnMark({ subtitle }: { subtitle?: string }) {
  return (
    <div>
      <p className="font-display text-3xl tracking-tight">Plant Ledger</p>
      <p className="mt-1 text-sm text-rail-muted">دفتر المصنع — kiln, wood, charcoal, cash</p>
      {subtitle ? <p className="mt-3 text-sm text-rail-muted">{subtitle}</p> : null}
    </div>
  );
}

/** First paint while the session resolves — always contains visible title text. */
export function AuthSplash() {
  return (
    <AuthFrame>
      <KilnMark subtitle="Opening the kiln books…" />
      <div className="mt-6 h-1.5 overflow-hidden rounded-full bg-rail">
        <div className="h-full w-1/3 animate-pulse rounded-full bg-ember" />
      </div>
    </AuthFrame>
  );
}

export function AuthScreen() {
  return (
    <AuthFrame>
      <KilnMark />
      <SignInGate fallback={<LoginForm />}>
        <SignedInNote />
      </SignInGate>
    </AuthFrame>
  );
}

function SignedInNote() {
  const nav = useNavigate();
  return (
    <div className="mt-6 space-y-3">
      <p className="text-sm">You are signed in.</p>
      <Button className="w-full" onClick={() => nav({ to: "/" })}>
        Open plant
      </Button>
    </div>
  );
}

function LoginForm() {
  const [email, setEmail] = useState(DEMO_EMAIL);
  const [password, setPassword] = useState(DEMO_PASSWORD);
  const [mode, setMode] = useState<"in" | "up">("in");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const addr = email.trim() === "admin" ? DEMO_EMAIL : email.trim();
    try {
      if (!authEnabled) throw new Error("Sign-in is disabled");
      if (mode === "up") {
        const r = await authClient.signUp.email({
          email: addr,
          password,
          name: "Plant Admin",
        });
        if (r.error) throw new Error(r.error.message || "Sign up failed");
      } else {
        const r = await authClient.signIn.email({ email: addr, password });
        if (r.error) {
          if (addr === DEMO_EMAIL) {
            const up = await authClient.signUp.email({
              email: addr,
              password,
              name: "Plant Admin",
            });
            if (!up.error) {
              nav({ to: "/" });
              return;
            }
          }
          throw new Error(r.error.message || "Sign in failed");
        }
      }
      nav({ to: "/" });
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6 space-y-4">
      {authEnabled ? (
        GROK_PROVIDERS.map((p) => (
          <Button
            key={p.providerId}
            type="button"
            variant="rail"
            className="w-full"
            onClick={() => signIn(p.providerId, { callbackURL: "/" })}
          >
            Continue with {p.label}
          </Button>
        ))
      ) : (
        <p className="text-sm text-rail-muted">Sign-in is disabled.</p>
      )}
      <div className="h-px bg-rail-line" />
      <form onSubmit={submit} className="space-y-3">
        <Field label="Email" tone="rail">
          <Input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
        </Field>
        <Field label="Password" tone="rail">
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </Field>
        {err ? <p className="text-sm text-ember">{err}</p> : null}
        <Button type="submit" className="w-full" disabled={busy}>
          {mode === "in" ? "Sign in with email" : "Create plant admin"}
        </Button>
        <button
          type="button"
          className="w-full text-center text-xs text-rail-muted"
          onClick={() => setMode(mode === "in" ? "up" : "in")}
        >
          {mode === "in" ? "Need the first admin account? Create it" : "Have an account? Sign in"}
        </button>
        <p className="text-xs text-rail-muted">Default admin: {DEMO_EMAIL} / {DEMO_PASSWORD}</p>
      </form>
    </div>
  );
}
