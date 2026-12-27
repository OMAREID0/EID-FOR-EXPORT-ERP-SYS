import { createFileRoute } from "@tanstack/react-router";
import { runBackup } from "@/lib/plant/backup-run";

/**
 * The desktop window asks for a last backup before it closes. It knows the token of this run,
 * which nobody else has, so it works on the sign-in page too.
 */
export const Route = createFileRoute("/api/closing")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const token = process.env.PLANT_CLOSE_TOKEN;
        if (!token || request.headers.get("x-close-token") !== token) return new Response("Not found", { status: 404 });
        const { error } = await runBackup({ onlyIfChanged: true });
        return Response.json({ error });
      },
    },
  },
});
