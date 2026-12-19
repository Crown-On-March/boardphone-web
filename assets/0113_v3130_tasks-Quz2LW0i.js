const e=`-- 0113 (3.13 staff tasks «المهام», approved staff-tasks previews 0-5, 2026-12-18): a task is a NOTE with an assignment.
-- Mirror of shared/tasks.mjs + electron/tasks.js (same arguments, results and error codes). Paste after 0112. Safe to run twice.
--   * notes.task: JSON text (null = a plain note): {to [{id,name}], pool none|shift|all, due 'YYYY-MM-DD HH:MM', prio n|h|u,
--     proof after|both|step, review, status new|doing|review|done|returned, by, started_at, sent_at, done_at,
--     proofs [{ref, k, step?, at (server time), shot, lat, lng, acc, dist, out, nogps, by, name}], rev, thanks, seen, log,
--     tpl {rep daily|workdays|weekly, days, at} (a template, never a task itself), from (its template)}.
--   * who sees a task: its author, whoever assigns or reviews tasks (limits task_assign / task_review), the people it is
--     assigned to, a pool task's candidates, and all staff when Settings › المهام › «الموظف يرى مهام زملائه» is on.
--   * the proof photos come from the phone camera only (bp_tasks_act 'proof'): the server stamps the time, works out the
--     distance from the shop (Settings › المهام › shop + radius) and refuses a photo without a location when no_gps = 'block'.
--     The watermark is drawn into the photo by the phone before it is uploaded to notes/<task id>/ in the attachments bucket.
--   * templates make today's task once a day after Settings auto_at, id = md5(template id || ':' || day)::uuid (the PC makes
--     the same id, so both sides never make it twice); tasks waiting for review longer than auto_ok hours are approved.
--   * permissions: task_assign, task_review (supervisor preset yes); also adds the missing staff_perf to bp_perms_normalize.
--   * phone push: bp_push_tasks (notify-push, kinds task_new / task_review).  * sync_rules 39 (the PC holds notes.task till then).

alter table notes add column if not exists task text;
create index if not exists notes_task on notes((task is not null)) where task is not null;

-- ============================================================================ helpers
create or replace function bp_iso_now() returns text language sql stable as $$
  select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;
-- Settings › الملاحظات › المهام (shared/tasks.mjs taskSettings)
create or replace function bp_task_cfg() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare sr jsonb; o jsonb; lat float8; lng float8;
  b_ boolean;
begin
  begin
    select case when value ~ '^\\s*\\{' then value::jsonb else '{}'::jsonb end into sr from settings where key = 'sales_rules';
  exception when others then sr := '{}';
  end;
  o := case when jsonb_typeof(coalesce(sr, '{}') #> '{notes,tasks}') = 'object' then sr #> '{notes,tasks}' else '{}' end;
  if jsonb_typeof(o #> '{shop,lat}') = 'number' and jsonb_typeof(o #> '{shop,lng}') = 'number' then
    lat := (o #>> '{shop,lat}')::float8; lng := (o #>> '{shop,lng}')::float8;
    if abs(lat) > 90 or abs(lng) > 180 then lat := null; lng := null; end if;
  end if;
  return jsonb_build_object(
    'on', coalesce(case when jsonb_typeof(o->'on') = 'boolean' then o->'on' end, 'true'),
    'proof', case when o->>'proof' in ('after', 'both', 'step') then o->'proof' else '"after"' end,
    'review', coalesce(case when jsonb_typeof(o->'review') = 'boolean' then o->'review' end, 'true'),
    'auto_ok', case when o->>'auto_ok' in ('0', '24', '48') then (o->>'auto_ok')::int else 0 end,
    'late_ok', coalesce(case when jsonb_typeof(o->'late_ok') = 'boolean' then o->'late_ok' end, 'true'),
    'prio', case when o->>'prio' in ('n', 'h', 'u') then o->'prio' else '"n"' end,
    'pool', case when o->>'pool' in ('first', 'each') then o->'pool' else '"first"' end,
    'auto_at', case when coalesce(o->>'auto_at', '') ~ '^([01]\\d|2[0-3]):[0-5]\\d$' then o->'auto_at' else '"06:00"' end,
    'see_others', coalesce(case when jsonb_typeof(o->'see_others') = 'boolean' then o->'see_others' end, 'false'),
    'section', case when bp_uuid_or_null(o->>'section') is not null then o->'section' else 'null'::jsonb end,
    'no_gps', case when o->>'no_gps' in ('block', 'warn') then o->'no_gps' else '"block"' end,
    'radius', case when o->>'radius' in ('50', '100', '200', '500') then (o->>'radius')::int else 100 end,
    'shop', case when lat is not null then jsonb_build_object('lat', lat, 'lng', lng) else 'null'::jsonb end);
end $$;
-- the stored text -> the task object, or null for a plain note
create or replace function bp_task_j(v text) returns jsonb language plpgsql immutable as $$
declare j jsonb;
begin
  if v is null or v = '' then return null; end if;
  begin j := v::jsonb; exception when others then return null; end;
  return case when jsonb_typeof(j) = 'object' then j end;
end $$;
create or replace function bp_task_is_tpl(t jsonb) returns boolean language sql immutable as $$
  select coalesce(jsonb_typeof(t->'tpl') = 'object', false)
$$;
create or replace function bp_task_can_assign() returns boolean language sql stable security definer set search_path = public as $$
  select bp_role() = 'owner' or bp_lim_bool('task_assign')
$$;
create or replace function bp_task_can_review() returns boolean language sql stable security definer set search_path = public as $$
  select bp_role() = 'owner' or bp_lim_bool('task_review')
$$;
-- on the shift today: a roster cell (planned / extra) or a clock-in today (electron/tasks.js onShift)
create or replace function bp_task_on_shift(uid text, day text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from roster where user_id::text = uid and work_date = day and deleted_at is null and coalesce(pub, status) in ('planned', 'extra'))
      or exists (select 1 from attendance where user_id::text = uid and work_date = day and kind = 'in' and deleted_at is null)
$$;
-- assigned to me (or I took it)
create or replace function bp_task_mine(t jsonb) returns boolean language sql stable as $$
  select t is not null and auth.uid() is not null and (
    exists (select 1 from jsonb_array_elements(case when jsonb_typeof(t->'to') = 'array' then t->'to' else '[]' end) p where p->>'id' = auth.uid()::text)
    or coalesce(t #>> '{by,id}' = auth.uid()::text, false))
$$;
-- a pool task nobody took yet, open to me
create or replace function bp_task_pool_open(t jsonb) returns boolean language sql stable security definer set search_path = public as $$
  select t is not null and not bp_task_is_tpl(t) and coalesce(t->>'pool', 'none') in ('shift', 'all')
    and jsonb_typeof(t->'by') is distinct from 'object' and coalesce(t->>'status', 'new') = 'new'
    and bp_role() in ('owner', 'staff') and auth.uid() is not null
    and (t->>'pool' = 'all' or bp_task_on_shift(auth.uid()::text, left(bp_now_local(), 10)))
$$;
create or replace function bp_task_visible(cb uuid, t jsonb) returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if cb = auth.uid() or bp_task_can_assign() then return true; end if;
  if bp_task_is_tpl(t) then return false; end if;
  if bp_task_can_review() or bp_task_mine(t) or bp_task_pool_open(t) then return true; end if;
  return bp_role() in ('owner', 'staff') and (bp_task_cfg()->>'see_others')::boolean;
end $$;
-- who sees a note (0097) — a task by its own rules
create or replace function bp_note_visible(n notes) returns boolean language sql stable as $$
  select case when bp_task_j(n.task) is null
    then n.visibility = 'all' or n.created_by = auth.uid() or (n.vis_ment = 1 and bp_note_mentions_me(n.mentions))
    else bp_task_visible(n.created_by, bp_task_j(n.task)) end
$$;
-- the checklist steps of a body (shared/tasks.mjs stepsOf / stepKey)
create or replace function bp_task_steps(b text) returns table(i int, txt text) language sql immutable as $$
  select (s.o - 1)::int, left(trim(regexp_replace(regexp_replace(s.l, '^(☐|☑|✅|\\[( |x|X)\\])\\s?', ''), '\\s+', ' ', 'g')), 200)
  from regexp_split_to_table(coalesce(b, ''), E'\\n') with ordinality s(l, o)
  where s.l ~ '^(☐|☑|✅|\\[( |x|X)\\])'
$$;
-- the proof photos still needed before «تمت» (shared/tasks.mjs proofsMissing)
create or replace function bp_task_missing(t jsonb, b text) returns jsonb language plpgsql immutable as $$
declare need jsonb := '[]'; pf jsonb; pk text; s record; ns int := 0;
begin
  if t is null then return '[]'; end if;
  pf := case when jsonb_typeof(t->'proofs') = 'array' then t->'proofs' else '[]' end;
  pk := case when t->>'proof' in ('after', 'both', 'step') then t->>'proof' else 'after' end;
  if pk = 'both' and not exists (select 1 from jsonb_array_elements(pf) p where p->>'k' = 'before') then need := need || '[{"k":"before"}]'; end if;
  if pk = 'step' then
    for s in select * from bp_task_steps(b) loop
      ns := ns + 1;
      if not exists (select 1 from jsonb_array_elements(pf) p where p->>'k' = 'step' and p->>'step' = s.txt) then
        need := need || jsonb_build_array(jsonb_build_object('k', 'step', 'step', s.txt));
      end if;
    end loop;
  end if;
  if (pk in ('after', 'both') or (pk = 'step' and ns = 0)) and not exists (select 1 from jsonb_array_elements(pf) p where p->>'k' = 'after') then
    need := need || '[{"k":"after"}]';
  end if;
  return need;
end $$;
create or replace function bp_task_late(t jsonb, nowl text) returns boolean language sql immutable as $$
  select t is not null and not bp_task_is_tpl(t) and t->>'due' is not null
    and coalesce(t->>'status', 'new') in ('new', 'doing', 'returned') and t->>'due' < left(nowl, 16)
$$;
-- a history line (max 40 kept)
create or replace function bp_task_logged(t jsonb, act text, note text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare l jsonb := case when jsonb_typeof(t->'log') = 'array' then t->'log' else '[]' end;
  line jsonb := jsonb_build_object('a', act, 'by', auth.uid()::text, 'name', coalesce((select display_name from profiles where user_id = auth.uid()), 'المالك'), 'at', bp_iso_now());
begin
  if nullif(trim(coalesce(note, '')), '') is not null then line := line || jsonb_build_object('note', left(trim(note), 300)); end if;
  l := l || jsonb_build_array(line);
  if jsonb_array_length(l) > 40 then
    l := (select jsonb_agg(e order by o) from (select e, o from jsonb_array_elements(l) with ordinality x(e, o) order by o desc limit 40) y);
  end if;
  return t || jsonb_build_object('log', l);
end $$;
-- the editor's «التكليف» (shared/tasks.mjs assignTask): a = {to, pool, due, prio, proof, review, tpl}; old = the stored task
create or replace function bp_task_assign(a jsonb, old jsonb, cfg jsonb) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare t jsonb; tos jsonb := '[]'; e jsonb; id_ text; nm text; pool text; due text; tpl jsonb := null; days jsonb; added text[];
begin
  for e in select x from jsonb_array_elements(case when jsonb_typeof(a->'to') = 'array' then a->'to' else '[]' end) x loop
    exit when jsonb_array_length(tos) >= 10;
    continue when jsonb_typeof(e) <> 'object' or coalesce(e->>'id', '') = '';
    id_ := e->>'id';
    continue when exists (select 1 from jsonb_array_elements(tos) y where y->>'id' = id_);
    if not exists (select 1 from staff_access where id::text = id_ and deleted_at is null and active <> 0) then perform bp_raise('INVALID_INPUT'); end if;
    nm := left(trim(regexp_replace(regexp_replace(coalesce(e->>'name', ''), '[\\n\\r@]', ' ', 'g'), '\\s+', ' ', 'g')), 60);
    tos := tos || jsonb_build_array(jsonb_build_object('id', id_, 'name', nm));
  end loop;
  pool := case when a->>'pool' in ('none', 'shift', 'all') then a->>'pool' else 'none' end;
  due := nullif(trim(coalesce(a->>'due', '')), '');
  if due is not null then
    if due !~ '^\\d{4}-\\d{2}-\\d{2}( ([01]\\d|2[0-3]):[0-5]\\d)?$' then perform bp_raise('INVALID_DATE'); end if;
    if length(due) = 10 then due := due || ' 23:59'; end if;
  end if;
  if jsonb_typeof(a->'tpl') = 'object' and a#>>'{tpl,rep}' in ('daily', 'workdays', 'weekly') then
    days := coalesce((select jsonb_agg(distinct (d #>> '{}')::int order by (d #>> '{}')::int) from jsonb_array_elements(case when jsonb_typeof(a#>'{tpl,days}') = 'array' then a#>'{tpl,days}' else '[]' end) d
                      where jsonb_typeof(d) = 'number' and (d #>> '{}') ~ '^[0-6]$'), '[]');
    tpl := jsonb_build_object('rep', a#>>'{tpl,rep}',
      'days', case when a#>>'{tpl,rep}' <> 'weekly' then '[]'::jsonb when jsonb_array_length(days) > 0 then days else '[0]'::jsonb end,
      'at', case when coalesce(a#>>'{tpl,at}', '') ~ '^([01]\\d|2[0-3]):[0-5]\\d$' then a#>>'{tpl,at}' else '09:00' end);
  end if;
  if tpl is null and jsonb_array_length(tos) = 0 and pool = 'none' then perform bp_raise('TASK_NO_ONE'); end if;
  t := coalesce(old, '{"status":"new","proofs":[],"log":[],"seen":[]}'::jsonb) || jsonb_build_object(
    'to', tos, 'pool', pool, 'due', due, 'tpl', tpl,
    'prio', case when coalesce(a->>'prio', cfg->>'prio') in ('n', 'h', 'u') then coalesce(a->>'prio', cfg->>'prio') else 'n' end,
    'proof', case when coalesce(a->>'proof', cfg->>'proof') in ('after', 'both', 'step') then coalesce(a->>'proof', cfg->>'proof') else 'after' end,
    'review', case when jsonb_typeof(a->'review') = 'boolean' then a->'review' else coalesce(cfg->'review', 'true') end);
  -- the people newly added have not seen it yet
  select array_agg(y->>'id') into added from jsonb_array_elements(tos) y
  where old is null or not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(old->'to') = 'array' then old->'to' else '[]' end) z where z->>'id' = y->>'id');
  t := t || jsonb_build_object('seen', coalesce((select jsonb_agg(s) from jsonb_array_elements(case when jsonb_typeof(t->'seen') = 'array' then t->'seen' else '[]' end) s
                                                where not ((s #>> '{}') = any(coalesce(added, '{}')))), '[]'));
  return t;
end $$;

-- ============================================================================ notes:list (0097 + the tasks)
-- a: {filter all|open|done|reminders|due|mine|checklists|archive|calendar|tasks|tpl, section, contact, q, from, to}
create or replace function bp_notes_list(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r text := bp_need('notes', 'view'); flt text := coalesce(a->>'filter', 'all'); me uuid := auth.uid(); cfg jsonb := bp_notes_cfg();
  cut timestamptz := case when (cfg->>'auto_archive')::int > 0 then now() - make_interval(days => (cfg->>'auto_archive')::int) end;
  sec text := nullif(a->>'section', ''); q text := lower(nullif(trim(coalesce(a->>'q', '')), '')); ct text := lower(nullif(a->>'contact', ''));
  f text := case when coalesce(a->>'from', '') ~ '^\\d{4}-\\d{2}-\\d{2}$' then a->>'from' end;
  t text := case when coalesce(a->>'to', '') ~ '^\\d{4}-\\d{2}-\\d{2}$' then a->>'to' end;
  nowl text := bp_now_local(); can_ed boolean := bp_can('notes', 'edit'); hide_done boolean := (cfg->>'cal_hide_done')::boolean;
  ca boolean := bp_task_can_assign(); cr boolean := bp_task_can_review();
begin
  if flt = 'archive' and not bp_note_can_archive() then perform bp_raise('FORBIDDEN'); end if;
  return coalesce((select jsonb_agg(x.j || jsonb_build_object('mentions', x.ments, 'mine', x.mine,
            'due', x.remind_at is not null and x.done = 0 and x.remind_at <= nowl, 'mentioned', x.me_m is not null,
            'unseen', x.me_m is not null and not coalesce((x.me_m->>'seen')::boolean, false), 'can_edit', x.mine or can_ed,
            'archived', x.arch, 'progress', x.prog, 'my_items', case when x.me_m is null then '{"open":0,"total":0}'::jsonb else bp_note_items(x.body, x.me_m->>'name') end,
            'sale_label', (select s.device_code || '-' || s.invoice_no from sales s where s.id = x.sale_id))
          || case when x.tk is null then '{"task":null}'::jsonb else jsonb_build_object('task', x.tk,
            'late', bp_task_late(x.tk, nowl), 'my_task', x.tmine, 'pool_open', not x.tmine and bp_task_pool_open(x.tk),
            'can_assign', ca or x.mine, 'can_review', cr or x.mine, 'missing', bp_task_missing(x.tk, x.body),
            'unseen_task', x.tmine and coalesce(x.tk->>'status', 'new') <> 'done'
              and not coalesce(x.tk->'seen' @> to_jsonb(me::text), false)) end
          order by x.done, x.pinned desc, x.updated_at desc)
    from (select to_jsonb(n) - 'sync_xid' j, n.done, n.pinned, n.updated_at, n.remind_at, n.sale_id, n.section_id, n.title, n.body, n.cal_repeat,
            m.ments, n.created_by = me mine, bp_note_prog(n.body) prog, tj.tk, bp_task_mine(tj.tk) tmine,
            (select e from jsonb_array_elements(m.ments) e where e->>'t' = 's' and e->>'id' = me::text limit 1) me_m,
            (n.archived_at is not null or (cut is not null and n.done = 1 and n.archive_auto <> -1 and n.updated_at < cut)) arch,
            left(coalesce(n.cal_at, n.remind_at), 10) d
          from notes n cross join lateral (select bp_note_ments(n.mentions) ments) m cross join lateral (select bp_task_j(n.task) tk) tj
          where n.deleted_at is null and bp_note_visible(n)) x
    where (flt = 'archive') = x.arch
      and (flt = 'tpl') = bp_task_is_tpl(x.tk)
      and (sec is null or (sec = 'general' and x.section_id is null) or x.section_id::text = sec)
      and (ct is null or exists (select 1 from jsonb_array_elements(x.ments) e where e->>'t' = 'c' and e->>'id' = ct))
      and (q is null or position(q in lower(coalesce(x.title, '') || E'\\n' || coalesce(x.body, ''))) > 0)
      and (flt in ('all', 'archive', 'tpl') or (flt = 'open' and x.done = 0) or (flt = 'done' and x.done = 1)
           or (flt = 'tasks' and x.tk is not null)
           or (flt = 'reminders' and x.remind_at is not null and x.done = 0)
           or (flt = 'due' and x.remind_at is not null and x.done = 0 and x.remind_at <= nowl)
           or (flt = 'mine' and x.me_m is not null)
           or (flt = 'checklists' and (x.prog->>'total')::int > 0)
           or (flt = 'calendar' and x.d is not null and not (hide_done and x.done = 1)
               and (case when coalesce(x.cal_repeat, 'none') <> 'none' then t is null or x.d <= t
                         else (f is null or x.d >= f) and (t is null or x.d <= t) end)))), '[]');
end $$;

-- ============================================================================ notes:save (0108 + «التكليف» a.task)
-- a.task: left out = keep; null = a plain note again; {to, pool, due, prio, proof, review, tpl} = the assignment
-- (whoever has «تكليف المهام», or the task's author). A task is always private to its own rules, and done = its status.
create or replace function bp_notes_save(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := bp_require(array['owner','staff']); nid uuid := nullif(a->>'id','')::uuid; n notes; o notes; cfg jsonb := bp_notes_cfg();
  col text := case when a->>'color' in ('yellow','blue','green','purple','red','gray') then a->>'color' else 'yellow' end;
  vis text := case when a->>'visibility' in ('private', 'mentioned') then 'private' else 'all' end;
  vm int := case when a->>'visibility' = 'mentioned' then 1 else 0 end;
  rem text := nullif(trim(coalesce(a->>'remind_at','')),'');
  ti text := nullif(trim(a->>'title'),''); bo text := nullif(trim(bp_note_norm(a->>'body')),'');
  dn int := case when (a->>'done')::boolean then 1 else 0 end; pr jsonb; mine boolean;
  rep text := case when a->>'cal_repeat' in ('none','weekly','monthly','yearly') then a->>'cal_repeat' else 'none' end;
  tcfg jsonb := bp_task_cfg(); tk jsonb; tko jsonb; tcal text;
begin
  if ti is null and bo is null then perform bp_raise('NOTE_EMPTY'); end if;
  if rem is not null then
    if rem !~ '^\\d{4}-\\d{2}-\\d{2}( \\d{2}:\\d{2}(:\\d{2})?)?$' then perform bp_raise('INVALID_DATE'); end if;
    rem := rpad(case when length(rem) = 10 then rem || ' 09:00' else rem end, 19, ':00');
  end if;
  pr := bp_note_prog(bo);
  if (cfg->>'auto_done')::boolean and (pr->>'total')::int > 0 and pr->>'done' = pr->>'total' then dn := 1; end if;
  if nid is not null then
    select * into o from notes where id = nid and deleted_at is null;
    if o.id is null then perform bp_raise('NOT_FOUND'); end if;
    if not bp_note_visible(o) then perform bp_raise('FORBIDDEN'); end if;
    mine := o.created_by = auth.uid();
    if not mine then perform bp_need('notes', 'edit'); end if;
    tko := bp_task_j(o.task);
    if a ? 'task' then
      if not (bp_task_can_assign() or (tko is not null and mine)) then perform bp_raise('FORBIDDEN'); end if;
      if jsonb_typeof(a->'task') = 'object' then
        tk := bp_task_logged(bp_task_assign(a->'task', tko, tcfg), case when tko is null then case when bp_task_is_tpl(bp_task_assign(a->'task', tko, tcfg)) then 'tpl' else 'assign' end
                                                                       when bp_task_is_tpl(tko) then 'tpl' else 'edit' end, null);
      end if;
    else
      tk := tko;
    end if;
    if tk is not null then
      dn := case when tk->>'status' = 'done' then 1 else 0 end; vis := 'private'; vm := 0;
      tcal := case when a ? 'task' and tk->>'due' is not null then tk->>'due' end;
    end if;
    update notes set title = ti, body = bo, color = col,
      pinned = case when (a->>'pinned')::boolean then 1 else 0 end, done = dn,
      remind_at = case when a ? 'remind_at' then rem else o.remind_at end, sale_id = nullif(a->>'sale_id','')::uuid,
      visibility = case when tk is not null then 'private' when mine then vis else o.visibility end,
      vis_ment = case when tk is not null then 0 when mine and a ? 'visibility' then vm else o.vis_ment end,
      section_id = case when a ? 'section_id' then bp_note_section_ok(a->>'section_id') else o.section_id end,
      mentions = bp_note_keep_ments(case when a ? 'mentions' then a->'mentions' else bp_note_ments(o.mentions) end,
                                    coalesce(ti, '') || E'\\n' || coalesce(bo, ''), bp_note_ments(o.mentions))::text,
      cal_at = case when a ? 'cal_at' then bp_note_cal_ok(a->>'cal_at') when tcal is not null then tcal else o.cal_at end,
      cal_repeat = case when a ? 'cal_repeat' then rep else o.cal_repeat end,
      attachments = case when a ? 'attachments' then bp_note_atts(a->'attachments', nid, o.attachments)::text else o.attachments end,
      task = tk::text,
      archive_auto = case when dn = 0 then 0 else o.archive_auto end, updated_at = now()
    where id = nid
    returning * into n;
  else
    perform bp_need('notes', 'add');
    nid := coalesce(nullif(a->>'new_id','')::uuid, gen_random_uuid());
    if jsonb_typeof(a->'task') = 'object' then
      if not bp_task_can_assign() then perform bp_raise('FORBIDDEN'); end if;
      tk := bp_task_assign(a->'task', null, tcfg);
      tk := bp_task_logged(tk, case when bp_task_is_tpl(tk) then 'tpl' else 'assign' end, null);
      dn := 0; vis := 'private'; vm := 0;
    end if;
    insert into notes(id, title, body, color, pinned, done, remind_at, sale_id, visibility, vis_ment, section_id, mentions, cal_at, cal_repeat,
                      attachments, task, created_by, created_by_name)
    values (nid, ti, bo, col, case when (a->>'pinned')::boolean then 1 else 0 end, dn, rem, nullif(a->>'sale_id','')::uuid, vis, vm,
      case when a ? 'section_id' then bp_note_section_ok(a->>'section_id')
           else coalesce(case when tk is not null then bp_note_section_ok(tcfg->>'section') end, bp_note_section_ok(cfg->>'section')) end,
      bp_note_keep_ments(a->'mentions', coalesce(ti, '') || E'\\n' || coalesce(bo, ''), '[]')::text,
      coalesce(bp_note_cal_ok(a->>'cal_at'), tk->>'due'), rep, bp_note_atts(a->'attachments', nid, '[]')::text, tk::text,
      auth.uid(), (select display_name from profiles where user_id = auth.uid()))
    on conflict (id) do nothing
    returning * into n;
    if n.id is null then
      select * into n from notes where id = nid and created_by = auth.uid() and deleted_at is null;
      if n.id is null then perform bp_raise('FORBIDDEN'); end if;
    end if;
  end if;
  return to_jsonb(n) - 'sync_xid';
end $$;

-- ============================================================================ notes:tick (0097 + the people a task is assigned to)
create or replace function bp_notes_tick(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := bp_need('notes', 'view'); n notes := bp_note_get(bp_uuid_or_null(a->>'id')); cfg jsonb := bp_notes_cfg(); b text; pr jsonb;
  tk jsonb := bp_task_j(n.task);
begin
  if not (n.created_by = auth.uid() or bp_can('notes', 'edit') or bp_note_mentions_me(n.mentions) or bp_task_mine(tk)) then perform bp_raise('FORBIDDEN'); end if;
  b := bp_note_tick_body(n.body, (a->>'line')::int, coalesce((a->>'on')::boolean, false), (cfg->>'ticked_bottom')::boolean);
  pr := bp_note_prog(b);
  update notes set body = b, updated_at = now(),
    done = case when tk is null and (cfg->>'auto_done')::boolean and (pr->>'total')::int > 0 and pr->>'done' = pr->>'total' then 1 else done end
  where id = n.id returning * into n;
  return to_jsonb(n) - 'sync_xid';
end $$;

-- ============================================================================ templates + auto approve (run by tasks:list)
create or replace function bp_tasks_run(cfg jsonb) returns int language plpgsql security definer set search_path = public as $$
declare nowl text := bp_now_local(); day text := left(bp_now_local(), 10); dw int := extract(dow from left(bp_now_local(), 10)::date)::int;
  n notes; t jsonb; tk jsonb; nid uuid; made int := 0; cutoff text;
begin
  if substr(nowl, 12, 5) >= cfg->>'auto_at' then
    for n in select * from notes where task is not null and deleted_at is null and archived_at is null loop
      t := bp_task_j(n.task);
      continue when t is null or not bp_task_is_tpl(t);
      continue when not (t#>>'{tpl,rep}' = 'daily' or (t#>>'{tpl,rep}' = 'workdays' and dw in (0, 1, 2, 3, 4, 6))
                         or (t#>>'{tpl,rep}' = 'weekly' and coalesce(t#>'{tpl,days}' @> to_jsonb(dw), false)));
      nid := md5(n.id::text || ':' || day)::uuid;
      continue when exists (select 1 from notes where id = nid);
      tk := t || jsonb_build_object('tpl', null, 'from', n.id::text, 'status', 'new', 'due', day || ' ' || coalesce(t#>>'{tpl,at}', '09:00'),
        'by', null, 'proofs', '[]'::jsonb, 'rev', null, 'thanks', false, 'seen', '[]'::jsonb, 'started_at', null, 'sent_at', null, 'done_at', null,
        'log', jsonb_build_array(jsonb_build_object('a', 'auto', 'by', null, 'name', '', 'at', bp_iso_now())));
      insert into notes(id, title, body, color, pinned, done, visibility, vis_ment, section_id, mentions, cal_at, cal_repeat, attachments, task,
                        created_by, created_by_name)
      values (nid, n.title, regexp_replace(coalesce(n.body, ''), '^(☑|✅) ?', '☐ ', 'gn'), coalesce(n.color, 'yellow'), 0, 0, 'private', 0, n.section_id, '[]',
              tk->>'due', 'none', '[]', tk::text, n.created_by, n.created_by_name)
      on conflict (id) do nothing;
      made := made + 1;
    end loop;
  end if;
  if (cfg->>'auto_ok')::int > 0 then
    cutoff := to_char((now() - make_interval(hours => (cfg->>'auto_ok')::int)) at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    update notes set done = 1, updated_at = now(), task = (
        bp_task_j(task) || jsonb_build_object('status', 'done', 'done_at', bp_iso_now(),
          'rev', jsonb_build_object('id', 'auto', 'name', '', 'at', bp_iso_now(), 'ok', true),
          'log', (case when jsonb_typeof(bp_task_j(task)->'log') = 'array' then bp_task_j(task)->'log' else '[]' end)
                 || jsonb_build_array(jsonb_build_object('a', 'auto_ok', 'by', null, 'name', '', 'at', bp_iso_now()))))::text
    where task is not null and deleted_at is null and done = 0 and bp_task_j(task)->>'status' = 'review'
      and bp_task_j(task)->>'sent_at' is not null and bp_task_j(task)->>'sent_at' <= cutoff;
  end if;
  return made;
end $$;

-- ============================================================================ tasks:list
-- a: {view board|mine|review|tpl, staff, q, archive}: rows in notes:list's shape, each with .task
create or replace function bp_tasks_list(a jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := bp_need('notes', 'view'); cfg jsonb := bp_task_cfg();
  v text := case when a->>'view' in ('board', 'mine', 'review', 'tpl') then a->>'view' else 'mine' end; st text := nullif(a->>'staff', '');
begin
  if not (cfg->>'on')::boolean then return '[]'; end if;
  if v in ('board', 'review') and not (bp_task_can_assign() or bp_task_can_review()) and not (cfg->>'see_others')::boolean then perform bp_raise('FORBIDDEN'); end if;
  if v = 'tpl' and not bp_task_can_assign() then perform bp_raise('FORBIDDEN'); end if;
  perform bp_tasks_run(cfg);
  return coalesce((select jsonb_agg(e order by o)
    from jsonb_array_elements(bp_notes_list(jsonb_build_object('q', a->'q', 'filter',
           case when v = 'tpl' then 'tpl' when coalesce((a->>'archive')::boolean, false) then 'archive' else 'tasks' end))) with ordinality x(e, o)
    where jsonb_typeof(e->'task') = 'object'
      and (st is null or exists (select 1 from jsonb_array_elements(e#>'{task,to}') p where p->>'id' = st) or e#>>'{task,by,id}' = st)
      and (v <> 'mine' or (e->>'my_task')::boolean or (e->>'pool_open')::boolean)
      and (v <> 'review' or (e#>>'{task,status}' = 'review' and (e->>'can_review')::boolean))), '[]');
end $$;

-- ============================================================================ tasks:act
-- a: {id, a start|send|approve|return|thanks|seen|set|proof, note?, status?}; proof: {ref, k before|after|step, step?, lat, lng, acc, shot}
create or replace function bp_tasks_act(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := bp_need('notes', 'view'); cfg jsonb := bp_task_cfg(); act text := coalesce(a->>'a', ''); n notes; t jsonb; cp jsonb;
  au boolean; rv boolean; mine boolean; dn int; me jsonb; nm text; nowl text := bp_now_local(); nid uuid; st text;
  nt text := nullif(left(trim(coalesce(a->>'note', '')), 300), ''); pf jsonb; p jsonb; lat float8; lng float8; dist int; k text; stp text;
begin
  select * into n from notes where id = bp_uuid_or_null(a->>'id') and deleted_at is null for update;
  if n.id is null or n.task is null or not bp_note_visible(n) then perform bp_raise('NOT_FOUND'); end if;
  t := bp_task_j(n.task);
  if t is null or bp_task_is_tpl(t) then perform bp_raise('NOT_FOUND'); end if;
  st := coalesce(t->>'status', 'new');
  au := n.created_by = auth.uid(); rv := bp_task_can_review() or au; mine := bp_task_mine(t);
  nm := coalesce((select display_name from profiles where user_id = auth.uid()), 'المالك');
  me := jsonb_build_object('id', auth.uid()::text, 'name', nm);
  dn := n.done;
  if act = 'start' then
    if not (mine or bp_task_pool_open(t)) then perform bp_raise('FORBIDDEN'); end if;
    if st not in ('new', 'returned') then perform bp_raise('TASK_STATE'); end if;
    if not mine and cfg->>'pool' = 'each' then
      -- each person who starts a pool task gets their own copy; the pool task stays open for the others
      nid := gen_random_uuid();
      cp := bp_task_logged(t || jsonb_build_object('to', jsonb_build_array(me), 'pool', 'none', 'by', me, 'status', 'doing', 'started_at', bp_iso_now(),
                                                   'seen', jsonb_build_array(auth.uid()::text), 'log', '[]'::jsonb), 'start', null);
      insert into notes(id, title, body, color, pinned, done, visibility, vis_ment, section_id, mentions, cal_at, cal_repeat, attachments, task, created_by, created_by_name)
      values (nid, n.title, n.body, n.color, 0, 0, 'private', 0, n.section_id, '[]', n.cal_at, 'none', '[]', cp::text, n.created_by, n.created_by_name);
      perform bp_log('task.start', 'note', 'note', nid::text, coalesce(n.title, left(n.body, 40)));
      return coalesce((select e from jsonb_array_elements(bp_notes_list('{"filter":"tasks"}')) e where e->>'id' = nid::text), '{}');
    end if;
    t := t || jsonb_build_object('status', 'doing', 'started_at', coalesce(t->'started_at', to_jsonb(bp_iso_now())),
      'by', case when jsonb_typeof(t->'by') = 'object' then t->'by' else me end,
      'seen', coalesce(t->'seen', '[]') || case when coalesce(t->'seen' @> to_jsonb(auth.uid()::text), false) then '[]'::jsonb else jsonb_build_array(auth.uid()::text) end);
    if coalesce(t->>'pool', 'none') <> 'none' and jsonb_array_length(coalesce(t->'to', '[]')) = 0 then t := t || jsonb_build_object('to', jsonb_build_array(me)); end if;
    t := bp_task_logged(t, 'start', null);
  elsif act = 'send' then
    if not mine then perform bp_raise('FORBIDDEN'); end if;
    if st not in ('new', 'doing', 'returned') then perform bp_raise('TASK_STATE'); end if;
    if not (cfg->>'late_ok')::boolean and bp_task_late(t, nowl) then perform bp_raise('TASK_LATE'); end if;
    if jsonb_array_length(bp_task_missing(t, n.body)) > 0 then perform bp_raise('PROOF_MISSING'); end if;
    t := t || jsonb_build_object('status', case when (t->>'review') = 'false' then 'done' else 'review' end,
      'by', case when jsonb_typeof(t->'by') = 'object' then t->'by' else me end,
      'started_at', coalesce(t->'started_at', to_jsonb(bp_iso_now())), 'sent_at', bp_iso_now())
      || case when (t->>'review') = 'false' then jsonb_build_object('done_at', bp_iso_now()) else '{}'::jsonb end;
    t := bp_task_logged(t, 'send', nt);
    dn := case when t->>'status' = 'done' then 1 else 0 end;
  elsif act = 'approve' then
    if not rv then perform bp_raise('FORBIDDEN'); end if;
    if st <> 'review' then perform bp_raise('TASK_STATE'); end if;
    t := bp_task_logged(t || jsonb_build_object('status', 'done', 'done_at', bp_iso_now(),
      'rev', me || jsonb_build_object('at', bp_iso_now(), 'ok', true) || case when nt is not null then jsonb_build_object('note', nt) else '{}'::jsonb end), 'approve', nt);
    dn := 1;
  elsif act = 'return' then
    if not rv then perform bp_raise('FORBIDDEN'); end if;
    if st not in ('review', 'done') then perform bp_raise('TASK_STATE'); end if;
    if nt is null then perform bp_raise('NOTE_NEEDED'); end if;
    t := bp_task_logged(t || jsonb_build_object('status', 'returned', 'done_at', null, 'seen', '[]'::jsonb,
      'rev', me || jsonb_build_object('at', bp_iso_now(), 'ok', false, 'note', nt)), 'return', nt);
    dn := 0;
  elsif act = 'thanks' then
    if not rv then perform bp_raise('FORBIDDEN'); end if;
    t := bp_task_logged(t || '{"thanks":true}', 'thanks', null);
  elsif act = 'seen' then
    if not mine or coalesce(t->'seen' @> to_jsonb(auth.uid()::text), false) then return 'true'; end if;
    t := t || jsonb_build_object('seen', coalesce(t->'seen', '[]') || jsonb_build_array(auth.uid()::text));
  elsif act = 'set' then
    if not (bp_task_can_assign() or au) then perform bp_raise('FORBIDDEN'); end if;
    if coalesce(a->>'status', '') not in ('new', 'doing', 'review', 'done', 'returned') then perform bp_raise('INVALID_INPUT'); end if;
    t := t || jsonb_build_object('status', a->>'status', 'done_at', case when a->>'status' = 'done' then bp_iso_now() end)
           || case when a->>'status' = 'new' and coalesce(t->>'pool', 'none') <> 'none' then '{"by":null}'::jsonb else '{}'::jsonb end;
    t := bp_task_logged(t, 'set_' || (a->>'status'), null);
    dn := case when a->>'status' = 'done' then 1 else 0 end;
  elsif act = 'proof' then
    -- a proof photo from the phone camera (already uploaded with its watermark to notes/<id>/)
    if not mine then perform bp_raise('FORBIDDEN'); end if;
    if st not in ('new', 'doing', 'returned') then perform bp_raise('TASK_STATE'); end if;
    if coalesce(a->>'ref', '') !~* ('^sb:notes/' || n.id::text || '/[A-Za-z0-9._-]{1,120}$') then perform bp_raise('INVALID_INPUT'); end if;
    pf := case when jsonb_typeof(t->'proofs') = 'array' then t->'proofs' else '[]' end;
    if jsonb_array_length(pf) >= 30 then perform bp_raise('PROOF_FULL'); end if;
    if exists (select 1 from jsonb_array_elements(pf) x where x->>'ref' = a->>'ref') then perform bp_raise('INVALID_INPUT'); end if;
    k := case when a->>'k' in ('before', 'after', 'step') then a->>'k' else 'after' end;
    if k = 'step' then
      stp := left(coalesce(a->>'step', ''), 200);
      if not exists (select 1 from bp_task_steps(n.body) s where s.txt = stp) then perform bp_raise('INVALID_INPUT'); end if;
    end if;
    if jsonb_typeof(a->'lat') = 'number' and jsonb_typeof(a->'lng') = 'number' and abs((a->>'lat')::float8) <= 90 and abs((a->>'lng')::float8) <= 180 then
      lat := (a->>'lat')::float8; lng := (a->>'lng')::float8;
    end if;
    if lat is null and cfg->>'no_gps' = 'block' then perform bp_raise('NO_GPS'); end if;
    if lat is not null and jsonb_typeof(cfg->'shop') = 'object' then
      dist := round(2 * 6371000 * asin(sqrt(power(sin(radians(lat - (cfg#>>'{shop,lat}')::float8) / 2), 2)
              + cos(radians((cfg#>>'{shop,lat}')::float8)) * cos(radians(lat)) * power(sin(radians(lng - (cfg#>>'{shop,lng}')::float8) / 2), 2))));
    end if;
    p := jsonb_build_object('ref', a->>'ref', 'k', k, 'at', bp_iso_now(),
           'shot', case when coalesce(a->>'shot', '') ~ '^\\d{4}-\\d{2}-\\d{2}T[0-9:.]+Z?$' then a->>'shot' end, 'by', auth.uid()::text, 'name', nm);
    if k = 'step' then p := p || jsonb_build_object('step', stp); end if;
    if lat is not null then
      p := p || jsonb_build_object('lat', round(lat::numeric, 6), 'lng', round(lng::numeric, 6));
      if jsonb_typeof(a->'acc') = 'number' then p := p || jsonb_build_object('acc', round((a->>'acc')::numeric, 1)); end if;
      if dist is not null then p := p || jsonb_build_object('dist', dist) || case when dist > (cfg->>'radius')::int then '{"out":true}'::jsonb else '{}'::jsonb end; end if;
    else
      p := p || '{"nogps":true}';
    end if;
    t := t || jsonb_build_object('proofs', pf || jsonb_build_array(p));
    if st = 'new' then
      t := t || jsonb_build_object('status', 'doing', 'started_at', coalesce(t->'started_at', to_jsonb(bp_iso_now())),
                                   'by', case when jsonb_typeof(t->'by') = 'object' then t->'by' else me end);
    end if;
  else
    perform bp_raise('INVALID_INPUT');
  end if;
  update notes set task = t::text, done = dn, archive_auto = case when dn = 0 then 0 else archive_auto end, updated_at = now() where id = n.id;
  if act <> 'seen' then
    perform bp_log('task.' || act, 'note', 'note', n.id::text, coalesce(n.title, left(n.body, 40)),
                   case when nt is not null then jsonb_build_object('note', nt) else '{}'::jsonb end);
  end if;
  return coalesce((select e from jsonb_array_elements(bp_notes_list(jsonb_build_object('filter', case when dn = 1 then 'all' else 'tasks' end))) e
                   where e->>'id' = n.id::text), (select to_jsonb(x) - 'sync_xid' from notes x where x.id = n.id));
end $$;

-- the staff a task may be assigned to, with who is on the shift today
create or replace function bp_tasks_people(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r text := bp_need('notes', 'view'); day text := left(bp_now_local(), 10);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', display_name, 'role', role, 'on_shift', bp_task_on_shift(id::text, day))
                                    order by case role when 'owner' then 0 else 1 end, display_name)
    from staff_access where deleted_at is null and active <> 0 and role in ('owner', 'staff')), '[]');
end $$;
-- the server's clock: the time written on a proof photo never comes from the phone
create or replace function bp_tasks_now(a jsonb default '{}') returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('now', bp_iso_now(), 'local', left(bp_now_local(), 16))
$$;

-- ============================================================================ phone push (service role only): shared/push-plan.mjs
-- tasks_new: a new / sent back task for each person it is assigned to who has not opened it (v = its history length);
-- tasks_review: handed in and waiting; tasks_late: became late in the last 30 minutes
create or replace function bp_push_tasks() returns jsonb language sql stable security definer set search_path = public as $$
  with t as (select n.id, coalesce(n.title, left(n.body, 60)) title, n.created_by, n.created_by_name, bp_task_j(n.task) tk
             from notes n where n.task is not null and n.deleted_at is null and n.archived_at is null and n.updated_at > now() - interval '3 hours')
  select jsonb_build_object(
    'tasks_new', coalesce((select jsonb_agg(jsonb_build_object('note_id', t.id, 'user_id', p->>'id', 'title', t.title, 'by', t.created_by_name,
                   'st', t.tk->>'status', 'v', jsonb_array_length(coalesce(t.tk->'log', '[]'))))
       from t cross join lateral jsonb_array_elements(case when jsonb_typeof(t.tk->'to') = 'array' then t.tk->'to' else '[]' end) p
       where not bp_task_is_tpl(t.tk) and t.tk->>'status' in ('new', 'returned') and p->>'id' is distinct from t.created_by::text
         and not coalesce(t.tk->'seen' @> to_jsonb(p->>'id'), false)), '[]'),
    'tasks_review', coalesce((select jsonb_agg(jsonb_build_object('note_id', t.id, 'title', t.title, 'name', coalesce(t.tk#>>'{by,name}', ''),
                   'v', jsonb_array_length(coalesce(t.tk->'log', '[]'))))
       from t where t.tk->>'status' = 'review' and t.tk->>'sent_at' > to_char((now() - interval '30 minutes') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS')), '[]'),
    'tasks_late', coalesce((select jsonb_agg(jsonb_build_object('note_id', t.id, 'title', t.title, 'due', t.tk->>'due',
                   'names', (select string_agg(p->>'name', '، ') from jsonb_array_elements(coalesce(t.tk->'to', '[]')) p)))
       from t where bp_task_late(t.tk, bp_now_local())
         and t.tk->>'due' > to_char(bp_now_local()::timestamp - interval '30 minutes', 'YYYY-MM-DD HH24:MI')), '[]'))
$$;

-- ============================================================================ the bucket: the people a task is assigned to add its photos
create or replace function bp_private.attachment_ok(obj text, for_write boolean, obj_owner text default null) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare r text := bp_role(); me profiles; top text; oid_txt text; v_id uuid; n int; mine boolean;
begin
  if r in ('owner', 'device') then return true; end if;
  if r is distinct from 'staff' then return false; end if;
  -- 2.9: the shop's sale print files, read only
  if obj ~* '^saleprints/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9._-]{1,90}\\.pdf$' then
    return not for_write;
  end if;
  -- staff: exactly <folder>/<uuid>/<file>
  top := split_part(obj, '/', 1); oid_txt := split_part(obj, '/', 2);
  if oid_txt !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or split_part(obj, '/', 3) = '' or split_part(obj, '/', 4) <> '' then return false; end if;
  v_id := oid_txt::uuid;
  select * into me from profiles where user_id = auth.uid();
  if top = 'expenses' then
    if for_write and not coalesce(me.can_expenses, false) then return false; end if;
    select count(*), bool_or(created_by = auth.uid() and deleted_at is null) into n, mine from expenses where id = v_id;
  elsif top = 'purchases' and to_regclass('public.purchases') is not null then
    if not coalesce((to_jsonb(me) ->> 'can_purchase')::boolean, false) then return false; end if;
    execute 'select count(*), bool_or(created_by = $2 and deleted_at is null) from public.purchases where id = $1'
      into n, mine using v_id, auth.uid();
  elsif top = 'notes' then
    -- 3.10: a note's files: whoever sees the note reads them; its author, or notes.edit, adds files
    -- 3.13: the people a task is assigned to add its proof photos
    if for_write and not (bp_can('notes', 'add') or bp_can('notes', 'edit')
                          or exists (select 1 from notes x where x.id = v_id and x.deleted_at is null and bp_task_mine(bp_task_j(x.task)))) then
      return false;
    end if;
    select count(*), bool_or(bp_note_visible(x) and (not for_write or x.created_by = auth.uid() or bp_can('notes', 'edit') or bp_task_mine(bp_task_j(x.task))))
      into n, mine from notes x where x.id = v_id and x.deleted_at is null;
  else
    return false;
  end if;
  -- a file for a row that doesn't exist yet may be uploaded (the app picks the id, uploads, then saves)
  -- and read back by its uploader only; once the row exists only its creator gets in.
  if n = 0 then return for_write or obj_owner = auth.uid()::text; end if;
  return coalesce(mine, false);
end $$;
revoke all on function bp_private.attachment_ok(text, boolean, text) from public, anon;
grant execute on function bp_private.attachment_ok(text, boolean, text) to authenticated;

-- ============================================================================ permissions: task_assign, task_review (+ the missing staff_perf)
do $$ declare d text;
begin
  d := pg_get_functiondef('bp_perms_normalize(jsonb)'::regprocedure);
  if position('''task_assign''' in d) = 0 then
    d := replace(d, '''note_sections'']', '''note_sections''' || case when position('''staff_perf''' in d) = 0 then ',''staff_perf''' else '' end
                                         || ',''task_assign'',''task_review'']');
    if position('''task_assign''' in d) = 0 then raise exception 'bp_perms_normalize: the list was not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_perm_preset(text)'::regprocedure);
  if position('task_assign' in d) = 0 then
    d := replace(d, '"note_sections":true', '"note_sections":true,"task_assign":true,"task_review":true');
    if position('task_assign' in d) = 0 then raise exception 'bp_perm_preset: the supervisor preset was not found'; end if;
    execute d;
  end if;
end $$;
-- staff on the supervisor preset: the new switches
update staff_access sa set
  perms = bp_perms_normalize(jsonb_set(sa.perms, '{limits}', coalesce(sa.perms->'limits', '{}') || '{"task_assign":true,"task_review":true}')),
  updated_at = now()
where sa.role = 'staff' and sa.preset = 'supervisor' and sa.perms ? 'areas'
  and not (coalesce(sa.perms->'limits', '{}') ? 'task_assign');

-- ============================================================================ sync: notes.task, sync_rules 39
do $$ declare d text; n int;
begin
  d := pg_get_functiondef('bp_sync_cols(text)'::regprocedure);
  if position('''task''' in coalesce(substring(d from 'when ''notes''\\s+then array\\[[^\\]]*\\]'), '')) = 0 then
    d := regexp_replace(d, '(when ''notes''\\s+then array\\[[^\\]]*)\\]', '\\1,''task'']');
    if position('''task''' in coalesce(substring(d from 'when ''notes''\\s+then array\\[[^\\]]*\\]'), '')) = 0 then raise exception 'bp_sync_cols: the notes list was not found'; end if;
    execute d;
  end if;
  -- never lower the number another file of this release already raised
  d := pg_get_functiondef('bp_me(jsonb)'::regprocedure);
  select coalesce(max((m[1])::int), 0) into n from regexp_matches(d, '''sync_rules'', ([0-9]+)', 'g') m;
  if n < 39 then
    d := regexp_replace(d, '''sync_rules'', [0-9]+', '''sync_rules'', 39');
    execute d;
  end if;
end $$;

-- ============================================================================ grants
do $$ declare f text; begin
  foreach f in array array['bp_notes_list(jsonb)', 'bp_notes_save(jsonb)', 'bp_notes_tick(jsonb)', 'bp_tasks_list(jsonb)', 'bp_tasks_act(jsonb)',
                           'bp_tasks_people(jsonb)', 'bp_tasks_now(jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['bp_task_cfg()', 'bp_task_can_assign()', 'bp_task_can_review()', 'bp_task_on_shift(text, text)', 'bp_task_pool_open(jsonb)',
                           'bp_task_visible(uuid, jsonb)', 'bp_task_logged(jsonb, text, text)', 'bp_task_assign(jsonb, jsonb, jsonb)', 'bp_tasks_run(jsonb)',
                           'bp_push_tasks()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  grant execute on function bp_push_tasks() to service_role;
end $$;
`;export{e as default};
