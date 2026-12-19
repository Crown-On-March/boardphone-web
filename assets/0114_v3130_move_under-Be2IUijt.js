const e=`-- 2026-12-18 (move-under previews 1-3, approved): «نقل تحت منتج» can move a sub product from one main product to another,
-- and a main product the move leaves empty can be hidden (a.empty = 'delete'). Undo puts every product back where it was
-- (standalone, or under its old main product with its old options) and brings an emptied main product back.
-- Same rules as electron/products200.js moveUnder / moveUndo. No new table, column or setting check
-- (the new sales_rules.products.mu_* keys are read by the screens only).

create or replace function bp_products_move_under(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare pa jsonb := coalesce(a->'parent', '{}'); par products; pid uuid; created text := null; it jsonb; p products; at text; ak text;
  keys_ text[]; ord text[]; nm text; k text; undo jsonb := '[]'; lid uuid; n int := 0; froms uuid[] := '{}'; f uuid; mn text;
  emptied jsonb := '[]'; gone jsonb := '[]'; del boolean := coalesce(a->>'empty', '') = 'delete';
begin
  perform bp_need('products', 'edit');
  if jsonb_typeof(a->'items') <> 'array' or jsonb_array_length(a->'items') not between 1 and 100 then perform bp_raise('INVALID_INPUT'); end if;
  select array_agg(x) into ord from jsonb_array_elements_text(case when jsonb_typeof(a->'order') = 'array' then a->'order' else '[]' end) x;
  pid := bp_uuid_or_null(pa->>'id');
  if pid is not null then
    select * into par from products where id = pid and deleted_at is null for update;
    if par.id is null or par.parent_id is not null then perform bp_raise('NOT_FOUND'); end if;
    if par.is_parent = 0 then
      if (par.track_stock = 1 and coalesce(par.stock, 0) <> 0) or exists (select 1 from sale_items where product_id = pid) then perform bp_raise('PARENT_HAS_STOCK'); end if;
      update products set is_parent = 1, barcode = null, track_stock = 0, stock = 0, updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = pid;
      created := 'converted';
    end if;
  else
    if trim(coalesce(pa->>'name', '')) = '' then perform bp_raise('NAME_REQUIRED'); end if;
    perform bp_need('products', 'add');
    pid := gen_random_uuid();
    insert into products(id, name, category_id, barcode, price, cost, track_stock, stock, low_stock, active, is_parent)
    values (pid, trim(pa->>'name'), nullif(pa->>'category_id', '')::uuid, null, 0, 0, 0, 0, 0, 1, 1);
    created := 'new';
  end if;
  select * into par from products where id = pid;
  select coalesce(array_agg((select string_agg(e.key || '=' || (e.value #>> '{}'), '|' order by e.key) from jsonb_each(x.attrs::jsonb) e)), '{}')
    into keys_ from products x where x.parent_id = pid and x.deleted_at is null and x.attrs is not null;
  for it in select * from jsonb_array_elements(a->'items') loop
    select * into p from products where id = bp_uuid_or_null(it->>'id') and deleted_at is null for update;
    if p.id is null or p.is_parent = 1 or p.id = pid or p.parent_id = pid then perform bp_raise('NOT_FOUND'); end if;
    at := case when jsonb_typeof(it->'attrs') = 'object' then (it->'attrs')::text else it->>'attrs' end;
    if at is null or not bp_attrs_ok(at) then perform bp_raise('INVALID_INPUT'); end if;
    ak := (select string_agg(e.key || '=' || (e.value #>> '{}'), '|' order by e.key) from jsonb_each(at::jsonb) e);
    if ak = any (keys_) then perform bp_raise('VARIANT_DUP'); end if;
    keys_ := keys_ || ak;
    nm := trim(par.name);
    foreach k in array coalesce(ord, '{}'::text[]) || array(select key from jsonb_object_keys(at::jsonb) key where not (key = any (coalesce(ord, '{}'::text[])))) loop
      if at::jsonb ? k then nm := nm || ' ' || trim(at::jsonb->>k); end if;
    end loop;
    if coalesce((a->>'keep_names')::boolean, false) then nm := p.name; end if;
    update products set parent_id = pid, attrs = at, name = nm,
      category_id = case when coalesce((a->>'move_category')::boolean, false) then par.category_id else category_id end,
      updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = p.id;
    undo := undo || jsonb_build_object('id', p.id, 'name', p.name, 'category_id', p.category_id, 'parent_id', p.parent_id,
      'attrs', case when p.parent_id is not null then p.attrs end);
    if p.parent_id is not null and not (p.parent_id = any (froms)) then froms := froms || p.parent_id; end if;
    n := n + 1;
  end loop;
  foreach f in array froms loop
    if exists (select 1 from products where parent_id = f and deleted_at is null) then continue; end if;
    select name into mn from products where id = f and deleted_at is null;
    if mn is null then continue; end if;
    if del then
      perform bp_need('products', 'delete');
      update products set deleted_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = f;
      gone := gone || to_jsonb(f::text);
    end if;
    emptied := emptied || jsonb_build_object('id', f, 'name', mn, 'deleted', del);
  end loop;
  lid := bp_log('product.move_under', 'edit', 'product', pid::text, par.name,
    jsonb_build_object('moved', n, 'created', created is not null, 'undo', jsonb_build_object('items', undo, 'created', created, 'emptied', gone)));
  return jsonb_build_object('parent_id', pid, 'moved', n, 'log_id', lid, 'emptied', emptied);
end $$;

create or replace function bp_products_move_undo(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l activity_log; u jsonb; it jsonb; n int := 0; pid uuid; back uuid; g text;
begin
  perform bp_need('products', 'edit');
  select * into l from activity_log where id = bp_uuid_or_null(a->>'log_id') and action = 'product.move_under';
  if l.id is null then perform bp_raise('NOT_FOUND'); end if;
  if l.at < now() - interval '7 days' then perform bp_raise('UNDO_EXPIRED'); end if;
  if exists (select 1 from activity_log x where x.action = 'product.move_undo' and x.ref_id = l.id) then perform bp_raise('UNDO_DONE'); end if;
  u := l.details->'undo'; pid := l.entity_id::uuid;
  for g in select * from jsonb_array_elements_text(coalesce(u->'emptied', '[]')) loop
    update products set deleted_at = null, updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = g::uuid;
  end loop;
  for it in select * from jsonb_array_elements(coalesce(u->'items', '[]')) loop
    back := bp_uuid_or_null(it->>'parent_id');
    if back is not null and not exists (select 1 from products where id = back and deleted_at is null) then back := null; end if;
    update products set parent_id = back, attrs = case when back is not null then it->>'attrs' end, name = it->>'name',
      category_id = nullif(it->>'category_id', '')::uuid, updated_at = greatest(now(), updated_at + interval '1 millisecond')
     where id = (it->>'id')::uuid and parent_id = pid and deleted_at is null;
    if found then n := n + 1; end if;
  end loop;
  if not exists (select 1 from products where parent_id = pid and deleted_at is null) then
    if u->>'created' = 'converted' then
      update products set is_parent = 0, track_stock = 1, updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = pid;
    elsif u->>'created' = 'new' then
      update products set deleted_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = pid;
    end if;
  end if;
  perform bp_log('product.move_undo', 'edit', 'product', pid::text, l.entity_label, jsonb_build_object('restored', n), 'info', l.id);
  return jsonb_build_object('restored', n);
end $$;
`;export{e as default};
