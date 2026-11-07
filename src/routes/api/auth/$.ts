import { createFileRoute } from "@tanstack/react-router";
import { auth } from "@/lib/auth/server";
import { closedAuthDecision, loginToEmail } from "@/lib/auth/sole-admin";
import { ensureSoleAdmin } from "@/lib/auth/sole-admin.server";
import { noteSignInFailure, noteSignInSuccess, signInRetryMs } from "@/lib/auth/sign-in-lockout";

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: ({ request }) => auth.handler(request),
      POST: async ({ request }) => {
        try {
        const url = new URL(request.url);
        const type = request.headers.get("content-type") ?? "";
        const parsed = type.includes("application/json")
          ? await request.clone().json().catch(() => null)
          : null;
        const body =
          parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as { email?: unknown; username?: unknown })
            : null;
        const closed = closedAuthDecision(url.pathname, body);
        if (closed) {
          return new Response(JSON.stringify({ message: closed.message }), {
            status: closed.status,
            headers: { "content-type": "application/json" },
          });
        }
        let next = request;
        if (url.pathname.toLowerCase().includes("sign-in")) {
          const lockKey = loginToEmail(String(body?.email ?? body?.username ?? "")) ?? "unknown";
          const retryMs = signInRetryMs(lockKey);
          if (retryMs > 0) {
            return new Response(JSON.stringify({ message: "Too many sign-in attempts. Wait and try again." }), {
              status: 429,
              headers: { "content-type": "application/json", "retry-after": String(Math.ceil(retryMs / 1000)) },
            });
          }
          await ensureSoleAdmin();
          const mapped = loginToEmail(String(body?.email ?? body?.username ?? ""));
          if (mapped && body && String(body.email ?? "").toLowerCase() !== mapped) {
            const headers = new Headers(request.headers);
            headers.delete("content-length");
            next = new Request(request.url, {
              method: "POST",
              headers,
              body: JSON.stringify({ ...body, email: mapped }),
            });
          }
        }
        const response = await auth.handler(next);
        if (url.pathname.toLowerCase().includes("sign-in")) {
          const lockKey = loginToEmail(String(body?.email ?? body?.username ?? "")) ?? "unknown";
          if (response.status === 401 || response.status === 403) noteSignInFailure(lockKey);
          else if (response.ok) noteSignInSuccess(lockKey);
        }
        return response;
        } catch (e) {
          const message =
            e instanceof Error && e.message && e.message !== "HTTPError" && !e.message.includes("PLANT_ADMIN_PASSWORD")
              ? e.message
              : "Sign-in did not reach the books. Try again.";
          console.error("[auth] sign-in failed:", e);
          return new Response(JSON.stringify({ message }), {
            status: 500,
            headers: { "content-type": "application/json" },
          });
        }
      },
    },
  },
});
