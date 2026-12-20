const e=`-- 3.16.1 stock count drafts + PIN to save (count-draft previews 1-4, approved 2026-12-20). Mirror of electron/countdrafts.js
-- and electron/repo.js countSave.
--   * count_drafts (synced, last writer wins): the count window keeps its count here with each scan; a draft ends
--     (deleted_at + end_reason 'saved' | 'deleted' | 'expired') when it is saved, thrown away, or left without a scan for
--     sales_rules.stockcount.draft_hours (12 / 24 / 48 / 72, default 24). The stock never changes until a count is saved.
--   * bp_products_count_drafts / _draft_save / _draft_delete: whoever started a draft, and the owner / supervisor /
--     count_review (they see every draft).
--   * bp_products_count_save: someone who may not save (stockcount.save) asks for a PIN (approval kind 'stock_count',
--     details.save) unless stockcount.no_right is 'block'; one approval covers a shortage too; ends the draft it came from.
--   * bp_auth_approve: a supervisor PIN saves a count too when stockcount.no_right is 'owner_sup'.
--   * sync_rules 40.

create table if not exists count_drafts (
  id uuid primary key, label text, session text not null default '{}', lines_n integer not null default 0,
  started_at text, started_by text, started_name text, device_code text, updated_by_name text, expires_at text, end_reason text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), deleted_at timestamptz,
  sync_xid xid8 not null default pg_current_xact_id());
create index if not exists count_drafts_sync_xid on count_drafts(sync_xid);
create or replace trigger count_drafts_xid before update on count_drafts for each row execute function bp_touch_xid();
alter table count_drafts enable row level security;
revoke all on count_drafts from anon, authenticated;

create or replace function bp_cd_cfg() returns jsonb language sql stable security definer set search_path = public as
$$ select coalesce(bp_sale_rules()->'stockcount', '{}') $$;
create or replace function bp_cd_all() returns boolean language sql stable security definer set search_path = public as $$
  select bp_role() = 'owner' or bp_lim_bool('count_review')
      or exists (select 1 from staff_access where id = auth.uid() and preset = 'supervisor' and deleted_at is null)
$$;
create or replace function bp_cd_json(d count_drafts) returns jsonb language sql stable set search_path = public as $$
  select (to_jsonb(d) - 'sync_xid' - 'session') || jsonb_build_object('session', case when d.session ~ '^\\s*\\{' then d.session::jsonb else null end)
$$;

-- -> the open drafts this person sees, newest first; drafts past their time are dropped first
create or replace function bp_products_count_drafts(a jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := bp_require(array['owner','staff']); d count_drafts; mine text := auth.uid()::text;
begin
  if not bp_can('products', 'view') then perform bp_raise('FORBIDDEN'); end if;
  for d in update count_drafts set deleted_at = now(), end_reason = 'expired', updated_at = now()
            where deleted_at is null and expires_at is not null and expires_at::timestamptz <= now() returning * loop
    perform bp_log('stock.count_draft', 'stock', 'count', d.id::text, d.label, jsonb_build_object('end', 'expired', 'lines', d.lines_n, 'by', d.started_name));
  end loop;
  return coalesce((select jsonb_agg(bp_cd_json(x) order by x.updated_at desc) from (
    select * from count_drafts where deleted_at is null and (bp_cd_all() or started_by = mine) order by updated_at desc limit 50) x), '[]');
end $$;

-- {id, session, label} -> the draft (dropped draft_hours after now)
create or replace function bp_products_count_draft_save(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := bp_require(array['owner','staff']); sc jsonb := bp_cd_cfg(); did uuid := bp_uuid_or_null(a->>'id'); o count_drafts; d count_drafts;
  s jsonb; n int; hrs int; lbl text := nullif(left(trim(coalesce(a->>'label', '')), 80), '');
begin
  if not bp_can('products', 'view') then perform bp_raise('FORBIDDEN'); end if;
  if coalesce(sc->>'draft', 'true') = 'false' then perform bp_raise('FORBIDDEN'); end if;
  if did is null or jsonb_typeof(a->'session') <> 'object' or jsonb_typeof(a->'session'->'lines') <> 'object' or length((a->'session')::text) > 2000000 then
    perform bp_raise('INVALID_INPUT');
  end if;
  s := (a->'session') || jsonb_build_object('draft', did::text);
  select count(*) into n from jsonb_each(s->'lines') x where coalesce(x.value->>'saved', 'false') <> 'true';
  hrs := case when sc->>'draft_hours' in ('12', '24', '48', '72') then (sc->>'draft_hours')::int else 24 end;
  select * into o from count_drafts where id = did;
  if o.id is not null and o.deleted_at is not null then perform bp_raise(case when o.end_reason = 'saved' then 'ALREADY_SAVED' else 'NOT_FOUND' end); end if;
  if o.id is not null and o.started_by is not null and o.started_by <> auth.uid()::text and not bp_cd_all() then perform bp_raise('FORBIDDEN'); end if;
  if o.id is not null then
    update count_drafts set label = coalesce(lbl, label), session = s::text, lines_n = n, expires_at = to_char((now() + make_interval(hours => hrs)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           updated_by_name = bp_actor_name(), updated_at = now() where id = did returning * into d;
  else
    insert into count_drafts(id, label, session, lines_n, started_at, started_by, started_name, device_code, updated_by_name, expires_at)
    values (did, lbl, s::text, n, coalesce(nullif(left(s->>'started_at', 30), ''), to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
            auth.uid()::text, bp_actor_name(), 'W', bp_actor_name(), to_char((now() + make_interval(hours => hrs)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    returning * into d;
  end if;
  return bp_cd_json(d);
end $$;

-- {id}: whoever started it, or someone who sees every draft
create or replace function bp_products_count_draft_delete(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := bp_require(array['owner','staff']); d count_drafts;
begin
  if not bp_can('products', 'view') then perform bp_raise('FORBIDDEN'); end if;
  select * into d from count_drafts where id = bp_uuid_or_null(a->>'id') and deleted_at is null;
  if d.id is null then return jsonb_build_object('ok', true); end if;
  if d.started_by is not null and d.started_by <> auth.uid()::text and not bp_cd_all() then perform bp_raise('FORBIDDEN'); end if;
  update count_drafts set deleted_at = now(), end_reason = 'deleted', updated_at = now() where id = d.id;
  perform bp_log('stock.count_draft', 'stock', 'count', d.id::text, d.label, jsonb_build_object('end', 'deleted', 'lines', d.lines_n, 'by', d.started_name));
  return jsonb_build_object('ok', true);
end $$;

-- the stock count save (0104 + 0125): who saves, or a PIN; the draft it came from ends
create or replace function bp_products_count_save(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r text := bp_require(array['owner','staff']); sc jsonb := coalesce(bp_sale_rules()->'stockcount', '{}');
  sup boolean; may boolean; ln jsonb; pid uuid; q bigint; p products; short bigint := 0; more bigint := 0; matched int := 0; n int := 0;
  diffs jsonb := '[]'; ref uuid := gen_random_uuid(); appr text := coalesce(sc->>'approve', 'over5'); did uuid := bp_uuid_or_null(a->>'draftId');
begin
  if not bp_can('products', 'view') then perform bp_raise('FORBIDDEN'); end if;
  if jsonb_typeof(a->'lines') <> 'array' or jsonb_array_length(a->'lines') = 0 or jsonb_array_length(a->'lines') > 5000 then perform bp_raise('INVALID_INPUT'); end if;
  sup := r = 'owner' or exists (select 1 from staff_access where id = auth.uid() and preset = 'supervisor' and deleted_at is null);
  may := sup or (coalesce(sc->>'save', 'sup') = 'edit' and bp_can('products', 'edit'));
  if not may and coalesce(sc->>'no_right', 'owner') = 'block' then perform bp_raise('FORBIDDEN'); end if;
  for ln in select * from jsonb_array_elements(a->'lines') loop
    if bp_uuid_or_null(ln->>'productId') is null or coalesce(ln->>'change', '') !~ '^-?\\d{1,9}$' then perform bp_raise('INVALID_INPUT'); end if;
    q := (ln->>'change')::bigint;
    if q < 0 then short := short - q; else more := more + q; end if;
  end loop;
  if not may or (r <> 'owner' and short > 0 and (appr = 'any' or (appr = 'over5' and short > 5))) then
    if bp_uuid_or_null(a->>'approvalId') is null then
      return bp_need_approval('stock_count', short, case when not may or appr = 'any' then 0 else 5 end,
        jsonb_build_object('label', a->>'label', 'short', short) || case when may then '{}' else jsonb_build_object('save', true) end);
    end if;
    perform bp_approval_use(bp_uuid_or_null(a->>'approvalId'), 'stock_count', short, ref);
  end if;
  for ln in select * from jsonb_array_elements(a->'lines') loop
    pid := (ln->>'productId')::uuid; q := (ln->>'change')::bigint;
    select * into p from products where id = pid and deleted_at is null;
    if p.id is null or coalesce(p.track_stock, 0) = 0 then continue; end if;
    insert into stock_moves(id, product_id, change, reason, ref_id) values (gen_random_uuid(), pid, q, 'count', ref);
    n := n + 1;
    if q = 0 then matched := matched + 1;
    elsif jsonb_array_length(diffs) < 60 then diffs := diffs || jsonb_build_object('name', p.name, 'system', p.stock, 'counted', p.stock + q, 'diff', q); end if;
  end loop;
  perform bp_log('stock.count', 'stock', 'count', ref::text, nullif(left(coalesce(a->>'label', ''), 80), ''),
                 jsonb_build_object('products', n, 'matched', matched, 'short', short, 'more', more, 'counted', diffs)
                 || case when coalesce(a->>'started', '') ~ '^\\d{4}-\\d\\d-\\d\\dT' then jsonb_build_object('started', left(a->>'started', 30)) else '{}' end
                 || case when jsonb_array_length(bp_count_scans(a)) > 0 then jsonb_build_object('scans', bp_count_scans(a)) else '{}' end);
  if did is not null and coalesce(a->>'keepDraft', 'false') <> 'true' then
    update count_drafts set deleted_at = now(), end_reason = 'saved', updated_at = now() where id = did and deleted_at is null;
  end if;
  return jsonb_build_object('ok', true, 'saved', n, 'diffs', n - matched, 'matched', matched);
end $$;

-- a supervisor PIN saves a count too (stockcount.no_right 'owner_sup')
do $$ declare d text;
begin
  d := replace(pg_get_functiondef('bp_auth_approve(jsonb)'::regprocedure), chr(13), '');
  if position('no_right' in d) = 0 then
    d := replace(d, '  if bp_pin_failures() >= 5 then',
      '  if k = ''stock_count'' and det->>''save'' = ''true'' then
    sup := coalesce(bp_sale_rules()->''stockcount''->>''no_right'', ''owner'') = ''owner_sup'';
  end if;
  if bp_pin_failures() >= 5 then');
    if position('no_right' in d) = 0 then raise exception 'bp_auth_approve: the text was not found'; end if;
    execute d;
  end if;
end $$;

-- ============================================================================ sync: count_drafts, sync_rules 40
do $$ declare d text; n int;
begin
  d := pg_get_functiondef('bp_sync_tables()'::regprocedure);
  if position('''count_drafts''' in d) = 0 then
    d := regexp_replace(d, '''\\]', ''',''count_drafts'']');
    if position('''count_drafts''' in d) = 0 then raise exception 'bp_sync_tables: the list was not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_sync_cols(text)'::regprocedure);
  if position('''count_drafts''' in d) = 0 then
    d := regexp_replace(d, '(when ''note_sections'')', 'when ''count_drafts''     then array[''id'',''label'',''session'',''lines_n'',''started_at'',''started_by'',''started_name'',''device_code'',''updated_by_name'',''expires_at'',''end_reason'',''created_at'',''updated_at'',''deleted_at'']
    \\1');
    if position('''count_drafts''' in d) = 0 then raise exception 'bp_sync_cols: the list was not found'; end if;
    execute d;
  end if;
  -- never lower the number another file of this release already raised
  d := pg_get_functiondef('bp_me(jsonb)'::regprocedure);
  select coalesce(max((m[1])::int), 0) into n from regexp_matches(d, '''sync_rules'', ([0-9]+)', 'g') m;
  if n < 40 then
    d := regexp_replace(d, '''sync_rules'', [0-9]+', '''sync_rules'', 40');
    execute d;
  end if;
end $$;

-- ============================================================================ grants
do $$ declare f text; begin
  foreach f in array array['bp_products_count_drafts(jsonb)', 'bp_products_count_draft_save(jsonb)', 'bp_products_count_draft_delete(jsonb)', 'bp_products_count_save(jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['bp_cd_cfg()', 'bp_cd_all()', 'bp_cd_json(count_drafts)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;
`;export{e as default};
