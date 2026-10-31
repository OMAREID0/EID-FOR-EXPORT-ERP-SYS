import { createFileRoute } from "@tanstack/react-router";
import { auth } from "@/lib/auth/server";
import { closedAuthDecision, loginToEmail } from "@/lib/auth/sole-admin";
import { ensureSoleAdmin } from "@/lib/auth/sole-admin.server";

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
        return auth.handler(next);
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
