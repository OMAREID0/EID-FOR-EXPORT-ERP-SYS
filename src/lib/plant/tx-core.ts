/** One piece of work on the books: all of it is saved, or nothing. */
import type { Q } from "./posting-core.ts";

type Tx = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
export type Books = { transaction: <T>(work: (tx: Tx) => Promise<T>) => Promise<T> };

type Number_ = { name: string; last: string | null };

const numbers = (q: Q) =>
  q<Number_>(
    `select format('%I.%I', schemaname, sequencename) as name, last_value::text as last from pg_sequences
      where schemaname = current_schema()`,
  );

/**
 * A refused document does not use up its number, so invoices are numbered without gaps. The
 * books have one connection, and other work waits for this one, so nobody else took a number.
 */
export async function inOnePiece<T>(books: Books, work: (q: Q) => Promise<T>): Promise<T> {
  return books.transaction(async (tx) => {
    const q: Q = async <R = Record<string, unknown>>(text: string, params: unknown[] = []) =>
      (await tx.query(text, params)).rows as R[];
    const before = new Map((await numbers(q)).map((n) => [n.name, n.last]));
    await q("savepoint piece");
    try {
      return await work(q);
    } catch (e) {
      await q("rollback to savepoint piece");
      for (const now of await numbers(q)) {
        const last = before.get(now.name);
        if (last !== undefined && last !== now.last) {
          await q(`select setval($1::regclass, $2::bigint, $3)`, [now.name, last ?? "1", last !== null]);
        }
      }
      throw e;
    }
  });
}

class Undone<T> extends Error {
  readonly result: T;
  constructor(result: T) {
    super("undone");
    this.result = result;
  }
}

/** The work is undone when `keep` says no, and its answer still comes back. */
export async function unlessRefused<T>(
  run: (work: (q: Q) => Promise<T>) => Promise<T>,
  work: (q: Q) => Promise<T>,
  keep: (result: T) => boolean,
): Promise<T> {
  try {
    return await run(async (q) => {
      const result = await work(q);
      if (!keep(result)) throw new Undone(result);
      return result;
    });
  } catch (e) {
    if (e instanceof Undone) return e.result as T;
    throw e;
  }
}
