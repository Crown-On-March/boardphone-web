const e=`-- 0130_v318_platform_health: «🩺 صحة المنصة» platform health (approved previews platform-health-previews 1-4, 2026-12-21).
-- The cloud checks the whole platform by itself once a day (pg_cron, every hour it asks «is it the shop's hour?»):
-- the cloud and the sync, the shop PCs, the data, the app errors and the security. READ ONLY: nothing here changes a
-- sale, stock or an invoice. The names, texts and fix steps of the checks live in shared/health.mjs (same ids).
--   1. health_devices: what each shop PC reports every 15 minutes (version, engine, waiting work, backup, cloud link)
--   2. app_errors: errors of the app on PCs, phones and the web (message + screen only, no customer data, 200 a day)
--   3. health_runs: every check run (kept sales_rules.health.keep_days days), health_snooze: «ignore for N days»
--   4. bp_health_checks / bp_health_run_core: the checks; a red (or yellow, Settings) alerts the founders once a day per
--      check through activity_log 'health.alert'; the daily summary is 'health.report' (bell, Windows, phone)
--   5. RPCs: bp_health_get, bp_health_run, bp_health_snooze, bp_health_report (PCs), bp_health_log_error (everyone)
--   6. bp_push_health (notify-push), bp_health_cron (pg_cron 'bp-health', hourly)
--   7. the owner-only right health_view in bp_perms_normalize
-- No sync change: sales_rules.health travels inside sales_rules (unknown keys are kept as they are).

-- ============================================================================ 1-3. tables (no policies: functions only)
create table if not exists health_devices (
  key text primary key,
  device_id uuid,
  code text,
  label text,
  info jsonb not null default '{}',
  at timestamptz not null default now(),
  user_id uuid
);
alter table health_devices enable row level security;

create table if not exists app_errors (
  id uuid primary key default gen_random_uuid(),
  day date not null default (now() at time zone 'Asia/Riyadh')::date,
  key text not null,
  at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  count int not null default 1,
  source text not null default 'web' check (source in ('pc', 'web', 'phone')),
  device_label text,
  version text,
  screen text,
  message text not null,
  detail text,
  user_name text,
  unique (day, key)
);
alter table app_errors enable row level security;
create index if not exists app_errors_last_at on app_errors(last_at desc);

create table if not exists health_runs (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  kind text not null default 'auto' check (kind in ('auto', 'manual')),
  took_ms int,
  score int,
  results jsonb not null default '[]',
  by_name text
);
alter table health_runs enable row level security;
create index if not exists health_runs_at on health_runs(at desc);

create table if not exists health_snooze (
  check_id text primary key,
  until timestamptz not null,
  by_name text,
  at timestamptz not null default now()
);
alter table health_snooze enable row level security;

-- ============================================================================ settings (shared/health.mjs healthSettings)
create or replace function bp_health_cfg() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare h jsonb := coalesce(bp_sale_rules()->'health', '{}'); g jsonb;
begin
  if jsonb_typeof(h) <> 'object' then h := '{}'; end if;
  g := case when jsonb_typeof(h->'groups') = 'object' then h->'groups' else '{}' end;
  return jsonb_build_object(
    'on', coalesce(h->>'on', 'true') <> 'false',
    'run_h', case when coalesce(h->>'run_h', '') ~ '^\\d{1,2}$' and (h->>'run_h')::int between 0 and 23 then (h->>'run_h')::int else 4 end,
    'report', coalesce(h->>'report', 'true') <> 'false',
    'report_h', case when coalesce(h->>'report_h', '') ~ '^\\d{1,2}$' and (h->>'report_h')::int between 0 and 23 then (h->>'report_h')::int else 8 end,
    'alert', case when h->>'alert' in ('red', 'all', 'off') then h->>'alert' else 'red' end,
    'who', case when h->>'who' in ('owner', 'owner_it') then h->>'who' else 'owner_it' end,
    'keep_days', case when h->>'keep_days' in ('30', '90', '180', '365') then (h->>'keep_days')::int else 90 end,
    'errors', coalesce(h->>'errors', 'true') <> 'false',
    'offline_h', case when h->>'offline_h' in ('1', '2', '3', '6', '12') then (h->>'offline_h')::int else 3 end,
    'groups', jsonb_build_object('cloud', coalesce(g->>'cloud', 'true') <> 'false', 'devices', coalesce(g->>'devices', 'true') <> 'false',
      'data', coalesce(g->>'data', 'true') <> 'false', 'errors', coalesce(g->>'errors', 'true') <> 'false', 'security', coalesce(g->>'security', 'true') <> 'false'));
end $$;
revoke all on function bp_health_cfg() from public, anon, authenticated;

-- may this account read / run the health checks: founders, the shop PCs (the PC checks the person: shared/health.mjs
-- canSeeHealth), staff with the owner-only switch health_view
create or replace function bp_health_may() returns boolean language plpgsql stable security definer set search_path = public as $$
declare r text := bp_role();
begin
  return r in ('owner', 'device') or (r = 'staff' and bp_lim_bool('health_view'));
end $$;
revoke all on function bp_health_may() from public, anon, authenticated;

-- version 'a.b.c' -> comparable int[]
create or replace function bp_health_ver(v text) returns int[] language sql immutable set search_path = public as $$
  select coalesce(array(select coalesce(nullif(x, '')::int, 0) from unnest(string_to_array(substring(coalesce(v, '') from '(\\d+(?:\\.\\d+){0,3})'), '.')) x), '{}')
$$;
revoke all on function bp_health_ver(text) from public, anon, authenticated;

-- ============================================================================ 4. the checks
-- -> [{id, lv: ok|warn|err|off, n, items: [{label, text}]}] in shared/health.mjs CHECKS order
create or replace function bp_health_checks() returns jsonb language plpgsql security definer set search_path = public as $$
declare cfg jsonb := bp_health_cfg(); g jsonb := cfg->'groups'; out jsonb := '[]'; n bigint; it jsonb; lv text;
  pct int; db_bytes bigint; latest int[]; has_cron boolean := to_regclass('cron.job_run_details') is not null;
  has_net boolean := to_regclass('net._http_response') is not null;
  has_sign boolean := exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'last_sign_in_at');
  missing int := case when coalesce(bp_sale_rules()#>>'{notify,backup,missing_days}', '') in ('1', '2', '3', '7') then (bp_sale_rules()#>>'{notify,backup,missing_days}')::int else 2 end;
  offh int := (cfg->>'offline_h')::int;
  add_off text[];
begin
  -- PCs that reported in the last 14 days (the rest are old devices)
  create temp table if not exists hc_pcs on commit drop as select * from health_devices where false;
  delete from hc_pcs where true; -- a WHERE: PostgREST's safeupdate refuses a bare DELETE (3.18.1)
  insert into hc_pcs select * from health_devices where at > now() - interval '14 days';

  -- ---------------------------------------------------------------- cloud
  if (g->>'cloud')::boolean then
    -- waiting work older than 30 minutes at the PC's last report (2 hours = red)
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', coalesce(label, code), 'text', (info->>'pending') || ' · ' || left(coalesce(info->>'last_sync_at', ''), 16))), '[]'),
           case when bool_or(coalesce(nullif(info->>'last_sync_at', '')::timestamptz, '-infinity') < at - interval '2 hours') then 'err' else 'warn' end
      into n, it, lv from hc_pcs
     where coalesce(info->>'pending', '0') ~ '^\\d+$' and (info->>'pending')::int > 0
       and coalesce(nullif(info->>'last_sync_at', '')::timestamptz, '-infinity') < at - interval '30 minutes';
    out := out || jsonb_build_object('id', 'sync_backlog', 'lv', case when n = 0 then 'ok' else lv end,
      'n', coalesce((select sum((info->>'pending')::int) from hc_pcs where coalesce(info->>'pending', '0') ~ '^\\d+$'
                       and coalesce(nullif(info->>'last_sync_at', '')::timestamptz, '-infinity') < at - interval '30 minutes'), 0), 'items', it);
    -- signed out of the cloud
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', coalesce(label, code), 'text', left(coalesce(info->>'auth_lost_at', ''), 16))), '[]')
      into n, it from hc_pcs where coalesce(info->>'auth_lost', 'false') = 'true';
    out := out || jsonb_build_object('id', 'sync_auth', 'lv', case when n = 0 then 'ok' else 'err' end, 'n', n, 'items', it);
    -- silent more than offline_h hours while the shop worked (a sale or a clock-in after it went silent, last 24 h)
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', coalesce(d.label, d.code), 'text', left(d.at::text, 16))), '[]')
      into n, it from hc_pcs d
     where d.at > now() - interval '7 days' and d.at < now() - make_interval(hours => offh)
       and (exists (select 1 from sales s where s.deleted_at is null and s.created_at > greatest(d.at + make_interval(hours => offh), now() - interval '24 hours'))
            or exists (select 1 from attendance a where a.deleted_at is null and a.created_at > greatest(d.at + make_interval(hours => offh), now() - interval '24 hours')));
    out := out || jsonb_build_object('id', 'pc_offline', 'lv', case when n = 0 then 'ok' else 'warn' end, 'n', n, 'items', it);
    -- scheduled jobs that failed in 24 hours
    n := 0; it := '[]';
    if has_cron then
      execute $q$ select count(*), coalesce(jsonb_agg(distinct jsonb_build_object('label', j.jobname)), '[]')
                    from cron.job_run_details d left join cron.job j on j.jobid = d.jobid
                   where d.status = 'failed' and d.start_time > now() - interval '24 hours' $q$ into n, it;
    end if;
    out := out || jsonb_build_object('id', 'cron_fail', 'lv', case when not has_cron then 'off' when n = 0 then 'ok' when n < 5 then 'warn' else 'err' end, 'n', n, 'items', it);
    -- outgoing calls (phone alerts, e-mails) that failed in 24 hours (1-2 are normal network blips)
    n := 0;
    if has_net then
      execute $q$ select count(*) from net._http_response where created > now() - interval '24 hours'
                     and (error_msg is not null or coalesce(status_code, 0) >= 400) $q$ into n;
    end if;
    out := out || jsonb_build_object('id', 'net_fail', 'lv', case when not has_net then 'off' when n < 3 then 'ok' when n < 20 then 'warn' else 'err' end, 'n', n, 'items', '[]'::jsonb);
    -- database space of the free plan (500 MB)
    db_bytes := pg_database_size(current_database());
    pct := least(100, round(db_bytes * 100.0 / (500 * 1024 * 1024)))::int;
    out := out || jsonb_build_object('id', 'space', 'lv', case when pct >= 90 then 'err' when pct >= 70 then 'warn' else 'ok' end, 'n', pct,
      'items', jsonb_build_array(jsonb_build_object('label', round(db_bytes / 1048576.0)::text || ' MB', 'text', '500 MB')));
  else
    add_off := array['sync_backlog', 'sync_auth', 'pc_offline', 'cron_fail', 'net_fail', 'space'];
    out := out || (select jsonb_agg(jsonb_build_object('id', x, 'lv', 'off', 'n', 0, 'items', '[]'::jsonb)) from unnest(add_off) x);
  end if;

  -- ---------------------------------------------------------------- shop PCs
  if (g->>'devices')::boolean then
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', coalesce(label, code))), '[]') into n, it
      from hc_pcs where at > now() - interval '3 days' and coalesce(info->>'owner_linked', 'false') = 'true';
    out := out || jsonb_build_object('id', 'owner_linked', 'lv', case when n = 0 then 'ok' else 'warn' end, 'n', n, 'items', it);
    -- two PCs (seen in 30 days) with the same invoice letter
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', x.code, 'text', x.names)), '[]') into n, it from (
      select upper(coalesce(code, '')) code, string_agg(coalesce(nullif(name, ''), code), '، ') names from devices
       where kind = 'pc' and deleted_at is null and last_seen_at > now() - interval '30 days'
       group by upper(coalesce(code, '')) having count(*) > 1) x;
    out := out || jsonb_build_object('id', 'dup_letter', 'lv', case when n = 0 then 'ok' else 'warn' end, 'n', n, 'items', it);
    -- an older version than the newest any PC runs (PCs seen in 3 days)
    select max(bp_health_ver(info->>'version')) into latest from hc_pcs where at > now() - interval '3 days';
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', coalesce(label, code), 'text', info->>'version')), '[]') into n, it
      from hc_pcs where at > now() - interval '3 days' and coalesce(info->>'version', '') <> '' and bp_health_ver(info->>'version') < latest;
    out := out || jsonb_build_object('id', 'app_old', 'lv', case when n = 0 then 'ok' else 'warn' end, 'n', n, 'items', it);
    -- an engine (Electron) older than the one its update was built for
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', coalesce(label, code), 'text', (info->>'engine') || ' → ' || (info->>'want_engine'))), '[]') into n, it
      from hc_pcs where at > now() - interval '3 days' and coalesce(info->>'engine', '') <> '' and coalesce(info->>'want_engine', '') <> ''
       and bp_health_ver(info->>'engine') < bp_health_ver(info->>'want_engine');
    out := out || jsonb_build_object('id', 'engine_old', 'lv', case when n = 0 then 'ok' else 'warn' end, 'n', n, 'items', it);
    -- the PC's daily backup is older than Settings › Notifications › backups «no backup for N days» (7 days = red)
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', coalesce(label, code), 'text', left(coalesce(info->>'backup_at', ''), 16))), '[]'),
           case when bool_or(coalesce(nullif(info->>'backup_at', '')::timestamptz, '-infinity') < now() - interval '7 days') then 'err' else 'warn' end
      into n, it, lv from hc_pcs
     where at > now() - interval '3 days' and coalesce(info->>'backup_on', 'false') = 'true'
       and coalesce(nullif(info->>'backup_at', '')::timestamptz, '-infinity') < now() - make_interval(days => missing);
    out := out || jsonb_build_object('id', 'backup', 'lv', case when n = 0 then 'ok' else lv end, 'n', n, 'items', it);
  else
    add_off := array['owner_linked', 'dup_letter', 'app_old', 'engine_old', 'backup'];
    out := out || (select jsonb_agg(jsonb_build_object('id', x, 'lv', 'off', 'n', 0, 'items', '[]'::jsonb)) from unnest(add_off) x);
  end if;

  -- ---------------------------------------------------------------- data
  if (g->>'data')::boolean then
    -- stock = the sum of its moves (counted products in n when fine)
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', x.name, 'text', x.stock::text || ' ≠ ' || x.moves::text)) filter (where x.rn <= 10), '[]') into n, it from (
      select p.name, p.stock, m.s moves, row_number() over (order by p.name) rn from products p
        left join (select product_id, sum(change) s from stock_moves where deleted_at is null group by product_id) m on m.product_id = p.id
       where p.deleted_at is null and p.stock <> coalesce(m.s, 0)) x;
    out := out || jsonb_build_object('id', 'stock_drift', 'lv', case when n = 0 then 'ok' else 'err' end,
      'n', case when n = 0 then (select count(*) from products where deleted_at is null) else n end, 'items', it);
    -- stock products below zero
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', x.name, 'text', x.stock::text)) filter (where x.rn <= 10), '[]') into n, it from (
      select name, stock, row_number() over (order by stock) rn from products
       where deleted_at is null and active = 1 and track_stock = 1 and coalesce(kind, 'stock') = 'stock' and coalesce(is_parent, 0) = 0 and stock < 0) x;
    out := out || jsonb_build_object('id', 'neg_stock', 'lv', case when n = 0 then 'ok' else 'warn' end, 'n', n, 'items', it);
    -- the same letter + number on two invoices
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', x.device_code || '-' || x.invoice_no, 'text', x.c::text)) filter (where x.rn <= 10), '[]') into n, it from (
      select device_code, invoice_no, count(*) c, row_number() over (order by invoice_no desc) rn from sales
       where deleted_at is null group by device_code, invoice_no having count(*) > 1) x;
    out := out || jsonb_build_object('id', 'dup_invoice', 'lv', case when n = 0 then 'ok' else 'err' end, 'n', n, 'items', it);
    -- invoices of the last 60 days: lines = subtotal, subtotal - discount = total
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', x.device_code || '-' || x.invoice_no, 'text', x.total::text || ' / ' || x.lines::text)) filter (where x.rn <= 10), '[]') into n, it from (
      select s.device_code, s.invoice_no, s.total, s.subtotal, s.discount, l.t lines, row_number() over (order by s.created_at desc) rn from sales s
        left join (select sale_id, sum(line_total) t from sale_items where deleted_at is null group by sale_id) l on l.sale_id = s.id
       where s.deleted_at is null and s.status <> 'void' and s.created_at > now() - interval '60 days'
         and (s.subtotal <> coalesce(l.t, 0) or s.total <> s.subtotal - s.discount)) x;
    out := out || jsonb_build_object('id', 'sale_totals', 'lv', case when n = 0 then 'ok' else 'err' end, 'n', n, 'items', it);
  else
    add_off := array['stock_drift', 'neg_stock', 'dup_invoice', 'sale_totals'];
    out := out || (select jsonb_agg(jsonb_build_object('id', x, 'lv', 'off', 'n', 0, 'items', '[]'::jsonb)) from unnest(add_off) x);
  end if;

  -- ---------------------------------------------------------------- errors
  if (g->>'errors')::boolean then
    select coalesce(sum(coalesce((info->>'rejected')::int, 0) + coalesce((info->>'failed')::int, 0)), 0),
           coalesce(jsonb_agg(jsonb_build_object('label', coalesce(label, code), 'text', coalesce(info->>'last_error', ''))) filter (where coalesce((info->>'rejected')::int, 0) + coalesce((info->>'failed')::int, 0) > 0), '[]')
      into n, it from hc_pcs where at > now() - interval '3 days' and coalesce(info->>'rejected', '0') ~ '^\\d+$' and coalesce(info->>'failed', '0') ~ '^\\d+$';
    out := out || jsonb_build_object('id', 'sync_rejected', 'lv', case when n = 0 then 'ok' when n < 10 then 'warn' else 'err' end, 'n', n, 'items', it);
    select coalesce(sum(count), 0), coalesce((select jsonb_agg(jsonb_build_object('label', coalesce(y.device_label, y.source), 'text', left(y.message, 80), 'screen', y.screen, 'count', y.count))
                                              from (select * from app_errors where last_at > now() - interval '24 hours' order by count desc, last_at desc limit 10) y), '[]')
      into n, it from app_errors where last_at > now() - interval '24 hours';
    out := out || jsonb_build_object('id', 'app_errors', 'lv', case when not (cfg->>'errors')::boolean then 'off' when n = 0 then 'ok' when n < 50 then 'warn' else 'err' end, 'n', n, 'items', it);
  else
    out := out || jsonb_build_array(jsonb_build_object('id', 'sync_rejected', 'lv', 'off', 'n', 0, 'items', '[]'::jsonb), jsonb_build_object('id', 'app_errors', 'lv', 'off', 'n', 0, 'items', '[]'::jsonb));
  end if;

  -- ---------------------------------------------------------------- security
  if (g->>'security')::boolean then
    n := 0; it := '[]';
    if has_sign then
      execute $q$ select count(*), coalesce(jsonb_agg(jsonb_build_object('label', s.display_name, 'text', left(coalesce(u.last_sign_in_at::text, '—'), 10))), '[]')
                    from staff_access s join auth.users u on u.id = s.id
                   where s.deleted_at is null and s.active = 1 and s.role = 'staff' and s.created_at < now() - interval '14 days'
                     and coalesce(u.last_sign_in_at, '-infinity') < now() - interval '60 days' $q$ into n, it;
    end if;
    out := out || jsonb_build_object('id', 'stale_accounts', 'lv', case when not has_sign then 'off' when n = 0 then 'ok' else 'warn' end, 'n', n, 'items', it);
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', c.relname)), '[]') into n, it
      from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
    out := out || jsonb_build_object('id', 'rls_off', 'lv', case when n = 0 then 'ok' else 'err' end, 'n', n, 'items', it);
    select count(*), coalesce(jsonb_agg(jsonb_build_object('label', p.proname)) filter (where true), '[]') into n, it
      from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname = 'public' and p.prosecdef and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
    out := out || jsonb_build_object('id', 'fn_path', 'lv', case when n = 0 then 'ok' else 'warn' end, 'n', n, 'items', (select coalesce(jsonb_agg(e), '[]') from (select e from jsonb_array_elements(it) e limit 10) z));
  else
    add_off := array['stale_accounts', 'rls_off', 'fn_path'];
    out := out || (select jsonb_agg(jsonb_build_object('id', x, 'lv', 'off', 'n', 0, 'items', '[]'::jsonb)) from unnest(add_off) x);
  end if;

  -- snoozed checks keep their level, marked {snz: until}
  return (select coalesce(jsonb_agg(case when z.until is not null then x.e || jsonb_build_object('snz', z.until) else x.e end order by x.i), '[]')
            from jsonb_array_elements(out) with ordinality x(e, i) left join health_snooze z on z.check_id = x.e->>'id' and z.until > now());
end $$;
revoke all on function bp_health_checks() from public, anon, authenticated;

-- one run: store it, drop old runs, alert the founders (once a day per check) -> the run
create or replace function bp_health_run_core(p_kind text, p_by text) returns jsonb language plpgsql security definer set search_path = public as $$
declare cfg jsonb := bp_health_cfg(); t0 timestamptz := clock_timestamp(); res jsonb; sc int; rid uuid := gen_random_uuid(); ms int;
  want text[]; e jsonb; nerr int; nwarn int;
begin
  res := bp_health_checks();
  select count(*) filter (where e2->>'lv' = 'err' and e2->'snz' is null), count(*) filter (where e2->>'lv' = 'warn' and e2->'snz' is null)
    into nerr, nwarn from jsonb_array_elements(res) e2;
  sc := greatest(0, 100 - nerr * 10 - nwarn * 3);
  ms := round(extract(epoch from clock_timestamp() - t0) * 1000)::int;
  insert into health_runs(id, at, kind, took_ms, score, results, by_name) values (rid, now(), p_kind, ms, sc, res, left(p_by, 60));
  delete from health_runs where at < now() - make_interval(days => (cfg->>'keep_days')::int);
  delete from app_errors where last_at < now() - make_interval(days => greatest(30, (cfg->>'keep_days')::int));
  delete from health_snooze where until < now();
  want := case cfg->>'alert' when 'all' then array['err', 'warn'] when 'off' then array[]::text[] else array['err'] end;
  for e in select x from jsonb_array_elements(res) x where x->>'lv' = any(want) and x->'snz' is null loop
    if not exists (select 1 from activity_log l where l.category = 'health' and l.action = 'health.alert' and l.entity_id = e->>'id'
                     and l.created_at > now() - interval '20 hours') then
      perform bp_log('health.alert', 'health', 'health', e->>'id', e->>'id',
        jsonb_build_object('check', e->>'id', 'lv', e->>'lv', 'n', e->'n', 'items', (select coalesce(jsonb_agg(i), '[]') from (select i from jsonb_array_elements(coalesce(e->'items', '[]'::jsonb)) i limit 3) z)),
        case when e->>'lv' = 'err' then 'alert' else 'info' end);
    end if;
  end loop;
  return jsonb_build_object('id', rid, 'at', now(), 'kind', p_kind, 'took_ms', ms, 'score', sc, 'results', res, 'by_name', p_by);
end $$;
revoke all on function bp_health_run_core(text, text) from public, anon, authenticated;

-- ============================================================================ 5. RPCs
-- {} -> {run, history: [{at, score, err, warn, top}], errors, devices, snoozes, cfg}
create or replace function bp_health_get(a jsonb default '{}') returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  if not bp_health_may() then perform bp_raise('FORBIDDEN'); end if;
  select to_jsonb(h) into r from health_runs h order by at desc limit 1;
  return jsonb_build_object(
    'run', r,
    'history', coalesce((select jsonb_agg(x order by x.at desc) from (
        select distinct on ((h.at at time zone 'Asia/Riyadh')::date) h.at, h.score, h.kind,
               (select count(*) from jsonb_array_elements(h.results) e where e->>'lv' = 'err' and e->'snz' is null) err,
               (select count(*) from jsonb_array_elements(h.results) e where e->>'lv' = 'warn' and e->'snz' is null) warn,
               (select e->>'id' from jsonb_array_elements(h.results) e where e->>'lv' in ('err', 'warn') and e->'snz' is null
                 order by (e->>'lv' = 'err') desc limit 1) top
          from health_runs h where h.at > now() - interval '30 days'
         order by (h.at at time zone 'Asia/Riyadh')::date, h.at desc) x), '[]'),
    'errors', coalesce((select jsonb_agg(to_jsonb(e) - 'key' order by e.last_at desc) from (select * from app_errors where last_at > now() - interval '7 days' order by last_at desc limit 100) e), '[]'),
    'devices', coalesce((select jsonb_agg(jsonb_build_object('label', coalesce(d.label, d.code), 'code', d.code, 'at', d.at, 'info', d.info) order by d.at desc)
                           from health_devices d where d.at > now() - interval '30 days'), '[]'),
    'snoozes', coalesce((select jsonb_object_agg(check_id, until) from health_snooze where until > now()), '{}'),
    'cfg', bp_health_cfg());
end $$;

-- {} -> the new run («افحص الآن»); a run less than a minute old is given back instead
create or replace function bp_health_run(a jsonb default '{}') returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb; nm text;
begin
  if not bp_health_may() then perform bp_raise('FORBIDDEN'); end if;
  select to_jsonb(h) into r from health_runs h where h.at > now() - interval '1 minute' order by at desc limit 1;
  if r is not null then return r; end if;
  nm := coalesce(nullif(left(trim(coalesce(a->>'by', '')), 60), ''), (select display_name from profiles where user_id = auth.uid()), 'المالك');
  return bp_health_run_core('manual', nm);
end $$;

-- {id, days} days 0 = stop ignoring; 1 / 7 / 30 = do not count / alert it for that long
create or replace function bp_health_snooze(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare c text := coalesce(a->>'id', ''); d text := coalesce(a->>'days', '');
begin
  if not bp_health_may() then perform bp_raise('FORBIDDEN'); end if;
  if c !~ '^[a-z_]{2,30}$' or d not in ('0', '1', '7', '30') then perform bp_raise('INVALID_INPUT'); end if;
  if d = '0' then delete from health_snooze where check_id = c;
  else
    insert into health_snooze(check_id, until, by_name) values (c, now() + make_interval(days => d::int),
      coalesce(nullif(left(trim(coalesce(a->>'by', '')), 60), ''), (select display_name from profiles where user_id = auth.uid())))
    on conflict (check_id) do update set until = excluded.until, by_name = excluded.by_name, at = now();
  end if;
  return coalesce((select jsonb_object_agg(check_id, until) from health_snooze where until > now()), '{}');
end $$;

-- the shop PC's report (every 15 minutes, electron/health.js) + the errors it kept since
create or replace function bp_health_report(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare r text := bp_role(); did uuid := bp_uuid_or_null(a->>'device_id'); c text := upper(left(trim(coalesce(a->>'code', '')), 8));
  lb text := nullif(left(trim(coalesce(a->>'label', '')), 60), ''); k text; i jsonb := case when jsonb_typeof(a->'info') = 'object' then a->'info' else '{}' end;
  clean jsonb; e jsonb;
begin
  if r is null or r not in ('owner', 'device') then perform bp_raise('FORBIDDEN'); end if;
  if c !~ '^[A-Z0-9]{1,8}$' then perform bp_raise('INVALID_INPUT'); end if;
  k := coalesce(did::text, c || ':' || coalesce(lb, ''));
  clean := jsonb_strip_nulls(jsonb_build_object(
    'version', left(i->>'version', 20), 'engine', left(i->>'engine', 20), 'want_engine', left(i->>'want_engine', 20),
    'pending', case when coalesce(i->>'pending', '') ~ '^\\d{1,7}$' then (i->>'pending')::int end,
    'failed', case when coalesce(i->>'failed', '') ~ '^\\d{1,7}$' then (i->>'failed')::int end,
    'rejected', case when coalesce(i->>'rejected', '') ~ '^\\d{1,7}$' then (i->>'rejected')::int end,
    'last_sync_at', case when coalesce(i->>'last_sync_at', '') ~ '^\\d{4}-\\d\\d-\\d\\dT' then left(i->>'last_sync_at', 30) end,
    'last_error', left(i->>'last_error', 60),
    'auth_lost', case when jsonb_typeof(i->'auth_lost') = 'boolean' then i->'auth_lost' end,
    'auth_lost_at', case when coalesce(i->>'auth_lost_at', '') ~ '^\\d{4}-\\d\\d-\\d\\dT' then left(i->>'auth_lost_at', 30) end,
    'owner_linked', r = 'owner',
    'backup_on', case when jsonb_typeof(i->'backup_on') = 'boolean' then i->'backup_on' end,
    'backup_at', case when coalesce(i->>'backup_at', '') ~ '^\\d{4}-\\d\\d-\\d\\dT' then left(i->>'backup_at', 30) end,
    'os', left(i->>'os', 30)));
  insert into health_devices(key, device_id, code, label, info, at, user_id) values (k, did, c, lb, clean, now(), auth.uid())
  on conflict (key) do update set code = excluded.code, label = coalesce(excluded.label, health_devices.label), info = excluded.info, at = now(), user_id = excluded.user_id;
  if jsonb_typeof(a->'errors') = 'array' then
    for e in select x from jsonb_array_elements(a->'errors') x limit 30 loop
      perform bp_health_error_put(e || jsonb_build_object('source', 'pc', 'device', coalesce(lb, c)));
    end loop;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- one error: same message on the same screen the same day = one row with a count; at most 200 rows a day
create or replace function bp_health_error_put(e jsonb) returns void language plpgsql security definer set search_path = public as $$
declare msg text := left(trim(coalesce(e->>'message', '')), 300); scr text := left(trim(coalesce(e->>'screen', '')), 60);
  src text := case when e->>'source' in ('pc', 'web', 'phone') then e->>'source' else 'web' end; k text;
  cnt int := case when coalesce(e->>'count', '') ~ '^\\d{1,4}$' then greatest(1, (e->>'count')::int) else 1 end;
  dy date := (now() at time zone 'Asia/Riyadh')::date;
begin
  if msg = '' or not (bp_health_cfg()->>'errors')::boolean then return; end if;
  k := md5(src || '|' || scr || '|' || msg);
  update app_errors set count = count + cnt, last_at = now(), version = coalesce(left(e->>'version', 20), version) where day = dy and key = k;
  if found then return; end if;
  if (select count(*) from app_errors where day = dy) >= 200 then return; end if;
  insert into app_errors(day, key, count, source, device_label, version, screen, message, detail, user_name)
  values (dy, k, cnt, src, left(coalesce(e->>'device', ''), 60), left(e->>'version', 20), scr, msg, left(e->>'detail', 1000), left(e->>'user', 60))
  on conflict (day, key) do update set count = app_errors.count + excluded.count, last_at = now();
end $$;
revoke all on function bp_health_error_put(jsonb) from public, anon, authenticated;

-- an error seen on the web app / a phone (src/lib/errlog.js), as the person signed in
create or replace function bp_health_log_error(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare r text := bp_role();
begin
  if r is null then perform bp_raise('FORBIDDEN'); end if;
  perform bp_health_error_put(jsonb_build_object('message', a->>'message', 'screen', a->>'screen', 'detail', a->>'detail', 'version', a->>'version',
    'source', case when a->>'source' = 'phone' then 'phone' else 'web' end, 'device', bp_device_label(),
    'user', (select display_name from profiles where user_id = auth.uid())));
  return jsonb_build_object('ok', true);
end $$;

-- ============================================================================ 6. schedule + phone
-- every hour (pg_cron): the shop's check hour runs the daily check once; the report hour logs the daily summary once
create or replace function bp_health_cron() returns jsonb language plpgsql security definer set search_path = public as $$
declare cfg jsonb := bp_health_cfg(); h int := extract(hour from now() at time zone 'Asia/Riyadh')::int;
  today date := (now() at time zone 'Asia/Riyadh')::date; r jsonb; did text := '';
begin
  if not (cfg->>'on')::boolean then return jsonb_build_object('off', true); end if;
  if h = (cfg->>'run_h')::int and not exists (select 1 from health_runs where kind = 'auto' and (at at time zone 'Asia/Riyadh')::date = today) then
    perform bp_health_run_core('auto', 'النظام'); did := 'run';
  end if;
  if (cfg->>'report')::boolean and h = (cfg->>'report_h')::int
     and not exists (select 1 from activity_log where category = 'health' and action = 'health.report' and created_at > now() - interval '20 hours') then
    select to_jsonb(x) into r from health_runs x order by at desc limit 1;
    if r is null then r := bp_health_run_core('auto', 'النظام'); end if;
    perform bp_log('health.report', 'health', 'health', r->>'id', null, jsonb_build_object('score', r->'score',
      'ok', (select count(*) from jsonb_array_elements(r->'results') e where e->>'lv' = 'ok'),
      'warn', (select count(*) from jsonb_array_elements(r->'results') e where e->>'lv' = 'warn' and e->'snz' is null),
      'err', (select count(*) from jsonb_array_elements(r->'results') e where e->>'lv' = 'err' and e->'snz' is null)), 'info');
    did := did || ' report';
  end if;
  return jsonb_build_object('done', trim(did));
end $$;
revoke all on function bp_health_cron() from public, anon, authenticated;

-- notify-push: the health alerts and the daily report of the last 30 minutes
create or replace function bp_push_health() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('health', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'details', l.details, 'at', l.at))
    from activity_log l where l.category = 'health' and l.created_at > now() - interval '30 minutes'
      and l.action in ('health.alert', 'health.report')), '[]'))
$$;

-- ============================================================================ 7. the owner-only right health_view
do $$ declare d text;
begin
  d := pg_get_functiondef('bp_perms_normalize(jsonb)'::regprocedure);
  if position('''health_view''' in d) = 0 then
    d := regexp_replace(d, '(''task_review''[^]]*)\\]', '\\1,''health_view'']');
    if position('''health_view''' in d) = 0 then raise exception 'bp_perms_normalize: the list was not found'; end if;
    execute d;
  end if;
end $$;

-- ============================================================================ grants
revoke all on function bp_health_get(jsonb) from public, anon;
grant execute on function bp_health_get(jsonb) to authenticated;
revoke all on function bp_health_run(jsonb) from public, anon;
grant execute on function bp_health_run(jsonb) to authenticated;
revoke all on function bp_health_snooze(jsonb) from public, anon;
grant execute on function bp_health_snooze(jsonb) to authenticated;
revoke all on function bp_health_report(jsonb) from public, anon;
grant execute on function bp_health_report(jsonb) to authenticated;
revoke all on function bp_health_log_error(jsonb) from public, anon;
grant execute on function bp_health_log_error(jsonb) to authenticated;
revoke all on function bp_push_health() from public, anon, authenticated;
grant execute on function bp_push_health() to service_role;

-- ============================================================================ the hourly job (only where pg_cron is installed)
do $$ begin
  if to_regclass('cron.job') is not null then
    if exists (select 1 from cron.job where jobname = 'bp-health') then perform cron.unschedule('bp-health'); end if;
    perform cron.schedule('bp-health', '7 * * * *', 'select public.bp_health_cron()');
  end if;
end $$;

-- go-live: redeploy the Edge Function notify-push (index.ts calls bp_push_health; health.mjs + push-plan.mjs + notify.mjs copies)
`;export{e as default};
