const e=`-- 0127 (3.17 «جدولة المصروفات» + «رواتب الموظفين», approved staff-pay previews 0-5, 2026-12-20). Paste after 0126. Safe to run twice.
-- Mirror of shared/staffpay.mjs + electron/staffpay.js (same arguments, results and error codes).
--   * a person's pay is a schedule of «جدولة المصروفات» (2.4 expense_series): expense_series.staff_id (whose pay) and
--     expense_series.pay (shared/staffpay.mjs cleanPay object, JSON text). It is made / changed only from the staff card
--     (bp_staffpay_save), never from the schedule tool (bp_recurring_save refuses it: STAFF_PAY_SERIES).
--   * paying one of its payments (bp_staffpay_pay, «مراجعة ودفع») records the expense in the salaries category and keeps the
--     payslip on the run: expense_runs.detail (JSON text). The amount is worked out by the app (shared/staffpay.mjs computePay)
--     from bp_staffpay_facts (attendance, approved leave, the roster and the rewards log of the period).
--   * who sees pay: the owner, or anyone with the switch staff_pay when Settings › جدولة المصروفات › «من يرى الرواتب» =
--     'perm' (sales_rules.staffpay.who). Everyone else never sees a pay schedule (bp_recurring_raw leaves them out).
--   * «راتبي»: bp_staffpay_mine (a person's own paid payments, when sales_rules.staffpay.mine is on).
--   * permissions: staff_pay (owner-only switch, off in every preset).   * sync: the three columns, sync_rules 41.

alter table expense_series add column if not exists staff_id uuid;
alter table expense_series add column if not exists pay text;
alter table expense_runs add column if not exists detail text;
create index if not exists expense_series_staff on expense_series(staff_id) where staff_id is not null;

-- ============================================================================ settings + who
create or replace function bp_staffpay_cfg() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare o jsonb;
begin
  o := case when jsonb_typeof(bp_sale_rules()->'staffpay') = 'object' then bp_sale_rules()->'staffpay' else '{}' end;
  return jsonb_build_object(
    'on', coalesce(case when jsonb_typeof(o->'on') = 'boolean' then o->'on' end, 'true'),
    'who', case when o->>'who' in ('owner', 'perm') then o->'who' else '"owner"' end,
    'cat', case when bp_uuid_or_null(o->>'cat') is not null then o->'cat' else 'null'::jsonb end,
    'mine', coalesce(case when jsonb_typeof(o->'mine') = 'boolean' then o->'mine' end, 'false'));
end $$;
create or replace function bp_staffpay_may() returns boolean language plpgsql stable security definer set search_path = public as $$
declare c jsonb := bp_staffpay_cfg(); r text := bp_role();
begin
  if r is null or not (c->>'on')::boolean then return false; end if;
  return r = 'owner' or (c->>'who' = 'perm' and r = 'staff' and bp_lim_bool('staff_pay'));
end $$;
create or replace function bp_staffpay_gate() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c jsonb := bp_staffpay_cfg();
begin
  perform bp_require(array['owner','staff']);
  if not (c->>'on')::boolean then perform bp_raise('STAFFPAY_OFF'); end if;
  if not bp_staffpay_may() then perform bp_raise('FORBIDDEN'); end if;
  return c;
end $$;
-- the salaries category: Settings › category, else «رواتب» / Salaries, else the first fixed one
create or replace function bp_staffpay_cat() returns uuid language plpgsql stable security definer set search_path = public as $$
declare c uuid := bp_uuid_or_null(bp_staffpay_cfg()->>'cat'); x uuid;
begin
  if c is not null and exists (select 1 from expense_categories where id = c and deleted_at is null) then return c; end if;
  select id into x from expense_categories where deleted_at is null and (name_ar = 'رواتب' or lower(name_en) = 'salaries') order by created_at limit 1;
  if x is null then select id into x from expense_categories where deleted_at is null and kind = 'fixed' order by created_at limit 1; end if;
  if x is null then perform bp_raise('CATEGORY_REQUIRED'); end if;
  return x;
end $$;
-- a person's current pay schedule (the newest one that has not ended)
create or replace function bp_staffpay_current(uid uuid) returns expense_series language sql stable security definer set search_path = public as $$
  select * from expense_series where staff_id = uid and deleted_at is null and (end_mode <> 'date' or until >= bp_today())
  order by start_date desc, created_at desc limit 1
$$;
create or replace function bp_staffpay_json(v text) returns jsonb language plpgsql immutable as $$
declare j jsonb;
begin
  if v is null or v = '' then return null; end if;
  begin j := v::jsonb; exception when others then return null; end;
  return case when jsonb_typeof(j) = 'object' then j end;
end $$;

-- ============================================================================ the schedule tool keeps out of pay
-- the series (with their category) and their runs; a pay schedule only for whoever sees pay
create or replace function bp_recurring_raw(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare al boolean; pm boolean; s jsonb; r jsonb;
begin
  perform bp_recurring_gate('view');
  al := bp_recurring_sees_all();
  pm := bp_staffpay_may();
  select coalesce(jsonb_agg((to_jsonb(x) - 'sync_xid' - 'pay') || jsonb_build_object('cat_ar', c.name_ar, 'cat_en', c.name_en, 'cat_kind', c.kind, 'cat_color', c.color) order by x.created_at), '[]')
    into s from expense_series x left join expense_categories c on c.id = x.category_id
   where x.deleted_at is null and (x.staff_id is null or pm) and (al or x.created_by = auth.uid() or (x.staff_id is not null and pm));
  select coalesce(jsonb_agg(to_jsonb(u) - 'sync_xid' - 'detail'), '[]') into r from expense_runs u
   where u.deleted_at is null and u.series_id in (select (e->>'id')::uuid from jsonb_array_elements(s) e);
  return jsonb_build_object('series', s, 'runs', r, 'today', bp_today(), 'now', bp_now_local());
end $$;

create or replace function bp_recurring_series_for(sid uuid, manage boolean) returns expense_series
language plpgsql stable security definer set search_path = public as $$
declare s expense_series;
begin
  select * into s from expense_series where id = sid and deleted_at is null;
  if s.id is null then perform bp_raise('NOT_FOUND'); end if;
  if s.staff_id is not null then
    if not bp_staffpay_may() then perform bp_raise('FORBIDDEN'); end if;
    if manage then perform bp_raise('STAFF_PAY_SERIES'); end if;
    return s;
  end if;
  if not bp_recurring_sees_all() and s.created_by is distinct from auth.uid() then perform bp_raise('FORBIDDEN'); end if;
  if manage and bp_role() <> 'owner' and s.created_by is distinct from auth.uid() then perform bp_raise('FORBIDDEN'); end if;
  return s;
end $$;

do $$ begin
  if to_regprocedure('bp_recurring_save_v240(jsonb)') is null then alter function bp_recurring_save(jsonb) rename to bp_recurring_save_v240; end if;
  if to_regprocedure('bp_recurring_pay_v240(jsonb)') is null then alter function bp_recurring_pay(jsonb) rename to bp_recurring_pay_v240; end if;
end $$;
revoke all on function bp_recurring_save_v240(jsonb) from public, anon, authenticated;
revoke all on function bp_recurring_pay_v240(jsonb) from public, anon, authenticated;
create or replace function bp_recurring_save(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from expense_series where id = bp_uuid_or_null(a->>'id') and staff_id is not null) then perform bp_raise('STAFF_PAY_SERIES'); end if;
  return bp_recurring_save_v240(a);
end $$;
create or replace function bp_recurring_pay(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from expense_series where id = bp_uuid_or_null(a->>'series_id') and staff_id is not null) then perform bp_raise('STAFF_PAY_SERIES'); end if;
  return bp_recurring_pay_v240(a);
end $$;

-- ============================================================================ reads
-- everyone's current pay schedule and its runs (the app works out the next payment, shared/recurring.mjs)
create or replace function bp_staffpay_list(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c jsonb := bp_staffpay_gate(); s jsonb; r jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(x) - 'sync_xid' order by x.start_date), '[]') into s from expense_series x
   where x.staff_id is not null and x.deleted_at is null and (x.end_mode <> 'date' or x.until >= bp_today());
  select coalesce(jsonb_agg(to_jsonb(u) - 'sync_xid' - 'detail'), '[]') into r from expense_runs u
   where u.deleted_at is null and u.series_id in (select (e->>'id')::uuid from jsonb_array_elements(s) e);
  return jsonb_build_object('cfg', c, 'series', s, 'runs', r, 'today', bp_today(), 'category_id', bp_staffpay_cat());
end $$;

-- one person: the current schedule and every payment of all their schedules (newest first, with the payslip)
create or replace function bp_staffpay_get(a jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c jsonb := bp_staffpay_gate(); uid uuid := bp_uuid_or_null(a->>'user_id'); s expense_series; r jsonb;
begin
  if uid is null then perform bp_raise('INVALID_INPUT'); end if;
  s := bp_staffpay_current(uid);
  select coalesce(jsonb_agg((to_jsonb(u) - 'sync_xid') || jsonb_build_object('pm', e.payment_method) order by u.due desc), '[]') into r
    from (select * from expense_runs where deleted_at is null and series_id in (select id from expense_series where staff_id = uid) order by due desc limit 60) u
    left join expenses e on e.id = u.expense_id;
  return jsonb_build_object('cfg', c, 'series', case when s.id is null then null else to_jsonb(s) - 'sync_xid' end, 'runs', r, 'today', bp_today(),
    'category_id', bp_staffpay_cat());
end $$;

-- what «مراجعة ودفع» works the amount out from
create or replace function bp_staffpay_facts(a jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare uid uuid := bp_uuid_or_null(a->>'user_id'); f text := a->>'from'; t text := a->>'to';
begin
  perform bp_staffpay_gate();
  if uid is null then perform bp_raise('INVALID_INPUT'); end if;
  if coalesce(f, '') !~ '^\\d{4}-\\d{2}-\\d{2}$' or coalesce(t, '') !~ '^\\d{4}-\\d{2}-\\d{2}$' or f > t then perform bp_raise('INVALID_DATE'); end if;
  return jsonb_build_object(
    'attendance', coalesce((select jsonb_agg(to_jsonb(x) - 'sync_xid' order by x.local_at, x.created_at) from attendance x
                            where x.deleted_at is null and x.user_id = uid and x.work_date between f and t), '[]'),
    'leaves', coalesce((select jsonb_agg(to_jsonb(x) - 'sync_xid') from roster_requests x
                        where x.deleted_at is null and x.kind = 'leave' and x.status = 'approved' and x.user_id = uid and x.work_date between f and t), '[]'),
    'roster', coalesce((select jsonb_agg(to_jsonb(x) - 'sync_xid') from roster x
                        where x.deleted_at is null and x.user_id = uid and x.work_date between f and t and coalesce(x.pub, x.status) in ('planned', 'extra')), '[]'),
    'rewards', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'at', l.at, 'local_at', l.local_at, 'action', l.action, 'entity_id', l.entity_id,
                                                             'entity_label', l.entity_label, 'ref_id', l.ref_id, 'actor_name', l.actor_name, 'details', l.details) order by l.at)
                         from activity_log l where l.category = 'reward' and left(l.local_at, 10) between f and t
                          and ((l.entity_id = uid::text and l.action in ('staff.reward', 'staff.warning')) or l.action = 'staff.reward_cancel')), '[]'),
    'today', bp_today(), 'now', bp_now_local());
end $$;

-- «راتبي»: a person's own paid payments
create or replace function bp_staffpay_mine(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s expense_series;
begin
  perform bp_require(array['owner','staff']);
  if not (bp_staffpay_cfg()->>'on')::boolean or not (bp_staffpay_cfg()->>'mine')::boolean then perform bp_raise('FORBIDDEN'); end if;
  s := bp_staffpay_current(auth.uid());
  return jsonb_build_object('pay', case when s.id is null then null else bp_staffpay_json(s.pay) end,
    'runs', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'series_id', u.series_id, 'due', u.due, 'status', u.status, 'amount', u.amount,
                                                          'detail', bp_staffpay_json(u.detail), 'updated_at', u.updated_at) order by u.due desc)
                      from (select * from expense_runs where deleted_at is null and status = 'paid'
                              and series_id in (select id from expense_series where staff_id = auth.uid()) order by due desc limit 24) u), '[]'));
end $$;

-- ============================================================================ writes
-- save a person's pay. a = {user_id, name, pay (object), series: {category_id, amount, variable, payment_method, description,
-- start_date, freq, every, unit, month_last}} (the app makes series with shared/staffpay.mjs seriesOf). A change from a later
-- date ends the old schedule the day before (when it has payments) and starts a new one.
create or replace function bp_staffpay_save(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := bp_uuid_or_null(a->>'user_id'); p jsonb := a->'pay'; x jsonb := a->'series'; old expense_series; sid uuid; split boolean := false;
  cat uuid; amt bigint; f text; un text; ev int; nm text;
begin
  perform bp_staffpay_gate();
  if uid is null or jsonb_typeof(p) <> 'object' or jsonb_typeof(x) <> 'object' then perform bp_raise('INVALID_INPUT'); end if;
  if coalesce(p->>'type', '') not in ('hourly', 'daily', 'weekly', 'monthly') then perform bp_raise('PAY_TYPE'); end if;
  if coalesce(p->>'rate', '') !~ '^\\d{1,9}$' or (p->>'rate')::bigint <= 0 then perform bp_raise('INVALID_AMOUNT'); end if;
  if coalesce(p->>'start', '') !~ '^\\d{4}-\\d{2}-\\d{2}$' then perform bp_raise('INVALID_DATE'); end if;
  if coalesce(p->>'iban', '') <> '' and p->>'iban' !~ '^SA\\d{22}$' then perform bp_raise('INVALID_IBAN'); end if;
  if length(p::text) > 4000 then perform bp_raise('TOO_LONG'); end if;
  cat := bp_uuid_or_null(x->>'category_id');
  if cat is null or not exists (select 1 from expense_categories where id = cat and deleted_at is null) then cat := bp_staffpay_cat(); end if;
  amt := coalesce(round(nullif(x->>'amount', '')::numeric), 0);
  f := coalesce(x->>'freq', '');
  un := case f when 'daily' then 'day' when 'weekly' then 'week' when 'monthly' then 'month' else coalesce(x->>'unit', '') end;
  ev := case when f = 'custom' then coalesce((x->>'every')::int, 0) else 1 end;
  if f not in ('daily', 'weekly', 'monthly', 'custom') or un not in ('day', 'week', 'month') or ev not between 1 and 365 then perform bp_raise('INVALID_INPUT'); end if;
  if amt < 0 or (not coalesce((x->>'variable')::boolean, false) and amt <= 0) then perform bp_raise('INVALID_AMOUNT'); end if;
  if coalesce(x->>'payment_method', '') not in ('cash', 'card', 'transfer') then perform bp_raise('INVALID_PAYMENT'); end if;
  if coalesce(x->>'start_date', '') !~ '^\\d{4}-\\d{2}-\\d{2}$' or x->>'start_date' < p->>'start' then perform bp_raise('INVALID_DATE'); end if;
  nm := coalesce(nullif(trim(coalesce(a->>'name', '')), ''), (select display_name from staff_access where id = uid), '');
  old := bp_staffpay_current(uid);
  sid := old.id;
  if old.id is not null and p->>'start' > old.start_date
     and exists (select 1 from expense_runs where series_id = old.id and deleted_at is null and status in ('paid', 'skipped')) then
    split := true;
    update expense_series set end_mode = 'date', until = to_char((p->>'start')::date - 1, 'YYYY-MM-DD'),
      updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = old.id;
  end if;
  if sid is null or split then sid := gen_random_uuid(); end if;
  insert into expense_series(id, category_id, amount, variable, payment_method, description, start_date, freq, every, unit, weekdays, month_last, end_mode, until, count,
                             on_due, remind_days, remind_time, notify_to, calendar, paused, created_by, created_by_name, staff_id, pay)
  values (sid, cat, amt, case when coalesce((x->>'variable')::boolean, false) then 1 else 0 end, x->>'payment_method', left('راتب ' || nm, 300), x->>'start_date', f, ev, un,
          null, case when coalesce((x->>'month_last')::boolean, false) then 1 else 0 end, 'never', null, null, 'remind', 1, '09:00', 'owners', 1, 0, auth.uid(), bp_me_name(),
          uid, p::text)
  on conflict (id) do update set category_id = excluded.category_id, amount = excluded.amount, variable = excluded.variable, payment_method = excluded.payment_method,
    description = excluded.description, start_date = excluded.start_date, freq = excluded.freq, every = excluded.every, unit = excluded.unit, weekdays = null,
    month_last = excluded.month_last, end_mode = 'never', until = null, count = null, on_due = 'remind', staff_id = excluded.staff_id, pay = excluded.pay,
    deleted_at = null, updated_at = greatest(now(), expense_series.updated_at + interval '1 millisecond');
  perform bp_log(case when old.id is null then 'staffpay.create' else 'staffpay.update' end, 'staffpay', 'staff', uid::text, nm,
    jsonb_build_object('type', p->>'type', 'from', p->>'start', 'old_type', bp_staffpay_json(old.pay)->>'type',
                       'changed', old.id is not null and (bp_staffpay_json(old.pay)->>'rate') is distinct from (p->>'rate'), 'series_id', sid));
  return bp_staffpay_get(jsonb_build_object('user_id', uid));
end $$;

create or replace function bp_staffpay_remove(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := bp_uuid_or_null(a->>'user_id'); s expense_series;
begin
  perform bp_staffpay_gate();
  if uid is null then perform bp_raise('INVALID_INPUT'); end if;
  s := bp_staffpay_current(uid);
  if s.id is null then return '{"ok":true}'; end if;
  update expense_series set deleted_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = s.id;
  -- an older schedule still running (a change from a later date ended it from that date): it ends yesterday too
  update expense_series set end_mode = 'date', until = least(coalesce(until, to_char(bp_today()::date - 1, 'YYYY-MM-DD')), to_char(bp_today()::date - 1, 'YYYY-MM-DD')),
         updated_at = greatest(now(), updated_at + interval '1 millisecond')
   where staff_id = uid and deleted_at is null and (end_mode <> 'date' or until >= bp_today());
  perform bp_log('staffpay.stop', 'staffpay', 'staff', uid::text, s.description, jsonb_build_object('series_id', s.id));
  return '{"ok":true}';
end $$;

-- «✓ دفع وتسجيل المصروف»: the expense + the paid run with its payslip; the instalments paid go down by one
create or replace function bp_staffpay_pay(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
#variable_conflict use_variable
declare s expense_series; due text := a->>'due'; old expense_runs; amt bigint; pm text; dt text; eid uuid := gen_random_uuid(); run jsonb; p jsonb; det jsonb;
  used text[];
begin
  perform bp_staffpay_gate();
  select * into s from expense_series where id = bp_uuid_or_null(a->>'series_id') and deleted_at is null;
  if s.id is null or s.staff_id is null then perform bp_raise('NOT_FOUND'); end if;
  perform bp_recurring_due_ok(s, due);
  select * into old from expense_runs where id = bp_run_id(s.id, due) and deleted_at is null;
  if old.status = 'paid' then perform bp_raise('RECURRING_PAID'); end if;
  if coalesce(a->>'amount', '') !~ '^\\d{1,12}$' or (a->>'amount')::bigint <= 0 then perform bp_raise('INVALID_AMOUNT'); end if;
  amt := (a->>'amount')::bigint;
  pm := case when a->>'payment_method' in ('cash', 'card', 'transfer') then a->>'payment_method' else s.payment_method end;
  dt := case when coalesce(a->>'date', '') ~ '^\\d{4}-\\d{2}-\\d{2}$' then a->>'date' else bp_today() end;
  det := case when jsonb_typeof(a->'detail') = 'object' then a->'detail' end;
  if det is not null and (length(det::text) > 8000 or jsonb_typeof(det->'lines') is distinct from 'array') then perform bp_raise('INVALID_INPUT'); end if;
  insert into expenses(id, category_id, amount, description, payment_method, attachment, spent_at, created_by)
  values (eid, s.category_id, amt, coalesce(left(nullif(trim(coalesce(a->>'description', '')), ''), 300), s.description), pm, null,
          dt || ' ' || substr(bp_now_local(), 12), auth.uid());
  perform bp_log('expense.create', 'expense', 'expense', eid::text, s.description, jsonb_build_object('amount', amt, 'category_id', s.category_id, 'payment', pm, 'staff_pay', true));
  run := bp_recurring_put_run(s, due, 'paid', eid, case when amt <> s.amount then amt end, old.date_to, null, false);
  update expense_runs set detail = det::text where id = bp_run_id(s.id, due);
  run := run || jsonb_build_object('detail', det);
  -- an advance repaid in instalments: one less on each item paid this time
  if jsonb_typeof(a->'items_used') = 'array' and jsonb_array_length(a->'items_used') > 0 then
    used := array(select jsonb_array_elements_text(a->'items_used'));
    p := bp_staffpay_json(s.pay);
    if p is not null and jsonb_typeof(p->'items') = 'array' then
      p := jsonb_set(p, '{items}', coalesce((select jsonb_agg(case when i->>'id' = any(used) and jsonb_typeof(i->'left') = 'number' and (i->>'left')::int > 0
                                                              then jsonb_set(i, '{left}', to_jsonb((i->>'left')::int - 1)) else i end)
                                             from jsonb_array_elements(p->'items') i), '[]'));
      update expense_series set pay = p::text, updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = s.id;
    end if;
  end if;
  perform bp_log('staffpay.pay', 'staffpay', 'staff', s.staff_id::text, s.description, jsonb_build_object('due', due, 'amount', amt, 'expense_id', eid, 'series_id', s.id));
  return jsonb_build_object('ok', true, 'expense_id', eid, 'run', run);
end $$;

-- a person without the pay right added someone: «حدّد راتب {name}» on the owner's bell
create or replace function bp_staffpay_needed(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := bp_uuid_or_null(a->>'user_id');
begin
  perform bp_require(array['owner','staff']);
  if not (bp_staffpay_cfg()->>'on')::boolean then return '{"ok":false}'; end if;
  if uid is null then perform bp_raise('INVALID_INPUT'); end if;
  perform bp_log('staff.pay_needed', 'staffpay', 'staff', uid::text, left(nullif(trim(coalesce(a->>'name', '')), ''), 80), '{}');
  return '{"ok":true}';
end $$;

-- ============================================================================ permission: staff_pay (owner-only switch)
do $$ declare d text;
begin
  d := pg_get_functiondef('bp_perms_normalize(jsonb)'::regprocedure);
  if position('''staff_pay''' in d) = 0 then
    d := replace(d, '''count_review'']', '''count_review'',''staff_pay'']');
    if position('''staff_pay''' in d) = 0 then raise exception 'bp_perms_normalize: the list was not found'; end if;
    execute d;
  end if;
end $$;

-- ============================================================================ sync: the three columns, sync_rules 41
do $$ declare d text; n int;
begin
  d := pg_get_functiondef('bp_sync_cols(text)'::regprocedure);
  if position('''staff_id''' in coalesce(substring(d from 'when ''expense_series''\\s+then array\\[[^\\]]*\\]'), '')) = 0 then
    d := regexp_replace(d, '(when ''expense_series''\\s+then array\\[[^\\]]*)\\]', '\\1,''staff_id'',''pay'']');
    d := regexp_replace(d, '(when ''expense_runs''\\s+then array\\[[^\\]]*)\\]', '\\1,''detail'']');
    if position('''staff_id''' in coalesce(substring(d from 'when ''expense_series''\\s+then array\\[[^\\]]*\\]'), '')) = 0
       or position('''detail''' in coalesce(substring(d from 'when ''expense_runs''\\s+then array\\[[^\\]]*\\]'), '')) = 0 then
      raise exception 'bp_sync_cols: the expense_series / expense_runs lists were not found';
    end if;
    execute d;
  end if;
  -- never lower the number another file of this release already raised
  d := pg_get_functiondef('bp_me(jsonb)'::regprocedure);
  select coalesce(max((m[1])::int), 0) into n from regexp_matches(d, '''sync_rules'', ([0-9]+)', 'g') m;
  if n < 41 then
    d := regexp_replace(d, '''sync_rules'', [0-9]+', '''sync_rules'', 41');
    execute d;
  end if;
end $$;

-- ============================================================================ grants
do $$ declare f text; begin
  foreach f in array array['bp_staffpay_list(jsonb)', 'bp_staffpay_get(jsonb)', 'bp_staffpay_facts(jsonb)', 'bp_staffpay_mine(jsonb)', 'bp_staffpay_save(jsonb)',
                           'bp_staffpay_remove(jsonb)', 'bp_staffpay_pay(jsonb)', 'bp_staffpay_needed(jsonb)', 'bp_recurring_raw(jsonb)', 'bp_recurring_save(jsonb)',
                           'bp_recurring_pay(jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['bp_staffpay_cfg()', 'bp_staffpay_may()', 'bp_staffpay_gate()', 'bp_staffpay_cat()', 'bp_staffpay_current(uuid)', 'bp_staffpay_json(text)',
                           'bp_recurring_series_for(uuid, boolean)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;
`;export{e as default};
