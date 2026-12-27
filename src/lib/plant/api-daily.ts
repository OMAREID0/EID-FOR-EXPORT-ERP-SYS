/** The day page: its draft, the check, posting, and which days are typed. */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, fail } from "./api-shared";
import { backupSoon } from "./backup-run";
import { closeDraft, dayFigures, dayLists, dayStatuses, markNoWork, postDay, saveDraft } from "./daily";
import { DAY_SECTIONS, type DayBody } from "./day-rows";
import { openingState } from "./opening-stock";
import { getQ, withTx, withTxIf } from "./tx";

const pageZ = z.object({
  rows: z.array(z.record(z.string(), z.string()).and(z.object({ key: z.string() }))),
  book: z.string(),
  page: z.string(),
});
const dayZ = z.object({ docDate: z.string(), body: z.partialRecord(z.enum(DAY_SECTIONS), pageZ) });

const monthOf = (day: string) => {
  const [year, month] = day.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${day.slice(0, 7)}-01`, to: `${day.slice(0, 7)}-${String(last).padStart(2, "0")}` };
};

export const getDay = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ docDate: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "daily");
      const [draft] = await q<{ body: DayBody }>(
        `select body from day_drafts where doc_date = $1 and status = 'Draft'`,
        [data.docDate],
      );
      const { from, to } = monthOf(data.docDate);
      return {
        draft: draft?.body ?? null,
        lists: await dayLists(q, data.docDate),
        figures: await dayFigures(q, data.docDate),
        month: await dayStatuses(q, from, to),
        /** The first day of the books, once they were started. */
        first: (await openingState(q)).startedOn?.slice(0, 10) ?? "",
      };
    } catch (e) {
      fail(e);
    }
  });

export const saveDay = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(dayZ)
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "daily");
        await saveDraft(q, { ...data, body: data.body as DayBody, createdBy: s.userId });
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

/** Posts the day and takes it back again, to see what would happen. */
export const checkDay = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(dayZ)
  .handler(async ({ context, data }) => {
    try {
      return await withTxIf(
        async (q) => {
          const s = await actor(q, context.userId, "daily");
          return postDay(q, { ...data, body: data.body as DayBody, createdBy: s.userId });
        },
        () => false,
      );
    } catch (e) {
      fail(e);
    }
  });

export const saveDayPosted = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(dayZ)
  .handler(async ({ context, data }) => {
    try {
      const posted = (result: { problems: unknown[] }) => result.problems.length === 0;
      const day = await withTxIf(async (q) => {
        const s = await actor(q, context.userId, "daily");
        const args = { ...data, body: data.body as DayBody, createdBy: s.userId };
        await closeDraft(q, args);
        return postDay(q, args);
      }, posted);
      if (posted(day)) backupSoon();
      return day;
    } catch (e) {
      fail(e);
    }
  });

export const saveNoWork = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ days: z.array(z.string()), noWork: z.boolean() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "daily");
        await markNoWork(q, { ...data, createdBy: s.userId });
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });
