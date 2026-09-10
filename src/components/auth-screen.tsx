import { Button, Field, Input } from "@/components/ui";
import { authClient, authEnabled } from "@/lib/auth/client";
import { SignInGate } from "@/lib/auth/gates";
import { getPublicConfig } from "@/lib/plant/api";
import { t, type Lang } from "@/lib/plant/i18n";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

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

export function KilnMark({ subtitle, title }: { subtitle?: string; title?: string }) {
  return (
    <div>
      <p className="font-display text-3xl tracking-tight">{title ?? "Plant Ledger"}</p>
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
      <LoginCard />
    </AuthFrame>
  );
}

function SignedInNote({ lang }: { lang: Lang }) {
  const nav = useNavigate();
  return (
    <div className="form-stack mt-6">
      <p className="text-sm">{t(lang, "actingAs")}</p>
      <Button className="w-full" onClick={() => nav({ to: "/" })}>
        {t(lang, "app")}
      </Button>
    </div>
  );
}

function LoginCard() {
  const [lang, setLang] = useState<Lang>("en");
  useEffect(() => {
    document.documentElement.lang = lang === "ar" ? "ar" : "en";
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }, [lang]);
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <KilnMark title={t(lang, "app")} />
        <button
          type="button"
          className="min-h-11 shrink-0 rounded-full border border-rail-line px-3 text-xs text-rail-muted"
          onClick={() => setLang(lang === "en" ? "ar" : "en")}
        >
          {lang === "en" ? "العربية" : "English"}
        </button>
      </div>
      <SignInGate fallback={<LoginForm lang={lang} />}>
        <SignedInNote lang={lang} />
      </SignInGate>
    </>
  );
}

function LoginForm({ lang }: { lang: Lang }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"in" | "up">("in");
  const [err, setErr] = useState<string | null>(null);
  const [emailErr, setEmailErr] = useState<string | null>(null);
  const [passErr, setPassErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [cfg, setCfg] = useState({ demo: false, signupOpen: true });
  const nav = useNavigate();

  useEffect(() => {
    void getPublicConfig()
      .then((c) => setCfg(c))
      .catch(() => undefined);
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setEmailErr(null);
    setPassErr(null);
    const addr = email.trim();
    if (!addr.includes("@")) {
      setEmailErr(t(lang, "email"));
      setBusy(false);
      return;
    }
    if (password.length < 8) {
      setPassErr(t(lang, "password"));
      setBusy(false);
      return;
    }
    try {
      if (!authEnabled) throw new Error("Sign-in is disabled");
      if (mode === "up") {
        if (!cfg.signupOpen) throw new Error(t(lang, "signupClosed"));
        const r = await authClient.signUp.email({
          email: addr,
          password,
          name: "Plant Admin",
        });
        if (r.error) throw new Error(r.error.message || "Sign up failed");
      } else {
        const r = await authClient.signIn.email({ email: addr, password });
        if (r.error) throw new Error(r.error.message || "Sign in failed");
      }
      nav({ to: "/" });
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="form-stack mt-6">
      {!authEnabled ? <p className="text-sm text-rail-muted">Sign-in is disabled.</p> : null}
      <form onSubmit={submit} className="form-stack">
        <Field label={t(lang, "email")} tone="rail" error={emailErr}>
          <Input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            type="email"
            required
          />
        </Field>
        <Field label={t(lang, "password")} tone="rail" error={passErr}>
          <div className="relative">
            <Input
              type={showPw ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
            <button
              type="button"
              className="absolute inset-e-2 top-1/2 -translate-y-1/2 text-xs text-ink-faint"
              onClick={() => setShowPw((v) => !v)}
            >
              {showPw ? t(lang, "hidePassword") : t(lang, "showPassword")}
            </button>
          </div>
        </Field>
        {err ? <p className="text-sm text-ember">{err}</p> : null}
        {cfg.demo ? <p className="text-xs text-rail-muted">{t(lang, "demoLoginHint")}</p> : null}
        <Button type="submit" className="w-full" disabled={busy}>
          {mode === "in" ? t(lang, "signIn") : t(lang, "createAdmin")}
        </Button>
        {cfg.signupOpen ? (
          <button
            type="button"
            className="w-full text-center text-xs text-rail-muted"
            onClick={() => setMode(mode === "in" ? "up" : "in")}
          >
            {mode === "in" ? t(lang, "firstAdminHint") : t(lang, "haveAccount")}
          </button>
        ) : (
          <p className="text-center text-xs text-rail-muted">{t(lang, "signupClosed")}</p>
        )}
      </form>
    </div>
  );
}
