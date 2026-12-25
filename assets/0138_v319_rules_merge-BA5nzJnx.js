const e=`-- 0138_v319_rules_merge (2026-12-23, save check fix 3): the shop's sales_rules setting (one row holding almost every
-- feature's options) is merged part by part instead of overwritten whole. A device that opened Settings before another
-- device saved used to send its old copy back and undo that change. Now every top-level part carries its own time stamp
-- in sales_rules._stamps and the newer part wins (twin of shared/rules-merge.mjs, which the PCs use; keep in step):
--   * equal stamps but different values: written by something that does not stamp (an older app, a server function):
--     the newer row wins the part and the part takes that row's time
--   * a copy with no _stamps at all (an older app): taken whole, as before, and the changed parts are stamped
--   * a removed part keeps its stamp, so an older copy does not bring it back
--   * a screen's save lists the parts it changed in _changed: those win; the rest of its copy (maybe older than the
--     stored one) is taken only where its stamp is newer. _changed is never stored.
-- How: bp_rules_merge + a BEFORE UPDATE trigger on settings (covers bp_settings_save, bp_sync_push and server
-- functions); bp_settings_save merges before its page-rights check (so a stale copy does not look like a change to
-- pages the person may not edit); bp_sync_push lets a PC's sales_rules row in even when its row time is older.
-- Safe to run again.

create or replace function bp_rules_iso(t timestamptz) returns text language sql immutable set search_path = public as $$
  select to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

create or replace function bp_rules_merge(cur jsonb, cur_at timestamptz, inc jsonb, inc_at timestamptz) returns jsonb
language plpgsql stable set search_path = public as $$
declare
  cs jsonb; ist jsonb; os jsonb; res jsonb := '{}'; k text; a text; b text; st text; from_inc boolean; chg text[];
  nw text := bp_rules_iso(now()); ca text; ia text;
begin
  if inc is null or jsonb_typeof(inc) <> 'object' then return inc; end if;
  if jsonb_typeof(inc->'_changed') = 'array' then
    chg := array(select jsonb_array_elements_text(inc->'_changed'));
  end if;
  -- no stored copy yet: the whole copy is taken; the parts it changed get their stamp
  if cur is null or jsonb_typeof(cur) <> 'object' then
    ia := coalesce(bp_rules_iso(inc_at), nw);
    if ia collate "C" > nw then ia := nw; end if;
    os := case when jsonb_typeof(inc->'_stamps') = 'object' then inc->'_stamps' else '{}'::jsonb end;
    if chg is not null then
      foreach k in array chg loop os := os || jsonb_build_object(k, ia); end loop;
    end if;
    inc := inc - '_changed' - '_stamps';
    if os <> '{}'::jsonb then inc := inc || jsonb_build_object('_stamps', os); end if;
    return inc;
  end if;
  cs := case when jsonb_typeof(cur->'_stamps') = 'object' then cur->'_stamps' else '{}'::jsonb end;
  ca := coalesce(bp_rules_iso(cur_at), '');
  ia := coalesce(bp_rules_iso(inc_at), nw);
  if jsonb_typeof(inc->'_changed') = 'array' then
    chg := array(select jsonb_array_elements_text(inc->'_changed'));
  end if;
  inc := inc - '_changed';
  if jsonb_typeof(inc->'_stamps') is distinct from 'object' and chg is null then
    os := cs;
    for k in select x from (select jsonb_object_keys(cur) x union select jsonb_object_keys(inc)) s where x <> '_stamps' loop
      if coalesce(cur->k, 'null') <> coalesce(inc->k, 'null') then
        os := os || jsonb_build_object(k, case when ia collate "C" > nw then nw else ia end);
      end if;
    end loop;
    res := inc;
    if os <> '{}'::jsonb then res := res || jsonb_build_object('_stamps', os); end if;
    return res;
  end if;
  ist := case when jsonb_typeof(inc->'_stamps') = 'object' then inc->'_stamps' else '{}'::jsonb end;
  os := '{}';
  for k in select x from (select jsonb_object_keys(cur) x union select jsonb_object_keys(inc)
                          union select jsonb_object_keys(cs) union select jsonb_object_keys(ist)) s where x <> '_stamps' loop
    a := case when jsonb_typeof(cs->k) = 'string' then cs->>k else '' end;
    b := case when jsonb_typeof(ist->k) = 'string' then ist->>k else '' end;
    if b collate "C" > nw then b := nw; end if;
    if chg is not null and k = any(chg) then
      from_inc := true;
      st := case when ia collate "C" > nw then nw else ia end;
      if a collate "C" > st then st := a; end if;
    elsif b collate "C" > a then from_inc := true; st := b;
    elsif a collate "C" > b or chg is not null then from_inc := false; st := a;
    elsif coalesce(cur->k, 'null') = coalesce(inc->k, 'null') then from_inc := false; st := a;
    else
      from_inc := ia collate "C" >= ca;
      st := coalesce(nullif(case when from_inc then ia else ca end, ''), a);
      if st collate "C" > nw then st := nw; end if;
    end if;
    if from_inc then
      if inc ? k then res := res || jsonb_build_object(k, inc->k); end if;
    elsif cur ? k then res := res || jsonb_build_object(k, cur->k); end if;
    if st <> '' then os := os || jsonb_build_object(k, st); end if;
  end loop;
  if os <> '{}'::jsonb then res := res || jsonb_build_object('_stamps', os); end if;
  return res;
end $$;

create or replace function bp_rules_merge_trg() returns trigger
language plpgsql set search_path = public as $$
declare o jsonb; n jsonb; m jsonb;
begin
  if new.key <> 'sales_rules' then return new; end if;
  begin o := nullif(old.value, '')::jsonb; exception when others then o := null; end;
  begin n := nullif(new.value, '')::jsonb; exception when others then return new; end;
  if o is null or n is null or jsonb_typeof(n) <> 'object' then return new; end if;
  m := bp_rules_merge(o, old.updated_at, n, new.updated_at);
  new.value := m::text;
  -- nothing taken from the incoming copy: the row keeps its time (no needless pull on every device)
  new.updated_at := case when m = o then old.updated_at else greatest(old.updated_at, new.updated_at) end;
  return new;
end $$;
drop trigger if exists settings_rules_merge on settings;
create trigger settings_rules_merge before update of value on settings
  for each row when (new.key = 'sales_rules') execute function bp_rules_merge_trg();

-- the stored copy merged with an incoming one (bp_settings_save: before the page-rights check)
create or replace function bp_rules_merged(v text) returns text
language plpgsql stable security definer set search_path = public as $$
declare o text; u timestamptz; n jsonb; oj jsonb; had boolean;
begin
  select value, updated_at into o, u from settings where key = 'sales_rules';
  had := found;
  begin n := nullif(v, '')::jsonb; exception when others then return v; end;
  if not had then -- the first copy: _changed is never stored
    if n is null or jsonb_typeof(n) <> 'object' then return v; end if;
    return bp_rules_merge(null, null, n, now())::text;
  end if;
  begin oj := nullif(o, '')::jsonb; exception when others then return v; end;
  if n is null or oj is null or jsonb_typeof(n) <> 'object' then return v; end if;
  return bp_rules_merge(oj, u, n, now())::text;
end $$;

do $$
declare d text := replace(pg_get_functiondef('bp_settings_save(jsonb)'::regprocedure), E'\\r', '');
  f text := '  perform bp_need(''settings'', ''edit'');';
begin
  f := replace(f, E'\\r', ''); -- a copy saved on Windows has CRLF line ends; the stored function has LF
  if position('bp_rules_merged' in d) > 0 then return; end if;
  if position(f in d) = 0 then raise exception '0138: bp_settings_save anchor not found'; end if;
  execute replace(d, f, f || '
  -- 0138: sales_rules merged part by part with the stored copy first
  if a ? ''sales_rules'' and jsonb_typeof(a->''sales_rules'') = ''string'' then
    a := a || jsonb_build_object(''sales_rules'', bp_rules_merged(a->>''sales_rules''));
  end if;');
end $$;

do $$
declare d text := replace(pg_get_functiondef('bp_sync_push(jsonb)'::regprocedure), E'\\r', '');
  f text := '      else
        setlist := (select string_agg(format(''%I = excluded.%I'', x, x), '','') from unnest(cols) x where x not in (''id'',''key'',''created_at'',''created_by'',''created_by_name''));';
begin
  f := replace(f, E'\\r', ''); -- a copy saved on Windows has CRLF line ends; the stored function has LF
  if position('0138: sales_rules' in d) > 0 then return; end if;
  if position(f in d) = 0 then raise exception '0138: bp_sync_push anchor not found'; end if;
  execute replace(d, f, '      elsif t = ''settings'' and r->>''key'' = ''sales_rules'' then
        -- 0138: sales_rules always goes in; the settings_rules_merge trigger keeps the newer part on each side
        execute ''insert into settings(key, value, updated_at) values (''''sales_rules'''', $1, $2)
          on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at''
          using r->>''value'', (r->>''updated_at'')::timestamptz;
' || f);
end $$;

revoke all on function bp_rules_merge(jsonb, timestamptz, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function bp_rules_merged(text) from public, anon, authenticated;
revoke all on function bp_rules_merge_trg() from public, anon, authenticated;
revoke all on function bp_rules_iso(timestamptz) from public, anon, authenticated;
`;export{e as default};
