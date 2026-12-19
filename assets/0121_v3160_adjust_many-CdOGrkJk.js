const n=`-- 3.16 (sub product quantities previews 1-2, approved 2026-12-20): «± تعديل الكميات» in the main product's window saves
-- every sub product's new quantity at once, with one reason. One check for the whole save: products › edit, the
-- staff switch prod_stock and, when any line is over the person's cap (stock_adj_max), prod_stock_big; one
-- supervisor PIN covers them. Each line is the 2.4.1 adjust (a stock move + the activity log). Mirror of
-- electron/repo.js adjustMany. Safe to run twice.
create or replace function bp_products_adjust_many(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ls jsonb := case when jsonb_typeof(a->'lines') = 'array' then a->'lines' else '[]' end; l jsonb; cap bigint; big boolean := false;
  rsn text := a->>'reason'; n int := 0;
begin
  perform bp_need('products', 'edit');
  if coalesce(rsn, '') = '' then perform bp_raise('REASON_REQUIRED'); end if;
  if rsn not in ('damage', 'loss', 'count', 'receive', 'supplier_return') then perform bp_raise('INVALID_REASON'); end if;
  if jsonb_array_length(ls) = 0 or jsonb_array_length(ls) > 500 then perform bp_raise('INVALID_INPUT'); end if;
  for l in select * from jsonb_array_elements(ls) loop
    if bp_uuid_or_null(l->>'productId') is null or coalesce(round(nullif(l->>'change','')::numeric), 0) = 0 then perform bp_raise('INVALID_QTY'); end if;
  end loop;
  if bp_role() <> 'owner' then
    cap := bp_lim_int('stock_adj_max');
    select bool_or(cap > 0 and abs(round((x->>'change')::numeric)) > cap) into big from jsonb_array_elements(ls) x;
    perform bp_sw_rep(array['prod_stock'], case when big then array['prod_stock_big'] else '{}'::text[] end,
                      bp_uuid_or_null(a->>'approvalId'), bp_uuid_or_null(ls->0->>'productId'));
  end if;
  for l in select * from jsonb_array_elements(ls) loop
    perform bp_products_adjust_stock_v241(jsonb_build_object('productId', l->>'productId', 'change', l->'change', 'reason', rsn));
    n := n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'saved', n);
end $$;
revoke all on function bp_products_adjust_many(jsonb) from public, anon;
grant execute on function bp_products_adjust_many(jsonb) to authenticated;
`;export{n as default};
