/** The page of the first day: what the factory had, starting the books, and emptying them after a test. */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, fail } from "./api-shared";
import { backupSoon, emptyAfterBackup } from "./backup-run";
import { dayLists } from "./daily";
import { type DayBody, OPENING_SECTIONS } from "./day-rows";
import { localTodayISO } from "./dates";
import { letCountsStand } from "./counts";
import {
  assertNotPosted,
  correctFirstBalance,
  correctFirstStock,
  type OpeningPage,
  openingItems,
  openingState,
  openingWorth,
  postOpeningPage,
  readOpeningPage,
  saveOpeningPage,
  typedStock,
} from "./opening-stock";
import { getQ, withTx, withTxIf } from "./tx";

const pageZ = z.object({
  rows: z.array(z.record(z.string(), z.string()).and(z.object({ key: z.string() }))),
  book: z.string(),
  page: z.string(),
});
const bodyZ = z.partialRecord(z.enum(OPENING_SECTIONS), pageZ);
const typedZ = z.object({ docDate: z.string(), body: bodyZ });

export const getOpening = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "openings");
      const state = await openingState(q);
      return {
        state,
        draft: (await readOpeningPage(q)).draft,
        items: await openingItems(q),
        typed: await typedStock(q),
        worth: state.startedOn ? await openingWorth(q, state.startedOn.slice(0, 10)) : null,
        lists: await dayLists(q, localTodayISO()),
      };
    } catch (e) {
      fail(e);
    }
  });

export const saveOpeningDraft = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ day: z.string(), body: bodyZ }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actor(q, context.userId, "openings");
        const page = await readOpeningPage(q);
        await saveOpeningPage(q, { ...page, draft: { day: data.day, body: data.body as DayBody } } satisfies OpeningPage);
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

/** Posts the page and takes it back again, to see what would happen. */
export const checkOpening = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(typedZ)
  .handler(async ({ context, data }) => {
    try {
      return await withTxIf(
        async (q) => {
          const s = await actor(q, context.userId, "openings");
          return postOpeningPage(q, { ...data, body: data.body as DayBody, createdBy: s.userId });
        },
        () => false,
      );
    } catch (e) {
      fail(e);
    }
  });

export const saveOpeningPosted = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(typedZ)
  .handler(async ({ context, data }) => {
    try {
      const posted = (result: { problems: unknown[] }) => result.problems.length === 0;
      const done = await withTxIf(async (q) => {
        const s = await actor(q, context.userId, "openings");
        const body = data.body as DayBody;
        await assertNotPosted(q, body);
        return postOpeningPage(q, { ...data, body, createdBy: s.userId });
      }, posted);
      if (posted(done)) backupSoon();
      return done;
    } catch (e) {
      fail(e);
    }
  });

export const saveFirstBalance = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number(), amount: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "openings");
        return correctFirstBalance(q, { ...data, createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveFirstStock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number(), quantity: z.string(), price: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "openings");
        return letCountsStand(q, s.userId, () => correctFirstStock(q, { ...data, createdBy: s.userId }));
      });
    } catch (e) {
      fail(e);
    }
  });

/** After a test: the documents go, and the names, prices and settings stay. The books are saved first. */
export const saveEmptyBooks = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      const s = await actor(q, context.userId, "openings");
      return { file: await emptyAfterBackup(s.userId) };
    } catch (e) {
      fail(e);
    }
  });
