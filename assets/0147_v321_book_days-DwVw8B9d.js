const e=`-- 0147 (3.21, approved previews excel-days-import 00-05, 2026-12-26): the shop's days before the program, from its Excel
-- workbook. Run after 0146. Safe to run twice.
--   book_days        a row per day ('YYYY-MM-DD', figs = the columns of the monthly workbook as JSON text, note = a line per
--                    note) and one per month ('YYYY-MM', its fixed costs and other profits). Synced (sync_rules 44)
--   bp_bookdays_*    get / import / undo / clear / costs (mirror of electron/bookdays.js); everything but get: the owner
--   bp_book_*        what the old days add to a range (mirror of shared/book-days.mjs)
--   bp_range_totals, bp_by_payment, bp_by_terminal, bp_top_products, bp_reports_get, bp_dashboard_get, bp_salesrep_lines,
--   bp_close_days, bp_insights_get, bp_perf_targets   count them. A day before the shop's first day close is the workbook's,
--                    every other day the program's: the invoices of an old day are left out, so nothing counts twice. Whoever
--                    may not see the shop's profits gets every answer as it was
--   bp_perf_targets, bp_perf_facts, bp_perf_mine   the target may count the products and the maintenance only
--                    (sales_rules.perf.targets.count = 'products')
--   bp_data_io_check knows the new switch sales_rules.data_io.book_days
-- They never touch the invoices, the stock, the vaults or the closes.

-- ============================================================================ the table
create table if not exists book_days (
  id uuid primary key,
  day text not null check (day ~ '^20\\d\\d-(0[1-9]|1[0-2])(-\\d\\d)?$'),
  figs text not null default '{}' check (jsonb_typeof(figs::jsonb) = 'object'),
  note text not null default '',
  file text,
  batch text,
  prev text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  sync_xid xid8 not null default pg_current_xact_id()
);
create index if not exists book_days_sync on book_days(sync_xid);
create index if not exists book_days_day on book_days(day) where deleted_at is null;
create or replace trigger book_days_xid before update on book_days for each row execute function bp_touch_xid();
alter table book_days enable row level security;
revoke all on table book_days from anon, authenticated;

do $$ declare d text; n int;
begin
  d := pg_get_functiondef('bp_sync_tables()'::regprocedure);
  if position('''book_days''' in d) = 0 then
    d := regexp_replace(d, '''\\]', ''',''book_days'']');
    if position('''book_days''' in d) = 0 then raise exception 'bp_sync_tables: the list was not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_sync_cols(text)'::regprocedure);
  if position('''book_days''' in d) = 0 then
    d := regexp_replace(d, '(when ''note_sections'')', 'when ''book_days''        then array[''id'',''day'',''figs'',''note'',''file'',''batch'',''prev'',''created_at'',''updated_at'',''deleted_at'']
    \\1');
    if position('''book_days''' in d) = 0 then raise exception 'bp_sync_cols: the list was not found'; end if;
    execute d;
  end if;
  -- never lower the number another file of this release already raised
  d := pg_get_functiondef('bp_me(jsonb)'::regprocedure);
  select coalesce(max((m[1])::int), 0) into n from regexp_matches(d, '''sync_rules'', ([0-9]+)', 'g') m;
  if n < 44 then
    d := regexp_replace(d, '''sync_rules'', [0-9]+', '''sync_rules'', 44');
    execute d;
  end if;
end $$;

-- ============================================================================ the old days
create or replace function bp_book_end(m text) returns text language sql immutable set search_path = public as
$$ select to_char((m || '-01')::date + interval '1 month - 1 day', 'YYYY-MM-DD') $$;
-- the shop's first day close, null = none yet. A day closed late does not move it back (that would hide the old days after
-- it): one before the first invoice, or one among the old days
create or replace function bp_first_close() returns text language sql stable security definer set search_path = public as $$
  select min(close_date) from day_closes where deleted_at is null and status = 'approved'
    and close_date >= coalesce((select left(min(sold_at), 10) from sales where deleted_at is null), '')
    and close_date > coalesce((select max(day) from book_days where deleted_at is null and length(day) = 10), '')
$$;
-- the program's own figures count from this day on
create or replace function bp_book_cut() returns text language sql stable security definer set search_path = public as
$$ select coalesce(bp_first_close(), bp_today()) $$;
create or replace function bp_book_may() returns boolean language sql stable security definer set search_path = public as
$$ select coalesce(bp_role() = 'owner', false) or (bp_lim_bool('see_cost') and not bp_lim_bool('own_sales_only')) $$;
-- the old days are before it; '' = none for this person (may not see profits, or Settings switch them off). everyone = also
-- for the others (the target takes only the strong weekdays from them); bp.no_book: a report asked for without them
create or replace function bp_book_till(everyone boolean default false) returns text language sql stable security definer set search_path = public as $$
  select case when (everyone or bp_book_may()) and coalesce(current_setting('bp.no_book', true), '') <> '1'
                   and coalesce(bp_sale_rules()->'data_io'->>'book_days', 'true') <> 'false' then bp_book_cut() else '' end
$$;
-- is it a moment of one of those days
create or replace function bp_in_book(at text, bk text) returns boolean language sql stable security definer set search_path = public as
$$ select bk <> '' and exists (select 1 from book_days o where o.deleted_at is null and o.day = left(at, 10) and o.day < bk) $$;
-- the days of a range, n = the old program's invoices of that day (the same sales, only counted)
create or replace function bp_book_days(f text, t text, bk text) returns table(d text, figs jsonb, note text, n int)
language sql stable security definer set search_path = public as $$
  select o.day, o.figs::jsonb, o.note, coalesce(i.n, 0) from book_days o
    left join (select left(s.doc_at, 10) d, count(*)::int n from sales_archive s where s.kind = 'sale' and s.deleted_at is null and s.doc_at >= f and s.doc_at < bp_day_after(t) group by 1) i on i.d = o.day
   where o.deleted_at is null and length(o.day) = 10 and o.day >= f and o.day <= t and o.day < bk order by o.day
$$;
-- the months of those days with their fixed costs and other profits; whole = the range has all of the month. A month the
-- program closes itself takes its costs from the expenses, so only the other profits are the workbook's
create or replace function bp_book_months(f text, t text, bk text) returns table(m text, box jsonb, whole boolean)
language sql stable security definer set search_path = public as $$
  select x.m, case when b.figs is null then '{}'::jsonb when bp_book_end(x.m) < bk then b.figs::jsonb
                   when coalesce((b.figs::jsonb->>'other')::bigint, 0) <> 0 then jsonb_build_object('other', b.figs::jsonb->'other') else '{}'::jsonb end,
         f <= x.m || '-01' and t >= least(bp_book_end(x.m), bp_today())
    from (select distinct left(o.day, 7) m from book_days o where o.deleted_at is null and length(o.day) = 10 and o.day >= f and o.day <= t and o.day < bk) x
    left join book_days b on b.day = x.m and b.deleted_at is null order by 1
$$;
-- a day's sales, cost and profit; aside = the profit of sales the workbook never wrote down (the SIM cards'), so profit =
-- sales - cost + aside
create or replace function bp_book_sums(g jsonb, out sales bigint, out cost bigint, out profit bigint, out aside bigint)
language plpgsql immutable set search_path = public as $$
declare parts boolean := g ?| array['sims','vouchers','rest','repairs']; sold bigint;
begin
  sales := coalesce((g->>'total')::bigint, (g->>'sales')::bigint, 0);
  profit := case when parts then coalesce((g->>'sims')::bigint, 0) + coalesce((g->>'vouchers')::bigint, 0) + coalesce((g->>'rest')::bigint, 0) + coalesce((g->>'repairs')::bigint, 0)
                 else coalesce((g->>'profit')::bigint, 0) end;
  sold := case when g ? 'total' or not parts then profit else coalesce((g->>'rest')::bigint, 0) + coalesce((g->>'repairs')::bigint, 0) end;
  cost := coalesce((g->>'cost')::bigint, case when g ?| array['total','sales'] then sales - sold else 0 end);
  aside := profit - (sales - cost);
end $$;
-- the products and the maintenance of a day («المبيعات» of the month table)
create or replace function bp_book_goods(g jsonb) returns bigint language sql immutable set search_path = public as
$$ select coalesce((g->>'sales')::bigint, (g->>'total')::bigint, 0) $$;
-- what the old days add to a range; null = no old day in it
create or replace function bp_book_totals(f text, t text, bk text) returns jsonb language sql stable security definer set search_path = public as $$
  select case when x.days > 0 then x.j || m.j || jsonb_build_object('till', bk) end from (
    select count(*) days, jsonb_build_object('days', count(*), 'from', min(o.d), 'to', max(o.d), 'sales', sum(s.sales)::bigint, 'cost', sum(s.cost)::bigint, 'aside', sum(s.aside)::bigint,
             'n', sum(o.n)::bigint, 'ns', sum(case when o.n > 0 then s.sales else 0 end)::bigint,
             'buy_box', sum(coalesce((o.figs->>'buy_box')::bigint, 0))::bigint, 'buy_drawer', sum(coalesce((o.figs->>'buy_drawer')::bigint, 0))::bigint) j
      from bp_book_days(f, t, bk) o cross join lateral bp_book_sums(o.figs) s) x
  cross join (
    select jsonb_build_object('rent', coalesce(sum((box->>'rent')::bigint) filter (where whole), 0), 'power', coalesce(sum((box->>'power')::bigint) filter (where whole), 0),
             'pay', coalesce(sum((box->>'pay')::bigint) filter (where whole), 0), 'other', coalesce(sum((box->>'other')::bigint) filter (where whole), 0),
             'part', coalesce(jsonb_agg(m order by m) filter (where not whole and exists (select 1 from jsonb_each_text(box) e where e.value::bigint <> 0)), '[]')) j
      from bp_book_months(f, t, bk)) m
$$;

-- ============================================================================ the products and the maintenance alone
-- the report's group of a line (mirror of shared/salesrep.mjs groupOf): g = sales_rules.sales_report.groups
create or replace function bp_sale_group(cid uuid, kind text, mt boolean, g jsonb) returns text language plpgsql stable security definer set search_path = public as $$
declare c uuid := cid; n int := 0; hit text; pick constant text[] := array['vouchers','sims','repairs'];
begin
  if mt then return 'repairs'; end if;
  while c is not null and n < 6 loop
    n := n + 1;
    select x.parent_id, (select k from unnest(pick) with ordinality u(k, o) where jsonb_typeof(g->k) = 'array' and g->k ? x.id::text order by o limit 1)
      into c, hit from categories x where x.id = c and x.deleted_at is null;
    if hit is not null then return hit; end if;
  end loop;
  if kind = 'service' then return 'repairs'; end if;
  if coalesce(g->>'by_kind', 'true') <> 'false' then
    if kind = 'credit' then return 'vouchers'; elsif kind = 'demand' then return 'sims'; end if;
  end if;
  return 'other';
end $$;
-- what was sold per hour and seller, without the days of the workbook: goods = the products and the maintenance alone (ok =
-- there were any), v = everything, c = its cost, side = the profit of the rest (the SIM cards and the vouchers)
create or replace function bp_goods(f text, t text, bk text) returns table(at text, who uuid, ok boolean, goods bigint, v bigint, c bigint, side bigint)
language sql stable security definer set search_path = public as $$
  with l as (select left(x.at, 13) at, s.created_by who, x.cid, x.kind, x.mt, sum(x.v) v, sum(x.c) c from bp_sold_lines(f, t) x join sales s on s.id = x.sale
              where not bp_in_book(s.sold_at, bk) group by 1, 2, 3, 4, 5),
  g as (select q.*, bp_sale_group(q.cid, q.kind, q.mt, r.g) in ('other','repairs') ok
          from (select distinct cid, kind, mt from l) q cross join (select bp_sale_rules()->'sales_report'->'groups' g) r)
  select l.at, l.who, bool_or(g.ok), coalesce(sum(l.v) filter (where g.ok), 0)::bigint, sum(l.v)::bigint, sum(coalesce(l.c, 0))::bigint,
         coalesce(sum(coalesce(l.v, 0) - coalesce(l.c, 0)) filter (where not g.ok), 0)::bigint
    from l join g on g.cid is not distinct from l.cid and g.kind is not distinct from l.kind and g.mt = l.mt group by 1, 2
$$;
-- the last two years for the seasons and the months compared: {days: [[day, products and maintenance, whole profit, the part
-- of it from the SIM cards and the vouchers]], box: [[month, its fixed costs and other profits, whole]], exp: [[month, the
-- program's running expenses]]}
create or replace function bp_book_history(f text, t text, bk text) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'days', (select coalesce(jsonb_agg(jsonb_build_array(z.d, z.g, z.p, z.e) order by z.d), '[]') from (select u.d, sum(u.g)::bigint g, sum(u.p)::bigint p, sum(u.e)::bigint e from (
        select o.d, bp_book_goods(o.figs) g, s.profit p, coalesce((o.figs->>'sims')::bigint, 0) + coalesce((o.figs->>'vouchers')::bigint, 0) e from bp_book_days(f, t, bk) o cross join lateral bp_book_sums(o.figs) s
        union all select left(x.at, 10), x.goods, x.v - x.c, x.side from bp_goods(f, bp_day_after(t), bk) x) u group by u.d) z),
    'box', (select coalesce(jsonb_agg(jsonb_build_array(m, box, whole::int) order by m), '[]') from bp_book_months(f, t, bk)),
    'exp', (select coalesce(jsonb_agg(jsonb_build_array(z.m, z.v) order by z.m), '[]') from (select left(e.spent_at, 7) m, sum(e.amount)::bigint v
        from expenses e join expense_categories c on c.id = e.category_id where e.deleted_at is null and c.kind <> 'stock' and e.spent_at >= f and e.spent_at < bp_day_after(t) group by 1) z))
$$;

-- ============================================================================ the import screen and the settings
-- a row as the program keeps it, or null (mirror of shared/book-days.mjs bookRowOf)
create or replace function bp_book_row(r jsonb) returns jsonb language plpgsql immutable set search_path = public as $$
declare d text := coalesce(r->>'day', ''); g jsonb := case when coalesce(jsonb_typeof(r->'figs'), 'null') = 'null' then '{}' else r->'figs' end; m boolean := length(d) = 7; nt jsonb := '[]';
begin
  if d !~ '^20\\d\\d-(0[1-9]|1[0-2])(-\\d\\d)?$' or jsonb_typeof(g) <> 'object' then return null; end if;
  if not m and (right(d, 2) < '01' or d > bp_book_end(left(d, 7))) then return null; end if;
  if exists (select 1 from jsonb_each(g) e(k, v) where not case
      when k = 'x' and not m then jsonb_typeof(v) = 'object' and not exists (select 1 from jsonb_each(case when jsonb_typeof(v) = 'object' then v else '{}' end) y(k2, w) where not case
        when k2 = 'staff' then jsonb_typeof(w) = 'string' and length(w #>> '{}') <= 60
        when k2 = any (array['move','capital','corp','n_jawwy','n_stc','n_stc6','n_stc12']) then case when jsonb_typeof(w) = 'number' then abs((w #>> '{}')::numeric) <= 1e10 else false end
        else false end)
      when k = any (case when m then array['rent','power','pay','other']
                         else array['sales','total','cost','profit','sims','vouchers','rest','repairs','balance','recharge','box','keep','buy_box','buy_drawer'] end)
        then case when jsonb_typeof(v) = 'number' then abs((v #>> '{}')::numeric) <= 1e10 and (v #>> '{}')::numeric = trunc((v #>> '{}')::numeric) else false end
      else false end) then return null; end if;
  if not m and jsonb_typeof(r->'note') = 'array' then
    select coalesce(jsonb_agg(z.x order by z.o), '[]') into nt from (
      select left(trim(regexp_replace(coalesce(e.x, ''), '\\s+', ' ', 'g')), 300) x, e.o from jsonb_array_elements_text(r->'note') with ordinality e(x, o)
       where trim(regexp_replace(coalesce(e.x, ''), '\\s+', ' ', 'g')) <> '' order by e.o limit 20) z;
  end if;
  select coalesce(jsonb_object_agg(k, case when k = 'x' then v else to_jsonb((v #>> '{}')::numeric::bigint) end), '{}') into g from jsonb_each(g) e(k, v);
  return jsonb_build_object('day', d, 'figs', g, 'note', nt);
end $$;
create or replace function bp_book_json(b book_days) returns jsonb language sql stable set search_path = public as
$$ select jsonb_build_object('day', b.day, 'figs', b.figs::jsonb, 'note', case when b.note = '' then '[]'::jsonb else to_jsonb(string_to_array(b.note, E'\\n')) end) $$;

-- {rows?: true (the owner's import plan)} -> {first, cut, may, count, from, to, rows?}
create or replace function bp_bookdays_get(a jsonb default '{}') returns jsonb language plpgsql stable security definer set search_path = public as $$
declare may boolean; res jsonb; ow boolean;
begin
  perform bp_require(array['owner','staff']);
  ow := bp_role() = 'owner'; may := bp_book_may();
  if not (ow or bp_can('reports', 'view') or bp_can('close', 'view') or bp_can('settings', 'view')) then perform bp_raise('FORBIDDEN'); end if;
  select jsonb_build_object('first', coalesce(bp_first_close(), ''), 'cut', bp_book_cut(), 'may', may,
           'count', count(*), 'from', min(day), 'to', max(day)) into res from book_days where may and deleted_at is null and length(day) = 10;
  if ow and coalesce(a->>'rows', '') = 'true' then
    res := res || jsonb_build_object('rows', (select coalesce(jsonb_agg(bp_book_json(b) order by b.day), '[]') from book_days b where b.deleted_at is null));
  end if;
  return res;
end $$;

-- {rows: planBookDays(…).rows, file, batch} -> {batch, created, updated, same, skipped: days, months: the months whose costs it
-- wrote}. A day of the program's own is skipped; a row that is there already is changed, never added twice, and keeps what it
-- held for the undo
create or replace function bp_bookdays_import(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare rws jsonb := a->'rows'; b uuid := coalesce(bp_uuid_or_null(a->>'batch'), gen_random_uuid()); fname text := nullif(left(trim(coalesce(a->>'file', '')), 200), '');
  till text; r jsonb; x jsonb; was book_days; live boolean; one int; n_new int := 0; n_upd int := 0; n_same int := 0; n_skip int := 0; n_mon int := 0;
begin
  perform bp_require(array['owner']);
  if rws is null or jsonb_typeof(rws) <> 'array' or jsonb_array_length(rws) = 0 then perform bp_raise('IMPORT_EMPTY'); end if;
  if jsonb_array_length(rws) > 3000 then perform bp_raise('IMPORT_TOO_MANY'); end if;
  if exists (select 1 from jsonb_array_elements(rws) e where bp_book_row(e) is null) then perform bp_raise('INVALID_INPUT'); end if;
  till := bp_book_cut();
  for r in select e from jsonb_array_elements(rws) e loop
    x := bp_book_row(r); one := case when length(x->>'day') = 10 then 1 else 0 end;
    -- (a month counts from its first day)
    if rpad(x->>'day', 10, '-01') >= till then n_skip := n_skip + one; continue; end if;
    select * into was from book_days where id = bp_uuid5('daybook:' || (x->>'day')) for update;
    live := found and was.deleted_at is null;
    if live and was.figs::jsonb = x->'figs' and bp_book_json(was)->'note' = x->'note' then n_same := n_same + one; continue; end if;
    insert into book_days as k (id, day, figs, note, file, batch) values (bp_uuid5('daybook:' || (x->>'day')), x->>'day', (x->'figs')::text,
        (select coalesce(string_agg(e, E'\\n' order by o), '') from jsonb_array_elements_text(x->'note') with ordinality q(e, o)), fname, b::text)
      on conflict (id) do update set figs = excluded.figs, note = excluded.note, file = excluded.file, batch = excluded.batch, deleted_at = null, updated_at = greatest(now(), k.updated_at + interval '1 millisecond'),
        -- what it held, with the import that had added it (so that one can still be undone after this one)
        prev = case when live then (jsonb_build_object('figs', was.figs::jsonb, 'note', bp_book_json(was)->'note') || case when was.batch is not null and was.prev is null then jsonb_build_object('batch', was.batch) else '{}' end)::text end;
    if one = 0 then n_mon := n_mon + 1; elsif live then n_upd := n_upd + 1; else n_new := n_new + 1; end if;
  end loop;
  perform bp_log('import.apply', 'import', 'close', null, fname, jsonb_build_object('entity', 'closes', 'file_name', fname, 'rows', jsonb_array_length(rws), 'created', n_new, 'updated', n_upd,
                 'unchanged', n_same, 'skipped', n_skip, 'batch_id', b));
  return jsonb_build_object('batch', b, 'created', n_new, 'updated', n_upd, 'same', n_same, 'skipped', n_skip, 'months', n_mon);
end $$;

-- {batch}: what one import added goes, what it changed comes back -> {removed, restored: days}
create or replace function bp_bookdays_undo(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare b uuid := bp_uuid_or_null(a->>'batch'); n int; m int;
begin
  perform bp_require(array['owner']);
  if b is null then perform bp_raise('INVALID_INPUT'); end if;
  with gone as (update book_days set deleted_at = now(), batch = null, updated_at = greatest(now(), updated_at + interval '1 millisecond') where deleted_at is null and batch = b::text and prev is null returning day)
    select count(*) filter (where length(day) = 10) into n from gone;
  with back as (update book_days k set figs = coalesce(k.prev::jsonb->'figs', '{}')::text, note = (select coalesce(string_agg(e, E'\\n' order by o), '') from jsonb_array_elements_text(coalesce(k.prev::jsonb->'note', '[]')) with ordinality q(e, o)),
         batch = k.prev::jsonb->>'batch', prev = null, updated_at = greatest(now(), k.updated_at + interval '1 millisecond') where k.deleted_at is null and k.batch = b::text returning k.day)
    select count(*) filter (where length(day) = 10) into m from back;
  perform bp_log('import.undo', 'import', 'close', null, null, jsonb_build_object('entity', 'closes', 'batch_id', b, 'removed', n, 'restored', m));
  return jsonb_build_object('removed', n, 'restored', m);
end $$;

-- every old day goes (Settings › Import & export «حذف الأيام»); the workbook can be imported again
create or replace function bp_bookdays_clear(a jsonb default '{}') returns jsonb language plpgsql security definer set search_path = public as $$
declare n int; m int;
begin
  perform bp_require(array['owner']);
  select count(*) into n from book_days where deleted_at is null and length(day) = 10;
  update book_days set deleted_at = now(), batch = null, prev = null, updated_at = greatest(now(), updated_at + interval '1 millisecond') where deleted_at is null;
  get diagnostics m = row_count;
  if m > 0 then perform bp_log('import.clear', 'import', 'close', null, null, jsonb_build_object('entity', 'closes', 'removed', n), 'alert'); end if;
  return jsonb_build_object('removed', n);
end $$;

-- {month, rent?, power?, pay?, other?}: the month's fixed costs and other profits, typed under the month table. A month the
-- program closes itself takes its costs from the expenses, so only «other» is kept there. An undo leaves it as typed
create or replace function bp_bookdays_costs(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare mo text := coalesce(a->>'month', ''); till text; r jsonb; old jsonb := '{}'; was book_days;
begin
  perform bp_require(array['owner']);
  till := bp_book_cut();
  select bp_book_row(jsonb_build_object('day', mo, 'figs', coalesce(jsonb_object_agg(k, a->k), '{}'))) into r from unnest(array['rent','power','pay','other']) k
   where coalesce(a->k, 'null') not in ('null', '0', '""', 'false');
  if r is null or length(mo) <> 7 or not exists (select 1 from book_days where deleted_at is null and length(day) = 10 and left(day, 7) = mo and day < till) then perform bp_raise('INVALID_INPUT'); end if;
  r := r->'figs';
  if bp_book_end(mo) >= till then r := r - array['rent','power','pay']; end if;
  select * into was from book_days where id = bp_uuid5('daybook:' || mo) for update;
  if found and was.deleted_at is null then old := was.figs::jsonb; end if;
  if old = r then return r; end if;
  insert into book_days as k (id, day, figs) values (bp_uuid5('daybook:' || mo), mo, r::text)
    on conflict (id) do update set figs = excluded.figs, note = '', file = null, batch = null, prev = null, deleted_at = null, updated_at = greatest(now(), k.updated_at + interval '1 millisecond');
  perform bp_log('close.costs', 'vault', 'close', null, mo, jsonb_build_object('month', mo, 'was', old, 'now', r));
  return r;
end $$;

-- ============================================================================ the reports count them
-- (1.0, 1.4, 1.9.8) + 3.21: b = what the old days add; the program's invoices of those days, and their returns, are left out
create or replace function bp_range_totals(f text, t text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare rs record; re record; ad record; ac record; ar record; v_sales bigint; v_vat bigint; v_cogs bigint; net_sales bigint; gross bigint;
  bk text := bp_book_till(); b jsonb := bp_book_totals(f, t, bk); box bigint := coalesce((b->>'rent')::bigint + (b->>'power')::bigint + (b->>'pay')::bigint, 0);
begin
  select coalesce(sum(total),0) sales, coalesce(sum(vat),0) vat, coalesce(sum(cost_total),0) cogs, coalesce(sum(discount),0) discount, count(*) cnt
    into rs from sales where status = 'paid' and deleted_at is null and sold_at >= f and sold_at < bp_add_days(t, 1) and not bp_in_book(sold_at, bk);
  select coalesce(sum(d.total) filter (where d.doc_type = 'CN'), 0) cn_total, coalesce(sum(d.total) filter (where d.doc_type = 'DN'), 0) dn_total,
         coalesce(sum(d.vat) filter (where d.doc_type = 'CN'), 0) cn_vat, coalesce(sum(d.vat) filter (where d.doc_type = 'DN'), 0) dn_vat,
         coalesce(sum(d.total) filter (where d.doc_type = 'CN' and d.purpose = 'return'), 0) returns,
         count(*) filter (where d.doc_type = 'CN' and d.purpose = 'return') returns_count
    into ad from adjustments d join sales s on s.id = d.sale_id
   where d.deleted_at is null and d.purpose in ('return','edit') and s.status = 'paid' and d.issued_at >= f and d.issued_at < bp_add_days(t, 1) and not bp_in_book(s.sold_at, bk);
  select coalesce(sum(i.cost * i.qty) filter (where d.doc_type = 'CN' and i.restock in ('stock','none')), 0) cn_cost,
         coalesce(sum(i.cost * i.qty) filter (where d.doc_type = 'DN'), 0) dn_cost,
         coalesce(sum(i.cost * i.qty) filter (where d.doc_type = 'CN' and i.restock = 'damaged'), 0) damaged
    into ac from adjustment_items i join adjustments d on d.id = i.adjustment_id join sales s on s.id = d.sale_id
   where i.deleted_at is null and d.deleted_at is null and d.purpose in ('return','edit') and s.status = 'paid'
     and d.issued_at >= f and d.issued_at < bp_add_days(t, 1) and not bp_in_book(s.sold_at, bk);
  select coalesce(sum(case when c.kind <> 'stock' then e.amount end),0) opex,
         coalesce(sum(case when c.kind = 'stock' then e.amount end),0) stock,
         coalesce(sum(case when c.kind = 'fixed' then e.amount end),0) fixed,
         coalesce(sum(case when c.kind = 'variable' then e.amount end),0) variable,
         coalesce(sum(e.amount),0) total
    into re from expenses e join expense_categories c on c.id = e.category_id
    where e.deleted_at is null and e.spent_at >= f and e.spent_at < bp_add_days(t, 1);
  -- 1.9.8: the old program's archive (sales_rules.data_io.archive_in_reports)
  select coalesce(sum(total) filter (where kind = 'sale'), 0) st, coalesce(sum(vat) filter (where kind = 'sale'), 0) sv,
         coalesce(sum(cost_total) filter (where kind = 'sale'), 0) sc, count(*) filter (where kind = 'sale') sn,
         coalesce(sum(abs(total)) filter (where kind = 'return'), 0) rt, coalesce(sum(abs(vat)) filter (where kind = 'return'), 0) rv,
         coalesce(sum(cost_total) filter (where kind = 'return'), 0) rc, count(*) filter (where kind = 'return') rn
    into ar from sales_archive where bp_arch_on() and deleted_at is null and doc_at >= f and doc_at < bp_add_days(t, 1) and not bp_in_book(doc_at, bk);
  v_sales := rs.sales - ad.cn_total + ad.dn_total + ar.st - ar.rt + coalesce((b->>'sales')::bigint, 0); v_vat := rs.vat - ad.cn_vat + ad.dn_vat + ar.sv - ar.rv;
  v_cogs := rs.cogs - ac.cn_cost + ac.dn_cost + ar.sc - ar.rc + coalesce((b->>'cost')::bigint, 0);
  net_sales := v_sales - v_vat; gross := net_sales - v_cogs + coalesce((b->>'aside')::bigint, 0);
  return jsonb_build_object('sales', v_sales, 'vat', v_vat, 'netSales', net_sales, 'cogs', v_cogs, 'discount', rs.discount, 'count', rs.cnt + ar.sn + coalesce((b->>'n')::bigint, 0),
    'gross', gross, 'opex', re.opex + box, 'fixed', re.fixed + box, 'variable', re.variable, 'stockPurchases', re.stock, 'expensesTotal', re.total + box,
    'net', gross + coalesce((b->>'other')::bigint, 0) - re.opex - box, 'returns', ad.returns + ar.rt, 'returnsCount', ad.returns_count + ar.rn, 'damagedCost', ac.damaged)
    || case when b is null then '{}' else jsonb_build_object('old', b) end;
end $$;

create or replace function bp_by_payment(f text, t text) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('payment_method', m, 'total', tot, 'count', cnt) order by m), '[]') from (
    select m, sum(amt)::bigint tot, sum(c)::int cnt from (
      select payment_method m, total - credit_applied - coalesce(card_part, 0) amt, 1 c from sales
       where status = 'paid' and deleted_at is null and sold_at >= f and sold_at < bp_add_days(t, 1) and not bp_in_book(sold_at, (select bp_book_till()))
      union all
      -- 1.4: the card part of a split cash sale is card money
      select 'card', card_part, 0 from sales
       where status = 'paid' and deleted_at is null and coalesce(card_part, 0) > 0 and sold_at >= f and sold_at < bp_add_days(t, 1) and not bp_in_book(sold_at, (select bp_book_till()))
      union all
      select d.method, case when d.doc_type = 'CN' then -d.paid else d.paid end, 0 from adjustments d join sales s on s.id = d.sale_id
       where d.deleted_at is null and d.purpose in ('return','edit') and s.status = 'paid' and d.issued_at >= f and d.issued_at < bp_add_days(t, 1)
         and not bp_in_book(s.sold_at, (select bp_book_till()))
      union all
      -- 1.9.8: the archive (its payment text read as cash / card / transfer; anything else counts as cash)
      select coalesce(bp_pay_of(payment), 'cash'), case when kind = 'sale' then abs(total) else -abs(total) end, case when kind = 'sale' then 1 else 0 end
        from sales_archive where bp_arch_on() and deleted_at is null and doc_at >= f and doc_at < bp_add_days(t, 1) and not bp_in_book(doc_at, (select bp_book_till()))
    ) u where m in ('cash','card','transfer') group by m) z
$$;

create or replace function bp_by_terminal(f text, t text) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('terminal', k, 'count', cnt, 'total', tot) order by tot desc), '[]') from (
    -- what was charged on the terminal: the store-credit part of a sale is not card money (as on the PC)
    select coalesce(nullif(card_terminal, ''), 'manual') k, count(*)::int cnt,
           sum(case when payment_method = 'card' then total - coalesce(credit_applied, 0) else card_part end)::bigint tot from sales
     where status = 'paid' and deleted_at is null and (payment_method = 'card' or coalesce(card_part, 0) > 0)
       and sold_at >= f and sold_at < bp_add_days(t, 1) and not bp_in_book(sold_at, (select bp_book_till()))
     group by 1) z
$$;

create or replace function bp_top_products(f text, t text, show boolean) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by (x->>'revenue')::bigint desc), '[]') from (
    select jsonb_build_object('name', min(name), 'qty', sum(qty), 'revenue', sum(rev), 'profit', case when show then sum(prof) end) x from (
      select coalesce(i.product_id::text, i.name) k, i.name, i.qty, i.line_total rev, i.line_total - i.cost * i.qty prof
        from sale_items i join sales s on s.id = i.sale_id
       where s.status = 'paid' and s.sold_at >= f and s.sold_at < bp_add_days(t, 1) and not bp_in_book(s.sold_at, (select bp_book_till()))
      union all
      select coalesce(ai.product_id::text, ai.name), ai.name,
             case when d.doc_type = 'CN' then -ai.qty else ai.qty end,
             case when d.doc_type = 'CN' then -ai.line_total else ai.line_total end,
             case when d.doc_type = 'CN' then -(ai.line_total - case when ai.restock in ('stock','none') then ai.cost * ai.qty else 0 end)
                  else ai.line_total - ai.cost * ai.qty end
        from adjustment_items ai join adjustments d on d.id = ai.adjustment_id join sales s on s.id = d.sale_id
       where ai.deleted_at is null and d.deleted_at is null and d.purpose in ('return','edit') and s.status = 'paid'
         and d.issued_at >= f and d.issued_at < bp_add_days(t, 1) and not bp_in_book(s.sold_at, (select bp_book_till()))
      union all
      select coalesce(x.product_id::text, x.name), x.name, x.q, x.v, x.v - x.c from bp_arch_lines() x
       where x.doc_at >= f and x.doc_at < bp_add_days(t, 1) and not bp_in_book(x.doc_at, (select bp_book_till()))
    ) u group by k order by sum(rev) desc limit 10) z
$$;

-- the sales of each day for the target: [{d, total}], cnt = 'all' (every paid invoice) or 'products'
create or replace function bp_target_days(cnt text, f text, t text, bk text) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('d', z.d, 'total', z.tot) order by z.d), '[]') from (
    select left(u.at, 10) d, sum(u.v)::bigint tot from (
      select g.at, g.goods v from bp_goods(f, bp_day_after(t), bk) g where cnt = 'products' and g.ok
      union all select s.sold_at, s.total from sales s where cnt = 'all' and s.status = 'paid' and s.deleted_at is null and s.sold_at >= f and s.sold_at < bp_day_after(t) and not bp_in_book(s.sold_at, bk)) u group by 1
    union all
    select o.d, case when cnt = 'products' then bp_book_goods(o.figs) else x.sales end from bp_book_days(f, t, bk) o cross join lateral bp_book_sums(o.figs) x
     where case when cnt = 'products' then bp_book_goods(o.figs) else x.sales end <> 0) z
$$;

-- {count?: 'all' | 'products'} (default: the setting). The strong weekdays are only ratios, so everybody gets the same ones,
-- with the old days; \`daily\` has them for whoever sees profits, their hours (the old program's invoices) are in \`hourly\`
create or replace function bp_perf_targets(a jsonb default '{}') returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r text := bp_require(array['owner','staff']); t text := bp_today(); me uuid := auth.uid(); shop boolean := bp_perf_shop_may();
  f63 text := bp_add_days(t, -62); f56 text := bp_add_days(t, -56); f28 text := bp_add_days(t, -27); fm text; t1 text := bp_add_days(t, 1);
  cnt text := coalesce(case when a->>'count' in ('all','products') then a->>'count' end, case when bp_perf_cfg()#>>'{targets,count}' = 'products' then 'products' end, 'all');
  bk text := bp_book_till(); ba text := bp_book_till(true); od jsonb;
  v_daily jsonb; v_hourly jsonb; v_dow jsonb; v_hours jsonb; v_present jsonb; v_mine jsonb; v_mrep jsonb; prest numeric := 0;
begin
  fm := least(left(t, 8) || '01', bp_add_days(t, -7));
  -- weekday strength from the 8 weeks before today (same as shared/targets.mjs weights(): average per weekday / mean)
  v_daily := bp_target_days(cnt, f63, t, ba);
  with d as (select x->>'d' d, (x->>'total')::numeric tot from jsonb_array_elements(v_daily) x where x->>'d' >= f56 and x->>'d' < t),
       w as (select extract(dow from d::date)::int k, avg(tot) v from d group by 1),
       m as (select avg(v) mv, count(*) c from w where v > 0)
  select jsonb_agg(case when m.c >= 4 and w.v is not null and m.mv > 0 then round(w.v / m.mv, 4) end order by g.k) into v_dow
    from generate_series(0, 6) g(k) left join w on w.k = g.k cross join m;
  if shop then
    if bk <> ba then v_daily := bp_target_days(cnt, f63, t, bk); end if;
    select coalesce(jsonb_agg(jsonb_build_object('dow', z.w, 'hour', z.h, 'total', z.tot) order by z.w, z.h), '[]') into v_hourly
      from (select extract(dow from left(u.at, 10)::date)::int w, substr(u.at, 12, 2)::int h, sum(u.v)::bigint tot from (
              select g.at, g.goods v from bp_goods(f56, t, bk) g where cnt = 'products' and g.ok
              union all select s.sold_at, s.total from sales s where cnt = 'all' and s.status = 'paid' and s.deleted_at is null and s.sold_at >= f56 and s.sold_at < t and not bp_in_book(s.sold_at, bk)
              union all select x.doc_at, x.total from sales_archive x where x.kind = 'sale' and x.deleted_at is null and x.doc_at >= f56 and x.doc_at < t and bp_in_book(x.doc_at, bk)) u
             group by 1, 2) z;
    select case when count(*) > 0 then jsonb_build_object('from', min(d), 'to', max(d)) end into od from bp_book_days(f63, t, bk);
  end if;
  with p as (select user_id u, work_date wd, min(local_at) filter (where kind = 'in') i, max(local_at) filter (where kind = 'out') o
               from attendance where deleted_at is null and work_date >= f28 and work_date <= t group by 1, 2),
       h as (select u, round(sum(greatest(0, extract(epoch from (o::timestamp - i::timestamp)) / 3600))::numeric, 1) hrs
               from p where i is not null and o is not null and o > i group by 1)
  select coalesce(jsonb_object_agg(u::text, hrs), '{}') into v_hours from h where hrs > 0;
  select coalesce(jsonb_agg(distinct user_id::text), '[]') into v_present from attendance where deleted_at is null and work_date = t and kind = 'in';
  select coalesce(jsonb_agg(jsonb_build_object('d', z.d, 'total', z.tot) order by z.d), '[]') into v_mine
    from (select left(u.at, 10) d, sum(u.v)::bigint tot from (
            select g.at, g.goods v from bp_goods(fm, t1, '') g where cnt = 'products' and g.ok and g.who = me
            union all select s.sold_at, s.total from sales s where cnt = 'all' and s.status = 'paid' and s.deleted_at is null and s.created_by = me and s.sold_at >= fm and s.sold_at < t1) u group by 1) z;
  select coalesce(jsonb_agg(jsonb_build_object('d', z.d, 'count', z.c) order by z.d), '[]') into v_mrep
    from (select left(r.delivered_at, 10) d, count(*) c from repairs r where r.deleted_at is null and r.status = 'delivered' and r.tech_id = me
             and r.delivered_at >= fm group by 1) z;
  if not shop then
    select coalesce(sum(value::numeric), 0) into prest from jsonb_each_text(v_hours) where key <> me::text and v_present ? key;
    v_hours := jsonb_build_object(me::text, coalesce((v_hours->>me::text)::numeric, 0),
                                  '_rest', (select coalesce(sum(value::numeric), 0) from jsonb_each_text(v_hours) where key <> me::text));
    v_present := case when v_present ? me::text then jsonb_build_array(me::text) else '[]' end;
    v_daily := null; v_hourly := null;
  end if;
  return jsonb_build_object('today', t, 'shop', shop, 'count', cnt, 'daily', v_daily, 'hourly', v_hourly, 'ndays', 8, 'dow', v_dow, 'hours', v_hours,
    'present', v_present, 'present_rest', prest, 'mine', v_mine, 'mine_repairs', v_mrep, 'me', me) || case when od is null then '{}' else jsonb_build_object('old', od) end;
end $$;

-- a range's sales and invoices for Insights; known = the sales of the days whose invoices are known (the average invoice)
create or replace function bp_book_known(x jsonb) returns jsonb language sql immutable set search_path = public as $$
  select jsonb_build_object('revenue', x->'sales', 'invoices', x->'count')
    || case when x ? 'old' then jsonb_build_object('known', (x->>'sales')::bigint - (x#>>'{old,sales}')::bigint + (x#>>'{old,ns}')::bigint) else '{}' end
$$;

-- ---------- the longer functions, changed in place: {old text, new text, old text, new text, …} ----------
create or replace function pg_temp.bp_patch(fn text, c text[]) returns void language plpgsql as $$
declare f text := replace(pg_get_functiondef(fn::regprocedure), E'\\r', ''); o text; n text; i int := 1;
begin
  while i < array_length(c, 1) loop
    o := replace(c[i], E'\\r', ''); n := replace(c[i + 1], E'\\r', ''); -- a copy saved on Windows has CRLF line ends
    if position(n in f) = 0 then
      if position(o in f) = 0 then raise exception '%: text % was not found', fn, (i + 1) / 2; end if;
      f := replace(f, o, n);
    end if;
    i := i + 2;
  end loop;
  execute f;
end $$;

-- {old: false} = without the old days (the VAT summary: the program's invoices only). The old months' fixed costs show under
-- the shop's own expense categories
select pg_temp.bp_patch('bp_reports_get(jsonb)', array[
  'st text; nx text; aa text; bb text;
begin
', 'st text; nx text; aa text; bb text;
  nb text := set_config(''bp.no_book'', case when a->>''old'' = ''false'' then ''1'' else '''' end, true); bk text := bp_book_till(); b jsonb;
begin
',
  '  days := (t::date - f::date) + 1;
', '  b := bp_book_totals(f, t, bk);
  days := (t::date - f::date) + 1;
',
  '        select jsonb_build_object(''name_ar'', c.name_ar, ''name_en'', c.name_en, ''kind'', c.kind, ''color'', c.color, ''total'', sum(e.amount), ''count'', count(*)) x
        from expenses e join expense_categories c on c.id = e.category_id
        where e.deleted_at is null and e.spent_at >= f and e.spent_at < bp_add_days(t, 1) group by c.id) z), ''[]''),',
  '        select jsonb_build_object(''name_ar'', coalesce(c.name_ar, max(u.ar)), ''name_en'', coalesce(c.name_en, max(u.en)), ''kind'', coalesce(c.kind, ''fixed''), ''color'', coalesce(c.color, ''#6B7088''), ''total'', sum(u.v), ''count'', sum(u.n)) x
        from (select e.category_id cid, null::text ar, null::text en, e.amount v, 1 n from expenses e join expense_categories ec on ec.id = e.category_id
               where e.deleted_at is null and e.spent_at >= f and e.spent_at < bp_add_days(t, 1)
              union all select bp_uuid5(''default-expense-category:'' || o.en), o.ar, o.en, (b->>o.k)::bigint, 0
                from (values (''rent'', ''Rent'', ''إيجار''), (''power'', ''Utilities'', ''كهرباء''), (''pay'', ''Salaries'', ''رواتب'')) o(k, en, ar) where coalesce((b->>o.k)::bigint, 0) <> 0) u
        left join expense_categories c on c.id = u.cid group by u.cid, c.name_ar, c.name_en, c.kind, c.color) z), ''[]''),',
  's.sold_at >= f and s.sold_at < bp_add_days(t, 1)
', 's.sold_at >= f and s.sold_at < bp_add_days(t, 1) and not bp_in_book(s.sold_at, bk)
',
  'x.doc_at >= f and x.doc_at < bp_add_days(t, 1)) u', 'x.doc_at >= f and x.doc_at < bp_add_days(t, 1) and not bp_in_book(x.doc_at, bk)) u']);

select pg_temp.bp_patch('bp_dashboard_get(jsonb)', array[
  'where s.status = ''paid'' and s.sold_at >= ms group by', 'where s.status = ''paid'' and s.sold_at >= ms and not bp_in_book(s.sold_at, (select bp_book_till())) group by']);

-- old = [[day, figures, invoices of the old program]], box = [[month, its costs and other profits, whole]], till = the first
-- day with the program's own figures; only when the range has old days. {old: false} = the program's invoices only
select pg_temp.bp_patch('bp_salesrep_lines(jsonb)', array[
  'rws jsonb; ppl jsonb; ex jsonb;
begin
', 'rws jsonb; ppl jsonb; ex jsonb; bk text := case when a->>''old'' = ''false'' then '''' else bp_book_till() end; od jsonb;
begin
',
  'where u = '''' or s.created_by::text = u
', 'where (u = '''' or s.created_by::text = u) and not bp_in_book(s.sold_at, bk)
',
  'x.doc_at >= f and x.doc_at < t) z;', 'x.doc_at >= f and x.doc_at < t and not bp_in_book(x.doc_at, bk)) z;',
  '  return jsonb_build_object(''from'', f, ''to'', bp_add_days(t, -1), ''see_cost'', sc, ''own'', u <> '''', ''rows'', rws, ''people'', ppl, ''exp'', ex);',
  '  select jsonb_agg(jsonb_build_array(o.d, o.figs, o.n) order by o.d) into od from bp_book_days(f, bp_add_days(t, -1), bk) o;
  return jsonb_build_object(''from'', f, ''to'', bp_add_days(t, -1), ''see_cost'', sc, ''own'', u <> '''', ''rows'', rws, ''people'', ppl, ''exp'', ex)
    || case when od is null then ''{}'' else jsonb_build_object(''old'', od, ''till'', bk, ''box'', (select jsonb_agg(jsonb_build_array(m, box, whole::int) order by m) from bp_book_months(f, bp_add_days(t, -1), bk))) end;']);

select pg_temp.bp_patch('bp_close_days(jsonb)', array[
  's0 := coalesce((select min(close_date) from day_closes where deleted_at is null and status = ''approved''), '''');', 's0 := coalesce(bp_first_close(), '''');',
  'ds jsonb; vs jsonb; last_ text;
begin
', 'ds jsonb; vs jsonb; last_ text; bk text := bp_book_till(); od jsonb;
begin
',
  '  return jsonb_build_object(''from'', f, ''to'', l, ''first'', s0,', '  select jsonb_agg(jsonb_build_array(o.d, o.figs, case when o.note = '''' then ''[]''::jsonb else to_jsonb(string_to_array(o.note, E''\\n'')) end) order by o.d) into od from bp_book_days(f, l, bk) o;
  return case when od is null then ''{}'' else jsonb_build_object(''old'', od, ''box'', (select jsonb_agg(jsonb_build_array(m, box, whole::int) order by m) from bp_book_months(f, l, bk))) end
    || jsonb_build_object(''from'', f, ''to'', l, ''first'', s0,']);

-- {seasons?: true}: + history (bp_book_history). known = the sales whose invoices are counted, old = the workbook's days;
-- the products, the pairs and first_sale stay the program's own
select pg_temp.bp_patch('bp_insights_get(jsonb)', array[
  'br uuid; br_def boolean := false; arch boolean;
begin
', 'br uuid; br_def boolean := false; arch boolean; wbk text := bp_book_till(); od jsonb;
begin
',
  '        from (select sold_at, total from sales where status = ''paid'' and deleted_at is null union all select doc_at, total from sales_archive where bp_arch_on() and kind = ''sale'' and deleted_at is null) sa where sold_at >= bp_add_days(t, -83) and sold_at < t1
',
  '        from (select sold_at, total from sales where status = ''paid'' and deleted_at is null and not bp_in_book(sold_at, wbk)
              union all select doc_at, total from sales_archive where kind = ''sale'' and deleted_at is null and (bp_in_book(doc_at, wbk) or (select bp_arch_on()))) sa where sold_at >= bp_add_days(t, -83) and sold_at < t1
',
  '      select left(sold_at, 10) d, sum(total) tot, count(*) cnt from (select sold_at, total from sales where status = ''paid'' and deleted_at is null union all select doc_at, total from sales_archive where bp_arch_on() and kind = ''sale'' and deleted_at is null) sa
       where sold_at >= bp_add_days(t, -729) and sold_at < t1 group by 1) z;
',
  '      select left(sold_at, 10) d, sum(total) tot, count(*) cnt from (select sold_at, total from sales where status = ''paid'' and deleted_at is null union all select doc_at, total from sales_archive where bp_arch_on() and kind = ''sale'' and deleted_at is null) sa
       where sold_at >= bp_add_days(t, -729) and sold_at < t1 and not bp_in_book(sold_at, wbk) group by 1
      union all select o.d, x.sales, o.n from bp_book_days(bp_add_days(t, -729), t, wbk) o cross join lateral bp_book_sums(o.figs) x where x.sales <> 0) z;
  select jsonb_build_object(''old'', jsonb_build_object(''from'', min(o.d), ''to'', max(o.d))) into od from bp_book_days(bp_add_days(t, -729), t, wbk) o having count(*) > 0;
  if od is not null and a->>''seasons'' = ''true'' then od := od || jsonb_build_object(''history'', bp_book_history(bp_add_days(t, -729), t, wbk)); end if;
',
  '    ''totals'', jsonb_build_object(''revenue'', tot->''sales'', ''invoices'', tot->''count''),
    ''prev_totals'', jsonb_build_object(''revenue'', ptot->''sales'', ''invoices'', ptot->''count''),
', '    ''totals'', bp_book_known(tot), ''prev_totals'', bp_book_known(ptot),
',
  '''cat_daily'', v_cat, ''categories'', v_cats);', '''cat_daily'', v_cat, ''categories'', v_cats) || coalesce(od, ''{}'');']);

-- goods {user_id: halalas}: what each person sold that counts for the target, when it isn't every sale
create or replace function bp_target_goods(f text, t text, me uuid default null) returns jsonb language sql stable security definer set search_path = public as $$
  select case when bp_perf_cfg()#>>'{targets,count}' = 'products' then jsonb_build_object('goods', (select coalesce(jsonb_object_agg(z.who, z.g), '{}') from (
    select g.who::text who, sum(g.goods)::bigint g from bp_goods(f, bp_day_after(t), '') g where g.ok and g.who is not null and (me is null or g.who = me) group by 1) z)) else '{}' end
$$;
select pg_temp.bp_patch('bp_perf_facts(jsonb)', array[
  '|| jsonb_build_object(''rewards_may'', bp_perf_rewards_may());', '|| jsonb_build_object(''rewards_may'', bp_perf_rewards_may()) || bp_target_goods(bp_add_days(p.t, 1 - p.n), p.t);']);
select pg_temp.bp_patch('bp_perf_mine(jsonb)', array[
  'p.t, me, false);', 'p.t, me, false) || bp_target_goods(bp_add_days(p.t, 1 - p.n), p.t, me);']);
select pg_temp.bp_patch('bp_data_io_check(jsonb)', array['''log'',''archive_in_reports'']', '''log'',''archive_in_reports'',''book_days'']']);

-- ============================================================================ grants
do $$ declare f text; begin
  foreach f in array array['bp_bookdays_get(jsonb)', 'bp_bookdays_import(jsonb)', 'bp_bookdays_undo(jsonb)', 'bp_bookdays_clear(jsonb)', 'bp_bookdays_costs(jsonb)', 'bp_perf_targets(jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['bp_book_end(text)', 'bp_first_close()', 'bp_book_cut()', 'bp_book_may()', 'bp_book_till(boolean)', 'bp_in_book(text, text)', 'bp_book_days(text, text, text)', 'bp_book_months(text, text, text)',
      'bp_book_sums(jsonb)', 'bp_book_goods(jsonb)', 'bp_book_totals(text, text, text)', 'bp_sale_group(uuid, text, boolean, jsonb)', 'bp_goods(text, text, text)', 'bp_book_history(text, text, text)',
      'bp_book_row(jsonb)', 'bp_book_json(book_days)', 'bp_book_known(jsonb)', 'bp_target_days(text, text, text, text)', 'bp_target_goods(text, text, uuid)',
      'bp_range_totals(text, text)', 'bp_by_payment(text, text)', 'bp_by_terminal(text, text)', 'bp_top_products(text, text, boolean)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;
`;export{e as default};
