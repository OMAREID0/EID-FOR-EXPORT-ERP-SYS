import { createFileRoute } from "@tanstack/react-router";
import { auth } from "@/lib/auth/server";
import { getSql } from "@/lib/db";

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: ({ request }) => auth.handler(request),
      POST: async ({ request }) => {
        const path = new URL(request.url).pathname.toLowerCase();
        if (path.includes("sign-up")) {
          try {
            const sql = await getSql();
            const rows = await sql.query<{ n: number }>(`select count(*)::int as n from "user"`);
            if ((rows[0]?.n ?? 0) > 0) {
              return new Response(JSON.stringify({ message: "Sign-up is closed. Create users from Staff." }), {
                status: 403,
                headers: { "content-type": "application/json" },
              });
            }
          } catch {
            // If the books are not ready, let Better Auth handle the request.
          }
        }
        return auth.handler(request);
      },
    },
  },
});
