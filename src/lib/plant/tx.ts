import { dbSource, getPglite, getSql } from "@/lib/db";
import type { Q } from "./posting";
import { type Books, inOnePiece, unlessRefused } from "./tx-core";

export async function getQ(): Promise<Q> {
  const sql = await getSql();
  return (text, params = []) => sql.query(text, params);
}

export async function withTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  if (dbSource === "pglite") return inOnePiece((await getPglite()) as Books, fn);

  const { Pool } = await import("pg");
  const pool = getNeonPool(Pool);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const q: Q = async <R = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      const r = await client.query(text, params);
      return r.rows as R[];
    };
    const result = await fn(q);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }
}

/** Like withTx, but the work is undone when `keep` says no. Its answer comes back all the same. */
export function withTxIf<T>(fn: (q: Q) => Promise<T>, keep: (result: T) => boolean): Promise<T> {
  return unlessRefused(withTx<T>, fn, keep);
}

type PoolCtor = typeof import("pg").Pool;
let poolMemo: InstanceType<PoolCtor> | undefined;

function getNeonPool(Pool: PoolCtor) {
  poolMemo ??= new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 4,
  });
  return poolMemo;
}
