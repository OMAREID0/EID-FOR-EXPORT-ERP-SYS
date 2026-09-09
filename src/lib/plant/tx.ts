import { dbSource, getPglite, getSql } from "@/lib/db";
import type { Q } from "./posting";

export async function getQ(): Promise<Q> {
  const sql = await getSql();
  return (text, params = []) => sql.query(text, params);
}

export async function withTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  if (dbSource === "pglite") {
    const pg = await getPglite();
    return pg.transaction(async (tx) => {
      const q: Q = async <R = Record<string, unknown>>(text: string, params: unknown[] = []) => {
        const r = await tx.query(text, params);
        return r.rows as R[];
      };
      return fn(q);
    });
  }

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

type PoolCtor = typeof import("pg").Pool;
let poolMemo: InstanceType<PoolCtor> | undefined;

function getNeonPool(Pool: PoolCtor) {
  poolMemo ??= new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 4,
  });
  return poolMemo;
}
