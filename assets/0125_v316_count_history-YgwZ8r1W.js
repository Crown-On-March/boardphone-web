const e=`-- 3.16 «📜 الجرد السابق» (count-history previews 1-4, approved 2026-12-20). Mirror of electron/repo.js countSave / countRaw.
--   * bp_products_count_save: the count's moves carry its ref (stock_moves.ref_id) and the log line keeps every line
--     (details.scans [{p, s, c, b, t}]: product, system, counted, by pc/phone/typed/zero, last scan) + details.started.
--   * bp_products_count_raw({from?, to?, productIds?}): the raw past counts (count moves + what each product moved by
--     since, the stock.count and stock.adjust log lines, the products), grouped in the app by shared/counthist.mjs.
--     The owner, or anyone with the owner-only switch count_review; Settings › الجرد «history» off = nobody; the cost
--     only for whoever sees the cost and when «hist_cost» is on.
--   * permissions: count_review (owner-only switch, off in every preset).
-- No sync change (sales_rules.stockcount keeps unknown keys as they are).

create or replace function bp_count_scans(a jsonb) returns jsonb language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('p', x->>'p', 's', (x->>'s')::bigint, 'c', (x->>'c')::bigint, 'b', coalesce(x->>'b', ''), 't', left(coalesce(x->>'t', ''), 30))), '[]')
  from (select x from jsonb_array_elements(case when jsonb_typeof(a->'scans') = 'array' then a->'scans' else '[]' end) x limit 5000) y
  where coalesce(x->>'p', '') ~ '^[0-9a-fA-F-]{36}$' and coalesce(x->>'s', '') ~ '^-?\\d{1,9}$' and coalesce(x->>'c', '') ~ '^-?\\d{1,9}$'
    and coalesce(x->>'b', '') in ('pc', 'phone', 'typed', 'zero', '')
$$;
revoke all on function bp_count_scans(jsonb) from public, anon, authenticated;

do $$ declare d text;
begin
  d := pg_get_functiondef('bp_products_count_save(jsonb)'::regprocedure);
  if position('ref_id' in d) = 0 then
    d := replace(d, 'insert into stock_moves(id, product_id, change, reason) values (gen_random_uuid(), pid, q, ''count'');',
                    'insert into stock_moves(id, product_id, change, reason, ref_id) values (gen_random_uuid(), pid, q, ''count'', ref);');
    d := replace(d, 'jsonb_build_object(''products'', n, ''matched'', matched, ''short'', short, ''more'', more, ''counted'', diffs));',
                    'jsonb_build_object(''products'', n, ''matched'', matched, ''short'', short, ''more'', more, ''counted'', diffs)'
                    || ' || case when coalesce(a->>''started'', '''') ~ ''^\\d{4}-\\d\\d-\\d\\dT'' then jsonb_build_object(''started'', left(a->>''started'', 30)) else ''{}'' end'
                    || ' || case when jsonb_array_length(bp_count_scans(a)) > 0 then jsonb_build_object(''scans'', bp_count_scans(a)) else ''{}'' end);');
    if position('ref_id' in d) = 0 or position('bp_count_scans' in d) = 0 then raise exception 'bp_products_count_save: the text was not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_perms_normalize(jsonb)'::regprocedure);
  if position('''count_review''' in d) = 0 then
    d := replace(d, '''task_review'']', '''task_review'',''count_review'']');
    if position('''count_review''' in d) = 0 then raise exception 'bp_perms_normalize: the list was not found'; end if;
    execute d;
  end if;
end $$;

create or replace function bp_products_count_raw(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r text := bp_role(); sc jsonb := coalesce(bp_sale_rules()->'stockcount', '{}'); f timestamptz := '-infinity'; t timestamptz := 'infinity';
  ids uuid[]; v_cost boolean; mv jsonb; lg jsonb; ad jsonb; pr jsonb;
begin
  if r is null or not (r = 'owner' or bp_lim_bool('count_review')) then perform bp_raise('FORBIDDEN'); end if;
  if coalesce(sc->>'history', 'true') = 'false' then perform bp_raise('FORBIDDEN'); end if;
  if coalesce(a->>'from', '') ~ '^\\d{4}-\\d\\d-\\d\\dT[0-9:.]+(Z|[+-]\\d\\d:?\\d\\d)?$' then f := (a->>'from')::timestamptz; end if;
  if coalesce(a->>'to', '') ~ '^\\d{4}-\\d\\d-\\d\\dT[0-9:.]+(Z|[+-]\\d\\d:?\\d\\d)?$' then t := (a->>'to')::timestamptz; end if;
  if jsonb_typeof(a->'productIds') = 'array' then
    select array_agg(bp_uuid_or_null(x)) into ids from (select jsonb_array_elements_text(a->'productIds') x limit 500) y where bp_uuid_or_null(x) is not null;
    ids := coalesce(ids, '{}');
  end if;
  v_cost := (r = 'owner' or bp_see_cost()) and coalesce(sc->>'hist_cost', 'true') <> 'false';
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'product_id', m.product_id, 'change', m.change, 'at', m.created_at, 'ref_id', m.ref_id,
      'after', (select coalesce(sum(x.change), 0) from stock_moves x where x.product_id = m.product_id and x.deleted_at is null and x.created_at > m.created_at))), '[]')
    into mv from (select * from stock_moves m where m.reason = 'count' and m.deleted_at is null and m.created_at between f and t
      and (ids is null or m.product_id = any(ids)) order by m.created_at desc limit 20000) m;
  select coalesce(jsonb_agg(jsonb_build_object('id', l.entity_id, 'at', l.at, 'type', l.entity_type, 'label', l.entity_label, 'by', l.actor_name, 'role', l.actor_role, 'details', l.details)), '[]')
    into lg from (select * from activity_log l where l.action = 'stock.count' and l.entity_type in ('count', 'purchase')
      and l.at between f - interval '1 minute' and t + interval '1 minute' order by l.at desc limit 2000) l;
  select coalesce(jsonb_agg(jsonb_build_object('at', l.at, 'product_id', l.entity_id, 'by', l.actor_name)), '[]')
    into ad from (select * from activity_log l where l.action = 'stock.adjust' and l.details->>'reason' = 'count'
      and l.at between f - interval '1 minute' and t + interval '1 minute' limit 5000) l;
  select coalesce(jsonb_object_agg(p.id, jsonb_build_object('name', p.name, 'barcode', coalesce(p.barcode, ''), 'category_id', p.category_id, 'parent_id', p.parent_id, 'stock', p.stock)
      || case when v_cost then jsonb_build_object('cost', p.cost) else '{}' end), '{}')
    into pr from products p where p.id in (select (e->>'product_id')::uuid from jsonb_array_elements(mv) e);
  return jsonb_build_object('logs', lg, 'moves', mv, 'adj', ad, 'products', pr);
end $$;

revoke all on function bp_products_count_raw(jsonb) from public, anon;
grant execute on function bp_products_count_raw(jsonb) to authenticated;
`;export{e as default};
