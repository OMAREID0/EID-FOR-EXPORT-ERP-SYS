-- Fiscal period management for production hardening.
-- Periods control which document dates may receive new postings.

create table if not exists fiscal_years (
  id serial primary key,
  code text not null unique,
  start_date date not null,
  end_date date not null,
  status text not null default 'Open' check (status in ('Open','Closed')),
  created_at_utc timestamptz not null default now(),
  created_by text not null default 'system'
);

create table if not exists fiscal_periods (
  id serial primary key,
  fiscal_year_id integer not null references fiscal_years(id),
  code text not null,
  start_date date not null,
  end_date date not null,
  status text not null default 'Open' check (status in ('Open','SoftClosed','HardClosed')),
  closed_at_utc timestamptz,
  closed_by text,
  reopen_reason text,
  created_at_utc timestamptz not null default now(),
  unique (fiscal_year_id, code),
  unique (start_date, end_date)
);

create index if not exists fiscal_periods_dates_idx on fiscal_periods (start_date, end_date);

-- Default current year periods for the plant (March 2026 demo pin lives in March).
insert into fiscal_years (code, start_date, end_date, status, created_by)
values ('FY2026', '2026-01-01', '2026-12-31', 'Open', 'migration')
on conflict (code) do nothing;

insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-01', '2026-01-01', '2026-01-31', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-02', '2026-02-01', '2026-02-28', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-03', '2026-03-01', '2026-03-31', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-04', '2026-04-01', '2026-04-30', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-05', '2026-05-01', '2026-05-31', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-06', '2026-06-01', '2026-06-30', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-07', '2026-07-01', '2026-07-31', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-08', '2026-08-01', '2026-08-31', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-09', '2026-09-01', '2026-09-30', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-10', '2026-10-01', '2026-10-31', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-11', '2026-11-01', '2026-11-30', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
select fy.id, '2026-12', '2026-12-01', '2026-12-31', 'Open' from fiscal_years fy where fy.code = 'FY2026'
on conflict do nothing;
