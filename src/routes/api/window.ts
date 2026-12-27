import { createFileRoute } from "@tanstack/react-router";
import { closeBooks, ensureDbReady } from "@/lib/db";
import { lastBooks, putLastBack, runBackup } from "@/lib/plant/backup-run";

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

const ANSWERS: Record<string, () => Promise<object>> = {
  /** Whether the books open. When they do not: why, and the last backup of them. */
  open: () => ensureDbReady().then(() => ({ ok: true }), (e) => ({ ok: false, error: reason(e), backup: lastBooks() })),
  /** The last backup before the window closes. */
  backup: async () => ({ error: (await runBackup({ onlyIfChanged: true })).error }),
  /** The end. Books that were closed need no repair at the next start. */
  end: async () => {
    await closeBooks();
    setTimeout(() => process.exit(0), 100);
    return { ok: true };
  },
  /** The last backup in the place of books that did not open. */
  putBack: () => putLastBack().then((backup) => ({ ok: true, backup }), (e) => ({ ok: false, error: reason(e) })),
};

/**
 * What the desktop window asks the books. It knows the token of this run, which nobody else has,
 * so it works without a sign-in too.
 */
export const Route = createFileRoute("/api/window")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const token = process.env.PLANT_WINDOW_TOKEN;
        const answer = ANSWERS[new URL(request.url).searchParams.get("ask") ?? ""];
        if (!answer || !token || request.headers.get("x-window-token") !== token) return new Response("Not found", { status: 404 });
        return Response.json(await answer());
      },
    },
  },
});
