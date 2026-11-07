-- Posted journals and the audit log are append-only (GL immutability, AUD append-only).
-- Ordinary sessions cannot update or delete them. Restore and demo wipe set
-- app.maintenance = on for the session, which is the only bypass.

alter table journal_entries
  add column if not exists reversal_of_id integer references journal_entries(id),
  add column if not exists reversed_by_id integer;

create unique index if not exists journal_entries_one_reversal
  on journal_entries (reversal_of_id)
  where reversal_of_id is not null;

alter table journal_lines drop constraint if exists journal_lines_entry_id_fkey;
alter table journal_lines
  add constraint journal_lines_entry_id_fkey
  foreign key (entry_id) references journal_entries(id) on delete restrict;

create or replace function plant_guard_journal_entry()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('app.maintenance', true), '') = 'on' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'IMMUTABLE: posted journals cannot be deleted';
  end if;
  if old.reversed_by_id is null
     and new.reversed_by_id is not null
     and new.source_type = old.source_type
     and new.source_id = old.source_id
     and new.doc_date = old.doc_date
     and new.memo = old.memo
     and new.created_by = old.created_by
     and new.reversal_of_id is not distinct from old.reversal_of_id then
    return new;
  end if;
  raise exception 'IMMUTABLE: posted journals cannot be edited';
end;
$$;

create or replace function plant_guard_append_only()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('app.maintenance', true), '') = 'on' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  raise exception 'IMMUTABLE: this record cannot be changed';
end;
$$;

drop trigger if exists journal_entries_immutable on journal_entries;
create trigger journal_entries_immutable
  before update or delete on journal_entries
  for each row execute function plant_guard_journal_entry();

drop trigger if exists journal_lines_immutable on journal_lines;
create trigger journal_lines_immutable
  before update or delete on journal_lines
  for each row execute function plant_guard_append_only();

drop trigger if exists audit_log_immutable on audit_log;
create trigger audit_log_immutable
  before update or delete on audit_log
  for each row execute function plant_guard_append_only();
