const e=`-- 0139 (2026-12-24, approved previews staff-task-profile 0-3: «👤 كلّف موظفاً» button + one-tap «تمت / اعتماد»).
-- Mirror of electron/tasks.js + shared/shortcuts.mjs. Run after 0138. Safe to run twice. No new column, no sync_rules change (everything lives in
-- the notes.task JSON that already syncs). bp_tasks_act (copied from 0134, one new action) + the shortcut registry block
-- (one new fixed key, noteAssign Ctrl+Shift+K):
--   * 'done_for' «سجّلها منجزة نيابةً عنه»: whoever reviews tasks (or the task's author) logs an open / in-review task as
--     done for the person assigned (they did it without their phone). status done, sent_at now (kept when it was in
--     review), done_at now, rev ok, by = the taker or the only person named; log a='done_for'. No photos needed.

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
  elsif act = 'done_for' then
    -- 2026-12-24 «سجّلها منجزة نيابةً عنه»: the person did it without their phone; no photos, no review
    if not rv then perform bp_raise('FORBIDDEN'); end if;
    if st not in ('new', 'doing', 'returned', 'review') then perform bp_raise('TASK_STATE'); end if;
    if jsonb_typeof(t->'by') <> 'object' and jsonb_array_length(coalesce(t->'to', '[]')) = 0 then perform bp_raise('TASK_NO_ONE'); end if;
    t := bp_task_logged(t || jsonb_build_object('status', 'done', 'done_at', bp_iso_now(),
      'by', case when jsonb_typeof(t->'by') = 'object' then t->'by' when jsonb_array_length(coalesce(t->'to', '[]')) = 1 then t->'to'->0 else 'null'::jsonb end,
      'started_at', coalesce(t->'started_at', to_jsonb(bp_iso_now())),
      'sent_at', case when st = 'review' and t->>'sent_at' is not null then t->'sent_at' else to_jsonb(bp_iso_now()) end,
      'rev', me || jsonb_build_object('at', bp_iso_now(), 'ok', true)), 'done_for', nt);
    dn := 1;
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

-- ============================================================================ shortcut registry (+ noteAssign Ctrl+Shift+K)
-- >>> GENERATED by scripts/gen-shortcuts-sql.mjs from shared/shortcuts.mjs (do not edit by hand)
create or replace function bp_shortcut_defaults() returns jsonb language sql immutable set search_path = public as $$
  select '{"help":{"combo":"F1","scope":"global"},"shortcuts":{"combo":"?","scope":"global"},"search":{"combo":"Ctrl+K","scope":"global"},"switchUser":{"combo":"Ctrl+Shift+L","scope":"global"},"close":{"combo":"Esc","scope":"global"},"clockIn":{"combo":"Ctrl+Shift+I","scope":"global"},"clockOut":{"combo":"Ctrl+Shift+O","scope":"global"},"newPurchase":{"combo":"Ctrl+Shift+P","scope":"global"},"newExpense":{"combo":"Ctrl+Shift+E","scope":"global"},"newInvoice":{"combo":"F7","scope":"pos"},"productSearch":{"combo":"F2","scope":"pos"},"customer":{"combo":"F3","scope":"pos"},"discount":{"combo":"F4","scope":"pos"},"holdInvoice":{"combo":"F8","scope":"pos"},"quickReturn":{"combo":"F6","scope":"pos"},"checkout":{"combo":"F9","scope":"pos"},"cardPay":{"combo":"F10","scope":"pos"},"printLast":{"combo":"F12","scope":"pos"},"sendWhatsapp":{"combo":"Alt+W","scope":"pos"},"clearItems":{"combo":"Ctrl+Delete","scope":"pos"},"clearInvoice":{"combo":"Alt+Delete","scope":"pos"},"removeLast":{"combo":"Ctrl+Backspace","scope":"pos"},"undoClear":{"combo":"Alt+Z","scope":"pos"},"signOutAll":{"combo":"Ctrl+Shift+Q","scope":"global"},"priceMode":{"combo":"Alt+J","scope":"pos"},"bookRepair":{"combo":"Ctrl+Shift+B","scope":"global"}}'::jsonb
$$;
create or replace function bp_shortcut_fixed() returns text[] language sql immutable set search_path = public as $$
  select array['Alt','Ctrl+F1','Ctrl+Shift+A','Ctrl+S','Ctrl+Shift+S','Alt+1','Alt+2','Alt+3','Alt+4','Alt+5','Ctrl+Enter','Ctrl+1','Ctrl+2','Ctrl+3','Ctrl+4','Ctrl+5','Ctrl+6','Ctrl+7','Ctrl+8','Ctrl+9','Alt+Y','Alt+N','Alt+P','Ctrl+Tab','Ctrl+Shift+Tab','Alt+PageDown','Alt+PageUp','Ctrl+F4','Ctrl+Shift+K']::text[]
$$;
create or replace function bp_shortcut_reserved() returns text[] language sql immutable set search_path = public as $$
  select array['Ctrl+C','Ctrl+V','Ctrl+X','Ctrl+Z','Ctrl+Y','Ctrl+A','Ctrl+P','Ctrl+R','F5','F11','Alt+F4','Ctrl+W','Tab','Enter','Ctrl+Shift+W','Ctrl+Shift+Z']::text[]
$$;
-- <<< GENERATED
`;export{e as default};
