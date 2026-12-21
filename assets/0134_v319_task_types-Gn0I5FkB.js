const e=`-- 0134 (3.19 tasks in two types, approved must-read previews 0-5 + «okk, categories tasks to two types», 2026-12-21).
-- Mirror of shared/tasks.mjs + electron/tasks.js. Run after 0132. Safe to run twice. No new column, no sync_rules change
-- (everything lives in the notes.task JSON that already syncs).
--   * urgent (prio 'u'): a window the person cannot close until they type the consent phrase (+ the word answering the
--     sender's question). notes.task.ack {phrase, q, word, every, now}, notes.task.acks [{id, name, at, wrong, typed, n}].
--     tasks:act 'ack' / 'wrong' (the person), 'reack' (whoever assigns: everyone consents again). The people who must
--     consent: the named ones, a pool task's staff (everyone / whoever is on shift); owners and assigners only when
--     Settings › المهام › «الرسائل العاجلة» owners is on. proof 'none' = no photos: done once every named person consented.
--   * not urgent (prio 'n', the old 'h' too): reminders lead minutes before the due time and at it (screens + phone push).
--   * Settings sales_rules.notes.tasks.ack {phrase, word, alert, signout, owners} / .rem {lead, snooze, at_due}.
--   * phone push (bp_push_tasks): tasks_soon (kind task_soon), tasks_ack (task_ack), tasks_wrong (task_wrong): redeploy
--     notify-push with the new shared/push-plan.mjs + shared/notify.mjs copies.

-- ============================================================================ Settings (+ ack, rem; proof 'none')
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
    'proof', case when o->>'proof' in ('after', 'both', 'step', 'none') then o->'proof' else '"after"' end,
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
    'shop', case when lat is not null then jsonb_build_object('lat', lat, 'lng', lng) else 'null'::jsonb end,
    -- 2026-12-21 urgent tasks' consent window + not urgent tasks' reminders (shared/tasks.mjs ackSettings / remSettings)
    'ack', jsonb_build_object(
      'phrase', coalesce(nullif(left(trim(regexp_replace(case when jsonb_typeof(o#>'{ack,phrase}') = 'string' then o#>>'{ack,phrase}' else '' end, '\\s+', ' ', 'g')), 60), ''), 'فهمت وألتزم'),
      'word', coalesce(case when jsonb_typeof(o#>'{ack,word}') = 'boolean' then o#>'{ack,word}' end, 'true'),
      'alert', case when o#>>'{ack,alert}' in ('0', '2', '3', '5') then (o#>>'{ack,alert}')::int else 3 end,
      'signout', coalesce(case when jsonb_typeof(o#>'{ack,signout}') = 'boolean' then o#>'{ack,signout}' end, 'true'),
      'owners', coalesce(case when jsonb_typeof(o#>'{ack,owners}') = 'boolean' then o#>'{ack,owners}' end, 'false')),
    'rem', jsonb_build_object(
      'lead', case when o#>>'{rem,lead}' in ('0', '10', '20', '30', '60') then (o#>>'{rem,lead}')::int else 20 end,
      'snooze', case when o#>>'{rem,snooze}' in ('5', '10', '15', '30') then (o#>>'{rem,snooze}')::int else 10 end,
      'at_due', coalesce(case when jsonb_typeof(o#>'{rem,at_due}') = 'boolean' then o#>'{rem,at_due}' end, 'true')));
end $$;

-- ============================================================================ the urgent consent: who must consent now
create or replace function bp_task_needs_ack(t jsonb) returns boolean language plpgsql stable security definer set search_path = public as $$
declare uid text := auth.uid()::text; ak jsonb;
begin
  if t is null or uid is null or coalesce(t->>'prio', 'n') <> 'u' or bp_task_is_tpl(t) or coalesce(t->>'status', 'new') in ('review', 'done') then return false; end if;
  if not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(t->'to') = 'array' then t->'to' else '[]' end) p where p->>'id' = uid) then
    if bp_role() not in ('owner', 'staff') then return false; end if;
    if not (t->>'pool' = 'all' or (t->>'pool' = 'shift' and bp_task_on_shift(uid, left(bp_now_local(), 10)))) then return false; end if;
  end if;
  if (bp_role() = 'owner' or bp_task_can_assign()) and not coalesce((bp_task_cfg()#>>'{ack,owners}')::boolean, false) then return false; end if;
  select x into ak from jsonb_array_elements(case when jsonb_typeof(t->'acks') = 'array' then t->'acks' else '[]' end) x where x->>'id' = uid limit 1;
  if ak is null or ak->>'at' is null then return true; end if;
  return coalesce(t#>>'{ack,every}' >= left(bp_now_local(), 10), false);
end $$;
-- an urgent task I must consent to, or consented to (to read it again)
create or replace function bp_task_ack_mine(t jsonb) returns boolean language sql stable security definer set search_path = public as $$
  select t is not null and coalesce(t->>'prio', 'n') = 'u' and (bp_task_needs_ack(t)
    or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(t->'acks') = 'array' then t->'acks' else '[]' end) x where x->>'id' = auth.uid()::text and x->>'at' is not null))
$$;

-- ============================================================================ who sees a task (+ the urgent consent)
create or replace function bp_task_visible(cb uuid, t jsonb) returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if cb = auth.uid() or bp_task_can_assign() then return true; end if;
  if bp_task_is_tpl(t) then return false; end if;
  if bp_task_can_review() or bp_task_mine(t) or bp_task_pool_open(t) or bp_task_ack_mine(t) then return true; end if;
  return bp_role() in ('owner', 'staff') and (bp_task_cfg()->>'see_others')::boolean;
end $$;

-- ============================================================================ the proof photos needed ('none' = none)
create or replace function bp_task_missing(t jsonb, b text) returns jsonb language plpgsql immutable as $$
declare need jsonb := '[]'; pf jsonb; pk text; s record; ns int := 0;
begin
  if t is null or t->>'proof' = 'none' then return '[]'; end if;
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

-- ============================================================================ the assignment (+ ack, proof 'none')
create or replace function bp_task_assign(a jsonb, old jsonb, cfg jsonb) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare t jsonb; tos jsonb := '[]'; e jsonb; id_ text; nm text; pool text; due text; tpl jsonb := null; days jsonb; added text[];
  pri text := case when coalesce(a->>'prio', cfg->>'prio') in ('n', 'h', 'u') then coalesce(a->>'prio', cfg->>'prio') else 'n' end; ak jsonb; aq text; aw text;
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
    'prio', pri,
    'proof', case when coalesce(a->>'proof', cfg->>'proof') in ('after', 'both', 'step', 'none') then coalesce(a->>'proof', cfg->>'proof') else 'after' end,
    'review', case when jsonb_typeof(a->'review') = 'boolean' then a->'review' else coalesce(cfg->'review', 'true') end);
  -- 2026-12-21 an urgent task's consent (shared/tasks.mjs cleanAck): the phrase, the question + its word, every sign-in until, now
  if pri = 'u' then
    ak := case when jsonb_typeof(a->'ack') = 'object' then a->'ack' when jsonb_typeof(old->'ack') = 'object' then old->'ack' else '{}'::jsonb end;
    aq := left(trim(regexp_replace(coalesce(ak->>'q', ''), '\\s+', ' ', 'g')), 120);
    aw := left(trim(regexp_replace(coalesce(ak->>'word', ''), '\\s+', ' ', 'g')), 40);
    t := t || jsonb_build_object('ack', jsonb_build_object(
      'phrase', coalesce(nullif(left(trim(regexp_replace(coalesce(ak->>'phrase', ''), '\\s+', ' ', 'g')), 60), ''), cfg#>>'{ack,phrase}', 'فهمت وألتزم'),
      'q', case when aq <> '' and aw <> '' then aq else '' end, 'word', case when aq <> '' and aw <> '' then aw else '' end,
      'every', case when coalesce(ak->>'every', '') ~ '^\\d{4}-\\d{2}-\\d{2}$' then ak->>'every' end,
      'now', coalesce(ak->>'now', '') = 'true'));
  else
    t := t || '{"ack":null}'::jsonb;
  end if;
  -- the people newly added have not seen it yet
  select array_agg(y->>'id') into added from jsonb_array_elements(tos) y
  where old is null or not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(old->'to') = 'array' then old->'to' else '[]' end) z where z->>'id' = y->>'id');
  t := t || jsonb_build_object('seen', coalesce((select jsonb_agg(s) from jsonb_array_elements(case when jsonb_typeof(t->'seen') = 'array' then t->'seen' else '[]' end) s
                                                where not ((s #>> '{}') = any(coalesce(added, '{}')))), '[]'));
  return t;
end $$;

-- ============================================================================ tasks:list (+ needs_ack, «مهامي» has the urgent ones)
create or replace function bp_tasks_list(a jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := bp_need('notes', 'view'); cfg jsonb := bp_task_cfg();
  v text := case when a->>'view' in ('board', 'mine', 'review', 'tpl') then a->>'view' else 'mine' end; st text := nullif(a->>'staff', '');
begin
  if not (cfg->>'on')::boolean then return '[]'; end if;
  if v in ('board', 'review') and not (bp_task_can_assign() or bp_task_can_review()) and not (cfg->>'see_others')::boolean then perform bp_raise('FORBIDDEN'); end if;
  if v = 'tpl' and not bp_task_can_assign() then perform bp_raise('FORBIDDEN'); end if;
  perform bp_tasks_run(cfg);
  return coalesce((select jsonb_agg(e || jsonb_build_object('needs_ack', bp_task_needs_ack(e->'task')) order by o)
    from jsonb_array_elements(bp_notes_list(jsonb_build_object('q', a->'q', 'filter',
           case when v = 'tpl' then 'tpl' when coalesce((a->>'archive')::boolean, false) then 'archive' else 'tasks' end))) with ordinality x(e, o)
    where jsonb_typeof(e->'task') = 'object'
      and (st is null or exists (select 1 from jsonb_array_elements(e#>'{task,to}') p where p->>'id' = st) or e#>>'{task,by,id}' = st)
      and (v <> 'mine' or (e->>'my_task')::boolean or (e->>'pool_open')::boolean or bp_task_ack_mine(e->'task'))
      and (v <> 'review' or (e#>>'{task,status}' = 'review' and (e->>'can_review')::boolean))), '[]');
end $$;

-- ============================================================================ tasks:act (+ ack, wrong, reack)
create or replace function bp_tasks_act(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := bp_need('notes', 'view'); cfg jsonb := bp_task_cfg(); act text := coalesce(a->>'a', ''); n notes; t jsonb; cp jsonb;
  au boolean; rv boolean; mine boolean; dn int; me jsonb; nm text; nowl text := bp_now_local(); nid uuid; st text;
  nt text := nullif(left(trim(coalesce(a->>'note', '')), 300), ''); pf jsonb; p jsonb; lat float8; lng float8; dist int; k text; stp text;
  oa jsonb; rec jsonb; typed text;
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
  elsif act in ('ack', 'wrong') then
    -- 2026-12-21 an urgent task's consent window: answered ('ack') or a wrong answer ('wrong'); the screen checks the typing
    if not bp_task_needs_ack(t) then
      if act = 'wrong' then perform bp_raise('FORBIDDEN'); end if;
      return coalesce((select e || jsonb_build_object('needs_ack', false) from jsonb_array_elements(bp_notes_list(jsonb_build_object('filter', case when n.done = 1 then 'all' else 'tasks' end))) e
                       where e->>'id' = n.id::text), (select to_jsonb(x) - 'sync_xid' from notes x where x.id = n.id));
    end if;
    select x into oa from jsonb_array_elements(case when jsonb_typeof(t->'acks') = 'array' then t->'acks' else '[]' end) x where x->>'id' = auth.uid()::text limit 1;
    typed := left(trim(regexp_replace(coalesce(a->>'typed', ''), '\\s+', ' ', 'g')), 40);
    if act = 'ack' then
      rec := me || jsonb_build_object('at', bp_iso_now(), 'wrong', coalesce((oa->>'wrong')::int, 0), 'typed', typed)
        || case when oa->>'at' is not null then jsonb_build_object('n', coalesce((oa->>'n')::int, 1) + 1) else '{}'::jsonb end;
    else
      rec := me || jsonb_build_object('at', oa->'at', 'wrong', coalesce((oa->>'wrong')::int, 0) + 1, 'typed', typed)
        || case when oa ? 'n' then jsonb_build_object('n', oa->'n') else '{}'::jsonb end;
    end if;
    t := t || jsonb_build_object(
      'acks', coalesce((select jsonb_agg(x) from jsonb_array_elements(case when jsonb_typeof(t->'acks') = 'array' then t->'acks' else '[]' end) x
                        where x->>'id' is distinct from auth.uid()::text), '[]'::jsonb) || jsonb_build_array(rec),
      'seen', coalesce(t->'seen', '[]') || case when coalesce(t->'seen' @> to_jsonb(auth.uid()::text), false) then '[]'::jsonb else jsonb_build_array(auth.uid()::text) end);
    if act = 'ack' then
      t := bp_task_logged(t, 'ack', null);
      if st = 'new' and exists (select 1 from jsonb_array_elements(coalesce(t->'to', '[]')) x where x->>'id' = auth.uid()::text) then
        t := t || jsonb_build_object('status', 'doing', 'started_at', coalesce(t->'started_at', to_jsonb(bp_iso_now())),
          'by', case when jsonb_typeof(t->'by') = 'object' then t->'by' when jsonb_array_length(t->'to') = 1 then me else 'null'::jsonb end);
      end if;
      -- no photos needed: the task is over once everyone named consented
      if t->>'proof' = 'none' and coalesce(t->>'status', 'new') in ('new', 'doing', 'returned') and jsonb_array_length(coalesce(t->'to', '[]')) > 0
         and not exists (select 1 from jsonb_array_elements(t->'to') x
                         where not exists (select 1 from jsonb_array_elements(t->'acks') y where y->>'id' = x->>'id' and y->>'at' is not null)) then
        t := t || jsonb_build_object('status', case when (t->>'review') = 'false' then 'done' else 'review' end, 'sent_at', bp_iso_now())
          || case when (t->>'review') = 'false' then jsonb_build_object('done_at', bp_iso_now()) else '{}'::jsonb end;
        dn := case when t->>'status' = 'done' then 1 else 0 end;
      end if;
    end if;
  elsif act = 'reack' then
    -- everyone consents again (after an edit of the message)
    if not (bp_task_can_assign() or au) then perform bp_raise('FORBIDDEN'); end if;
    if coalesce(t->>'prio', 'n') <> 'u' then perform bp_raise('INVALID_INPUT'); end if;
    t := bp_task_logged(t || jsonb_build_object('acks', '[]'::jsonb, 'done_at', null, 'sent_at', null,
      'status', case when st in ('review', 'done') then 'new' else st end), 'reack', null);
    dn := 0;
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
  if act not in ('seen', 'wrong') then
    perform bp_log('task.' || act, 'note', 'note', n.id::text, coalesce(n.title, left(n.body, 40)),
                   case when nt is not null then jsonb_build_object('note', nt) else '{}'::jsonb end);
  end if;
  return coalesce((select e || jsonb_build_object('needs_ack', bp_task_needs_ack(e->'task'))
                   from jsonb_array_elements(bp_notes_list(jsonb_build_object('filter', case when dn = 1 then 'all' else 'tasks' end))) e
                   where e->>'id' = n.id::text), (select to_jsonb(x) - 'sync_xid' from notes x where x.id = n.id));
end $$;

-- ============================================================================ phone push (+ tasks_soon, tasks_ack, tasks_wrong)
create or replace function bp_push_tasks() returns jsonb language sql stable security definer set search_path = public as $$
  with c as (select bp_task_cfg() cfg, left(bp_now_local(), 16) nowl),
  r as (select n.id, coalesce(n.title, left(n.body, 60)) title, bp_task_j(n.task) tk
        from notes n where n.task is not null and n.deleted_at is null and n.archived_at is null and n.done = 0),
  t as (select n.id, coalesce(n.title, left(n.body, 60)) title, n.created_by, n.created_by_name, bp_task_j(n.task) tk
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
    -- 2026-12-21 not urgent: lead minutes before the due time ('soon') and at it ('due', for 10 minutes); urgent: consents in
    -- the last 30 minutes and people at Settings «تنبيه بعد» wrong tries without consent yet
    'tasks_soon', coalesce((select jsonb_agg(jsonb_build_object('note_id', r.id, 'user_id', p->>'id', 'title', r.title, 'due', r.tk->>'due',
                   'ph', case when r.tk->>'due' <= c.nowl then 'due' else 'soon' end,
                   'left', greatest(0, round(extract(epoch from ((r.tk->>'due')::timestamp - c.nowl::timestamp)) / 60)::int)))
       from r cross join c cross join lateral jsonb_array_elements(case when jsonb_typeof(r.tk->'to') = 'array' then r.tk->'to' else '[]' end) p
       where coalesce(r.tk->>'prio', 'n') <> 'u' and not bp_task_is_tpl(r.tk) and r.tk->>'due' is not null
         and coalesce(r.tk->>'status', 'new') in ('new', 'doing', 'returned')
         and ((r.tk->>'due' > c.nowl and (c.cfg#>>'{rem,lead}')::int > 0
               and r.tk->>'due' <= to_char(c.nowl::timestamp + make_interval(mins => (c.cfg#>>'{rem,lead}')::int), 'YYYY-MM-DD HH24:MI'))
           or ((c.cfg#>>'{rem,at_due}')::boolean and r.tk->>'due' <= c.nowl
               and r.tk->>'due' > to_char(c.nowl::timestamp - interval '10 minutes', 'YYYY-MM-DD HH24:MI')))), '[]'),
    'tasks_ack', coalesce((select jsonb_agg(jsonb_build_object('note_id', t.id, 'title', t.title, 'user_id', a->>'id', 'name', a->>'name', 'at', a->>'at'))
       from t cross join lateral jsonb_array_elements(case when jsonb_typeof(t.tk->'acks') = 'array' then t.tk->'acks' else '[]' end) a
       where t.tk->>'prio' = 'u' and a->>'at' > to_char((now() - interval '30 minutes') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS')), '[]'),
    'tasks_wrong', coalesce((select jsonb_agg(jsonb_build_object('note_id', t.id, 'title', t.title, 'user_id', a->>'id', 'name', a->>'name', 'wrong', (a->>'wrong')::int))
       from t cross join c cross join lateral jsonb_array_elements(case when jsonb_typeof(t.tk->'acks') = 'array' then t.tk->'acks' else '[]' end) a
       where t.tk->>'prio' = 'u' and a->>'at' is null and (c.cfg#>>'{ack,alert}')::int > 0
         and coalesce((a->>'wrong')::int, 0) >= (c.cfg#>>'{ack,alert}')::int), '[]'),
    'tasks_late', coalesce((select jsonb_agg(jsonb_build_object('note_id', t.id, 'title', t.title, 'due', t.tk->>'due',
                   'names', (select string_agg(p->>'name', '، ') from jsonb_array_elements(coalesce(t.tk->'to', '[]')) p)))
       from t where bp_task_late(t.tk, bp_now_local())
         and t.tk->>'due' > to_char(bp_now_local()::timestamp - interval '30 minutes', 'YYYY-MM-DD HH24:MI')), '[]'))
$$;

-- ============================================================================ grants
do $$ declare f text; begin
  foreach f in array array['bp_tasks_list(jsonb)', 'bp_tasks_act(jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['bp_task_cfg()', 'bp_task_visible(uuid, jsonb)', 'bp_task_assign(jsonb, jsonb, jsonb)', 'bp_push_tasks()',
                           'bp_task_needs_ack(jsonb)', 'bp_task_ack_mine(jsonb)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  grant execute on function bp_push_tasks() to service_role;
end $$;
alter function public.bp_task_missing(jsonb, text) set search_path = public;
`;export{e as default};
