-- A kiln run can be closed, reopened and closed again, and a container can be shipped,
-- unshipped and shipped again. Each of those postings needs its own journal. The old rule
-- allowed one journal per document for ever, so the second close or ship was refused.
-- Every other document still gets one journal: revision stays 1 and a repeat is refused.

alter table journal_entries add column if not exists revision integer not null default 1;
alter table journal_entries drop constraint if exists journal_entries_source_type_source_id_key;
alter table journal_entries drop constraint if exists journal_entries_source_revision_key;
alter table journal_entries add constraint journal_entries_source_revision_key
  unique (source_type, source_id, revision);
