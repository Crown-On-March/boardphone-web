const e=`-- 3.18 «الجرد خطوة بخطوة» (count-steps previews 1-7, approved 2026-12-20):
--   * new owner-only switch count_save «حفظ الجرد» (shared/perms.json owner_bools): the owner gives it to a person
--     (Settings › المنتجات › الجرد, or the staff card) and that person saves a count without a PIN
--   * bp_count_scans keeps the reason of a difference (r: damage / loss / count / receive / supplier_return)
--   * bp_products_last_counts({short: true}): { productId: {t, s} } (s: the last count found it short), for the smart count
-- The settings live in sales_rules.stockcount (mode, order, recount, reason, assign, smart_days). No sync change.

-- ============================================================================ the reason of a difference
create or replace function bp_count_scans(a jsonb) returns jsonb language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('p', x->>'p', 's', (x->>'s')::bigint, 'c', (x->>'c')::bigint, 'b', coalesce(x->>'b', ''), 't', left(coalesce(x->>'t', ''), 30))
                            || case when x->>'r' in ('damage', 'loss', 'count', 'receive', 'supplier_return') then jsonb_build_object('r', x->>'r') else '{}' end), '[]')
  from (select x from jsonb_array_elements(case when jsonb_typeof(a->'scans') = 'array' then a->'scans' else '[]' end) x limit 5000) y
  where coalesce(x->>'p', '') ~ '^[0-9a-fA-F-]{36}$' and coalesce(x->>'s', '') ~ '^-?\\d{1,9}$' and coalesce(x->>'c', '') ~ '^-?\\d{1,9}$'
    and coalesce(x->>'b', '') in ('pc', 'phone', 'typed', 'zero', '')
$$;
revoke all on function bp_count_scans(jsonb) from public, anon, authenticated;

-- ============================================================================ the switch «حفظ الجرد» saves a count
do $$ declare d text;
begin
  d := pg_get_functiondef('bp_products_count_save(jsonb)'::regprocedure);
  if position('bp_lim_bool(''count_save'')' in d) = 0 then
    d := replace(d, 'may := sup or (', 'may := sup or bp_lim_bool(''count_save'') or (');
    if position('bp_lim_bool(''count_save'')' in d) = 0 then raise exception 'bp_products_count_save: the text was not found'; end if;
    execute d;
  end if;
end $$;

-- ============================================================================ the last count of every product
create or replace function bp_products_last_counts(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r text := bp_need('products', 'view');
begin
  if coalesce(a->>'short', 'false') = 'true' then
    return coalesce((select jsonb_object_agg(product_id, jsonb_build_object('t', t, 's', c < 0)) from (
      select distinct on (product_id) product_id, created_at t, change c from stock_moves
      where reason = 'count' and deleted_at is null order by product_id, created_at desc, change asc) x), '{}');
  end if;
  return coalesce((select jsonb_object_agg(product_id, t) from (
    select product_id, max(created_at) t from stock_moves where reason = 'count' and deleted_at is null group by product_id) x), '{}');
end $$;
revoke all on function bp_products_last_counts(jsonb) from public, anon;
grant execute on function bp_products_last_counts(jsonb) to authenticated;

-- ============================================================================ permission: count_save (owner-only switch)
do $$ declare d text;
begin
  d := pg_get_functiondef('bp_perms_normalize(jsonb)'::regprocedure);
  if position('''count_save''' in d) = 0 then
    d := replace(d, '''var_kind'']', '''var_kind'',''count_save'']');
    if position('''count_save''' in d) = 0 then raise exception 'bp_perms_normalize: the list was not found'; end if;
    execute d;
  end if;
end $$;
`;export{e as default};
