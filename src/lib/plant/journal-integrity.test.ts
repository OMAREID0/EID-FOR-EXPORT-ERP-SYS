import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeTestDb } from "./test-db.ts";
import { PlantError } from "./errors.ts";
import {
  accountBalance,
  postJournal,
  postTreasury,
  reverseEntries,
  reverseJournal,
  walletBalance,
  type JournalLine,
} from "./posting.ts";
import { ACCOUNTS } from "./types.ts";

const makeDb = makeTestDb;

const lines = (): JournalLine[] => [
  { account: ACCOUNTS.CashVault, debit: 1000n, credit: 0n },
  { account: ACCOUNTS.EquityOpen, debit: 0n, credit: 1000n },
];

describe("posted journal integrity", () => {
  it("rejects a direct edit and a direct delete of a posted journal", async () => {
    const { q } = await makeDb();
    const id = await postJournal(q, {
      sourceType: "opening",
      sourceId: 1,
      docDate: "2026-03-01",
      createdBy: "test",
      memo: "open",
      lines: lines(),
    });
    await assert.rejects(() => q(`update journal_entries set memo = 'tamper' where id = $1`, [id]));
    await assert.rejects(() => q(`delete from journal_entries where id = $1`, [id]));
    await assert.rejects(() => q(`update journal_lines set debit = 1 where entry_id = $1`, [id]));
  });

  it("posts a linked reversal once and keeps the original", async () => {
    const { q } = await makeDb();
    const id = await postJournal(q, {
      sourceType: "opening",
      sourceId: 2,
      docDate: "2026-03-02",
      createdBy: "test",
      memo: "open",
      lines: lines(),
    });
    const rev = await reverseJournal(q, {
      entryId: id,
      docDate: "2026-03-03",
      createdBy: "test",
      reason: "wrong amount",
    });
    const original = (
      await q<{ reversed_by_id: number }>(`select reversed_by_id from journal_entries where id = $1`, [id])
    )[0]!;
    assert.equal(Number(original.reversed_by_id), rev);
    const swapped = await q<{ debit: string; credit: string }>(
      `select debit::text, credit::text from journal_lines where entry_id = $1 order by id`,
      [rev],
    );
    assert.equal(swapped[0]!.credit, "10.00");
    assert.equal(swapped[1]!.debit, "10.00");
    await assert.rejects(
      () => reverseJournal(q, { entryId: id, docDate: "2026-03-04", createdBy: "test", reason: "again" }),
      (err: unknown) => err instanceof PlantError && err.code === "ALREADY_REVERSED",
    );
    await assert.rejects(
      () => reverseJournal(q, { entryId: rev, docDate: "2026-03-04", createdBy: "test", reason: "undo undo" }),
      (err: unknown) => err instanceof PlantError && err.code === "CANNOT_REVERSE_REVERSAL",
    );
  });

  it("takes a document back with its cash, and only once", async () => {
    const { q } = await makeDb();
    const doc = { sourceType: "Expense", sourceId: 9, docDate: "2026-03-06", createdBy: "test" };
    await postJournal(q, { ...doc, memo: "cash in", lines: lines() });
    await postTreasury(q, { ...doc, direction: "Inflow", wallet: "Vault", amount: 1000n, description: "" });
    const back = { ...doc, docDate: "2026-03-07", reason: "wrong amount" };
    await reverseEntries(q, back);
    await reverseEntries(q, back);
    assert.equal(await accountBalance(q, ACCOUNTS.CashVault), 0n);
    assert.equal((await q(`select 1 from journal_entries`)).length, 2);
    assert.equal(await walletBalance(q, "Vault"), 0n);
  });

  it("rejects a posting into a hard-closed period", async () => {
    const { q } = await makeDb();
    await q(`update fiscal_periods set status = 'HardClosed' where code = '2026-03'`);
    await assert.rejects(
      () =>
        postJournal(q, {
          sourceType: "opening",
          sourceId: 3,
          docDate: "2026-03-10",
          createdBy: "test",
          memo: "late",
          lines: lines(),
        }),
      (err: unknown) => err instanceof PlantError && err.code === "PERIOD_HARD_CLOSED",
    );
  });
});
