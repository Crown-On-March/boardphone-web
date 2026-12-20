const e=`-- 3.17 (change-type previews 1-5, approved 2026-12-20): change the type of a main product that has sub products
-- (stock / on demand / from a balance / service). The main product and every sub product take the new type together;
-- past sales never change. Same rules as electron/products200.js changeKind / changeKindUndo and shared/kindchange.mjs.
--   * bp_products_change_kind(a): a = {id, kind, stock: 'zero'|'keep', back: 'zero'|'restore', xcfg, svc, approvalId}
--   * bp_products_change_kind_undo(a): a = {log_id}, within 7 days while the main product still has the new type
--   * new owner-only switch var_kind (shared/perms.json owner_bools): staff without it need a supervisor's / owner's PIN
--   * sales_rules.products.var_kind_chg (default on) turns the change off for everyone
-- No new table or column; stock moves use reason 'kind' with ref_id = the main product (the trigger sets products.stock).

create or replace function bp_products_change_kind(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare par products; k products; t text := coalesce(a->>'kind', ''); fr text; nk text; x jsonb := null; s jsonb := null;
  sm text := case when a->>'stock' = 'keep' then 'keep' else 'zero' end; bk text := case when a->>'back' = 'restore' then 'restore' else 'zero' end;
  undo_k jsonb := '[]'; n int := 0; z int := 0; held int := 0; st int; ns int; lid uuid; nx text; nsv text; p jsonb;
begin
  perform bp_need('products', 'edit');
  if coalesce(bp_sale_rules()->'products'->'var_kind_chg', 'true') = 'false'::jsonb then perform bp_raise('FORBIDDEN'); end if;
  if t not in ('stock', 'demand', 'credit', 'service') then perform bp_raise('INVALID_INPUT'); end if;
  select * into par from products where id = bp_uuid_or_null(a->>'id') and deleted_at is null for update;
  if par.id is null or coalesce(par.is_parent, 0) = 0 or par.parent_id is not null then perform bp_raise('NOT_FOUND'); end if;
  fr := case when par.kind in ('demand', 'credit', 'service') then par.kind else 'stock' end;
  if fr = t then perform bp_raise('INVALID_INPUT'); end if;
  -- the new type's own settings, checked like the product window
  if t in ('demand', 'credit') then
    if not coalesce((bp_ptypes_cfg()->>t)::boolean, true) then perform bp_raise('PTYPE_OFF'); end if;
    x := bp_ptypes_clean(t, a->'xcfg', par.id);
    for p in select value from jsonb_array_elements(coalesce(x->'parts', '[]')) loop
      if exists (select 1 from products where id = (p->>'id')::uuid and parent_id = par.id) then perform bp_raise('PART_INVALID'); end if;
    end loop;
  end if;
  if t = 'service' then
    if not (bp_svc_cfg()->>'on')::boolean then perform bp_raise('SERVICES_OFF'); end if;
    s := case when jsonb_typeof(a->'svc') = 'string' then (a->>'svc')::jsonb else a->'svc' end;
    if jsonb_typeof(s) is distinct from 'object' or coalesce(s->>'mode', '') not in ('fixed', 'open') then perform bp_raise('INVALID_INPUT'); end if;
    s := bp_svc_clean(s, 0, par.id);
    for p in select value from jsonb_array_elements(coalesce(s->'parts', '[]')) loop
      if exists (select 1 from products where id = (p->>'id')::uuid and parent_id = par.id) then perform bp_raise('SVC_PART_INVALID'); end if;
    end loop;
  end if;
  -- staff: the switch var_kind, else a supervisor's / the owner's PIN (approval kind 'repair')
  if bp_role() <> 'owner' then
    perform bp_sw_rep('{}'::text[], case when bp_lim_bool('var_kind') then '{}'::text[] else array['var_kind'] end, bp_uuid_or_null(a->>'approvalId'), par.id);
  end if;
  -- a sub product that is a linked part of another product (a blank SIM, a repair part) must stay a stock product
  if t <> 'stock' and exists (select 1 from products k2 join products o on o.deleted_at is null and o.id <> par.id and o.parent_id is distinct from par.id
       and ((o.svc is not null and position(k2.id::text in o.svc) > 0) or (o.xcfg is not null and position(k2.id::text in o.xcfg) > 0))
     where k2.parent_id = par.id and k2.deleted_at is null) then
    perform bp_raise('KIND_PART_IN_USE');
  end if;
  nk := case when t = 'stock' then null else t end;
  nx := case when x is not null then x::text end;
  nsv := case when s is not null then s::text end;
  update products set kind = nk, svc = nsv, xcfg = nx, updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = par.id;
  for k in select * from products where parent_id = par.id and deleted_at is null order by id for update loop
    st := coalesce(k.stock, 0);
    ns := st;
    if fr = 'stock' and t <> 'stock' then ns := case when sm = 'keep' then st else 0 end;
    elsif t = 'stock' and fr <> 'stock' then ns := case when bk = 'restore' then st else 0 end; end if;
    undo_k := undo_k || jsonb_build_object('id', k.id, 'kind', k.kind, 'svc', k.svc, 'xcfg', k.xcfg, 'track_stock', k.track_stock, 'stock', st);
    update products set kind = nk, svc = nsv, xcfg = nx, track_stock = case when t = 'stock' then 1 else 0 end,
      updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = k.id;
    if ns <> st then -- the stock moves trigger (bp_stock_from_moves) sets products.stock
      insert into stock_moves(id, product_id, change, reason, ref_id) values (gen_random_uuid(), k.id, ns - st, 'kind', par.id);
      z := z + greatest(0, st - ns);
    end if;
    held := held + greatest(0, st);
    n := n + 1;
  end loop;
  lid := bp_log('product.kind_change', 'edit', 'product', par.id::text, par.name,
    jsonb_strip_nulls(jsonb_build_object('from', fr, 'to', t, 'kids', n, 'stock_before', held, 'zeroed', z,
      'stock', case when fr = 'stock' then sm end, 'back', case when t = 'stock' then bk end))
    || jsonb_build_object('undo', jsonb_build_object('parent', jsonb_build_object('kind', par.kind, 'svc', par.svc, 'xcfg', par.xcfg), 'kids', undo_k)));
  return jsonb_build_object('log_id', lid, 'changed', n, 'zeroed', z);
end $$;

create or replace function bp_products_change_kind_undo(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l activity_log; u jsonb; it jsonb; par products; cur products; n int := 0; mv int;
begin
  perform bp_need('products', 'edit');
  select * into l from activity_log where id = bp_uuid_or_null(a->>'log_id') and action = 'product.kind_change';
  if l.id is null then perform bp_raise('NOT_FOUND'); end if;
  if l.at < now() - interval '7 days' then perform bp_raise('UNDO_EXPIRED'); end if;
  if exists (select 1 from activity_log x where x.action = 'product.kind_undo' and x.ref_id = l.id) then perform bp_raise('UNDO_DONE'); end if;
  if bp_role() <> 'owner' and l.actor_id is distinct from auth.uid() and not bp_lim_bool('var_kind') then perform bp_raise('FORBIDDEN'); end if;
  u := coalesce(l.details->'undo', '{}');
  select * into par from products where id = bp_uuid_or_null(l.entity_id) and deleted_at is null for update;
  if par.id is null or (case when par.kind in ('demand', 'credit', 'service') then par.kind else 'stock' end) <> l.details->>'to' then
    perform bp_raise('UNDO_CHANGED');
  end if;
  update products set kind = u->'parent'->>'kind', svc = u->'parent'->>'svc', xcfg = u->'parent'->>'xcfg',
    updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = par.id;
  for it in select * from jsonb_array_elements(coalesce(u->'kids', '[]')) loop
    select * into cur from products where id = bp_uuid_or_null(it->>'id') and parent_id = par.id and deleted_at is null for update;
    if cur.id is null then continue; end if;
    mv := coalesce((it->>'stock')::int, 0) - coalesce(cur.stock, 0);
    update products set kind = it->>'kind', svc = it->>'svc', xcfg = it->>'xcfg', track_stock = coalesce((it->>'track_stock')::int, 1),
      updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = cur.id;
    if mv <> 0 then insert into stock_moves(id, product_id, change, reason, ref_id) values (gen_random_uuid(), cur.id, mv, 'kind', par.id); end if;
    n := n + 1;
  end loop;
  perform bp_log('product.kind_undo', 'edit', 'product', par.id::text, par.name,
    jsonb_build_object('from', l.details->>'to', 'to', l.details->>'from', 'restored', n), 'info', l.id);
  return jsonb_build_object('restored', n);
end $$;

-- ============================================================================ permissions: var_kind (shared/perms.json owner_bools)
do $$ declare d text;
begin
  d := pg_get_functiondef('bp_perms_normalize(jsonb)'::regprocedure);
  if position('''var_kind''' in d) = 0 then
    d := replace(d, '''staff_pay'']', '''staff_pay'',''var_kind'']');
    if position('''var_kind''' in d) = 0 then raise exception 'bp_perms_normalize: the list was not found'; end if;
    execute d;
  end if;
end $$;

-- ============================================================================ grants
do $$ declare f text; begin
  foreach f in array array['bp_products_change_kind(jsonb)', 'bp_products_change_kind_undo(jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
`;export{e as default};
