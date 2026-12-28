import { chooseLang, errorText, useLang } from "@/components/language";
import { Button, Field, Input } from "@/components/ui";
import { authClient, authEnabled, rememberBearer } from "@/lib/auth/client";
import { SignInGate } from "@/lib/auth/gates";
import { loginToEmail } from "@/lib/auth/sole-admin";
import { getSignInPage, saveFirstPassword } from "@/lib/plant/api";
import { t, type Lang } from "@/lib/plant/i18n";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <main className="relative grid min-h-dvh place-items-center bg-soot px-6 text-bone">
      <div className="pointer-events-none absolute inset-0 kiln-grid opacity-[0.18]" />
      <div className="nk-card relative w-full max-w-sm rounded-[16px] p-6 md:p-8">
        {children}
      </div>
    </main>
  );
}

function KilnMark({ subtitle }: { subtitle?: string }) {
  const lang = useLang();
  return (
    <div>
      <p dir="ltr" className="nk-hero-title font-display text-4xl text-bone rtl:text-right">
        eid <em>erp</em>
      </p>
      <p className="nk-hero-sub mt-3 max-w-[62ch] text-base text-clay">{t(lang, "tagline")}</p>
      {subtitle ? <p className="mt-3 text-sm text-mist">{subtitle}</p> : null}
    </div>
  );
}

/** First paint while the session resolves — always contains visible title text. */
export function AuthSplash() {
  const lang = useLang();
  return (
    <AuthFrame>
      <KilnMark subtitle={t(lang, "openingBooks")} />
      <div className="mt-6 h-1 overflow-hidden rounded-[2px] bg-ash">
        <div className="nk-splash-bar h-full w-1/3 rounded-[2px] bg-ember" />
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
  const lang = useLang();
  return (
    <>
      <KilnMark />
      <SignInGate fallback={<LoginForm lang={lang} />}>
        <SignedInNote lang={lang} />
      </SignInGate>
      <button type="button" className="mt-6 text-sm text-clay hover:text-bone" onClick={() => chooseLang(lang === "ar" ? "en" : "ar")}>
        {lang === "ar" ? "English" : "العربية"}
      </button>
    </>
  );
}

const NOT_REACHED = "Sign-in did not reach the books. Try again.";

async function signIn(email: string, password: string) {
  if (!authEnabled) throw new Error("Sign-in is disabled");
  let r = await authClient.signIn.email({ email, password });
  const first = r.error as { message?: string; status?: number } | null;
  if (first && (first.message === "HTTPError" || first.status === 500)) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    r = await authClient.signIn.email({ email, password });
  }
  if (r.error) {
    const raw = r.error.message || "";
    throw new Error(raw && raw !== "HTTPError" ? raw : NOT_REACHED);
  }
  const token = (r.data as { token?: string } | null)?.token;
  if (token) rememberBearer(token);
}

const whyNot = (ex: unknown) => {
  const raw = ex instanceof Error ? ex.message : "";
  return errorText(raw && raw !== "HTTPError" ? raw : NOT_REACHED);
};

type PageState = Awaited<ReturnType<typeof getSignInPage>>;

/** The first time on a PC there is no password yet, so he chooses one. */
function LoginForm({ lang }: { lang: Lang }) {
  /** Undefined until the books are open, which takes some seconds the first time. */
  const [page, setPage] = useState<PageState | null>();
  useEffect(() => {
    void getSignInPage().then(setPage).catch(() => setPage(null));
  }, []);
  if (page === undefined) return <p className="mt-6 text-sm">{t(lang, "openingBooks")}</p>;
  if (page?.firstTime) return <FirstPassword lang={lang} username={page.username} />;
  return <SignInForm lang={lang} only={page?.username ?? ""} />;
}

function FirstPassword({ lang, username }: { lang: Lang; username: string }) {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const differ = !password.startsWith(again);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (password !== again) {
      setErr(t(lang, "passwordsDiffer"));
      return;
    }
    setBusy(true);
    try {
      await saveFirstPassword({ data: { password } });
      await signIn(loginToEmail(username)!, password);
      nav({ to: "/" });
    } catch (ex) {
      setErr(whyNot(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="form-stack mt-6">
      <p className="text-sm">{t(lang, "firstTimeHere")} {t(lang, "passwordRule")}</p>
      <Field label={t(lang, "username")} tone="rail">
        <Input value={username} readOnly dir="ltr" autoComplete="username" />
      </Field>
      <Field label={t(lang, "password")} tone="rail">
        <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} required />
      </Field>
      <Field label={t(lang, "passwordAgain")} tone="rail" error={differ ? t(lang, "passwordsDiffer") : null}>
        <Input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
      </Field>
      {err ? <p className="text-sm text-ember">{err}</p> : null}
      <Button type="submit" className="w-full" disabled={busy}>{t(lang, "startUsing")}</Button>
    </form>
  );
}

/** There is one user, so his name is there already and he types the password. */
function SignInForm({ lang, only }: { lang: Lang; only: string }) {
  const [username, setUsername] = useState(only);
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [userErr, setUserErr] = useState<string | null>(null);
  const [passErr, setPassErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setUserErr(null);
    setPassErr(null);
    const email = loginToEmail(username);
    if (!email) {
      setUserErr(t(lang, "unknownAccount"));
      setBusy(false);
      return;
    }
    if (password.length < 6) {
      setPassErr(t(lang, "password"));
      setBusy(false);
      return;
    }
    try {
      await signIn(email, password);
      nav({ to: "/" });
    } catch (ex) {
      setErr(whyNot(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="form-stack mt-6">
      {!authEnabled ? <p className="text-sm text-rail-muted">{errorText("Sign-in is disabled")}</p> : null}
      <form onSubmit={submit} className="form-stack">
        <Field label={t(lang, "username")} tone="rail" error={userErr}>
          <Input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            type="text"
            dir="ltr"
            required
          />
        </Field>
        <Field label={t(lang, "password")} tone="rail" error={passErr}>
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            spellCheck={false}
            autoFocus
            required
          />
        </Field>
        {err ? <p className="text-sm text-ember">{err}</p> : null}
        <Button type="submit" className="w-full" disabled={busy}>
          {t(lang, "signIn")}
        </Button>
        <p className="text-xs text-mist">{t(lang, "soleAdminNote")}</p>
      </form>
    </div>
  );
}
