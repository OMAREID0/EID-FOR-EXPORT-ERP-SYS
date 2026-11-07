# Release 1 — Fiscal Periods & Posting Guards

**Branch:** production-hardening  
**Baseline:** 9a7b3e8  
**Date:** 2026-10-31

## Changes

1. **Migration 0014_fiscal_periods.sql**
   - `fiscal_years` and `fiscal_periods` tables
   - Status: Open / SoftClosed / HardClosed
   - Default FY2026 monthly periods seeded

2. **src/lib/plant/periods.ts**
   - `assertPeriodOpen` — rejects SoftClosed and HardClosed
   - `closePeriod` / `reopenPeriod` with audit log entries
   - `NO_PERIOD` when no period covers the date

3. **src/lib/plant/posting-core.ts**
   - `postJournal` now calls `assertPeriodOpen` before writing
   - Audit log entry written for every journal post

4. **src/lib/plant/audit.ts**
   - Shared `writeAudit` helper

5. **src/lib/plant/periods.test.ts**
   - 5 tests covering open, soft-closed, hard-closed, missing period, and reopen
   - All passing

## Rollback

```bash
git checkout main
# Drop fiscal_periods / fiscal_years if migration was applied
```

## Known Limitations

- Period management APIs are not yet exposed in the UI
- Existing postings before migration are not retroactively validated
- Full immutability of posted documents (no cascade deletes, formal reversal documents) is Release 1b
- Audit log is append-only by application convention; DB-level triggers not yet added

## Next (Release 1b)

- Formal document lifecycle (Draft → Validated → Posted → Reversed)
- Reversal document type with double-reversal prevention
- Disable destructive book-reset in production builds
- DB triggers to reject UPDATE/DELETE on posted journal lines
