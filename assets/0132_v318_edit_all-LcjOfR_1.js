const e=`-- 0132: Crown On March POS 3.18 — edit every detail of a sold invoice (edit-all previews 5-9, approved 2026-12-21).
--   Sales › invoice › ✏ تعديل: الأصناف / العميل / الدفع / تفاصيل الفاتورة / مراجعة وحفظ (shared/editall.mjs).
--   * money (qty, price, items, line discount, an extra invoice discount spread over the prices, retail <-> wholesale)
--     still goes through bp_sales_edit (credit / debit notes); it now takes three transaction-local switches set only
--     by bp_sales_edit_all: bp.edit_price_ok (the prices were checked there), bp.edit_owner_limit (a difference above it
--     needs the owner), bp.edit_meta (details only: no NO_CHANGES).
--   * the other details are corrected on the invoice itself: sales.customer_phone / buyer_vat / price_mode /
--     created_by / sold_at (same day) / note / branch_id, sale_items.line_note / svc_tech; sales.items_meta
--     ({itemId: {n, t}}) and sales.edited_at carry them between devices (the newer edit wins, bp_sync_push).
--   * bp_sales_edit_all(a): the web / phone save, the same rules as the PC (electron/editall.js).
--   * sync: sales.edited_at / items_meta, sync_rules 43.
-- Run after 0131_v318_pay_fix.sql. Safe to run twice.

alter table sales add column if not exists edited_at timestamptz;
alter table sales add column if not exists items_meta jsonb;

-- ============================================================================ bp_sales_edit: the three switches
do $$ declare d text; d0 text;
begin
  d := pg_get_functiondef('bp_sales_edit(jsonb)'::regprocedure);
  d0 := d;
  if position('bp.edit_price_ok' in d) = 0 then
    d := replace(d, 'can_price boolean := r = ''owner'' or bp_lim_bool(''edit_price'');',
                    'can_price boolean := r = ''owner'' or bp_lim_bool(''edit_price'') or current_setting(''bp.edit_price_ok'', true) = ''1'';');
    d := replace(d, 'and name_a is not distinct from name_b then perform bp_raise(''NO_CHANGES'');',
                    'and name_a is not distinct from name_b and current_setting(''bp.edit_meta'', true) is distinct from ''1'' then perform bp_raise(''NO_CHANGES'');');
    d := replace(d, 'if r <> ''owner'' and net < 0 and -net > bp_lim_int(''refund_limit'') then',
                    'if r <> ''owner'' and ((net < 0 and -net > bp_lim_int(''refund_limit''))'
                    || ' or (coalesce(nullif(current_setting(''bp.edit_owner_limit'', true), '''')::bigint, 0) > 0'
                    || ' and abs(net) > nullif(current_setting(''bp.edit_owner_limit'', true), '''')::bigint)) then');
    d := replace(d, 'return bp_need_approval(''refund'', -net, bp_lim_int(''refund_limit''),',
                    'return bp_need_approval(''refund'', abs(net), bp_lim_int(''refund_limit''),');
    d := replace(d, 'ap := bp_approval_use(appr, ''refund'', -net, eid);', 'ap := bp_approval_use(appr, ''refund'', abs(net), eid);');
    if (length(d) - length(replace(d, 'current_setting(''bp.edit_', ''))) / length('current_setting(''bp.edit_') <> 4
       or position('abs(net), eid' in d) = 0 or position('''refund'', abs(net), bp_lim_int' in d) = 0 then
      raise exception 'bp_sales_edit: the function changed, the edit-all switches were not placed';
    end if;
    execute d;
  end if;
end $$;

-- ============================================================================ the web's save
create or replace function bp_sales_edit_all(a jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r text := bp_need('sales', 'edit'); s sales; eid uuid := coalesce(bp_uuid_or_null(a->>'id'), gen_random_uuid());
  ea jsonb := coalesce(bp_sales_rules()->'edit_all', '{}'); fl jsonb := coalesce(ea->'fields', '{}');
  owner boolean := r = 'owner'; sup boolean := bp_perf_sup(); sc boolean := bp_see_cost();
  items jsonb := case when jsonb_typeof(a->'items') = 'array' then a->'items' else null end;
  meta jsonb := case when jsonb_typeof(a->'meta') = 'object' then a->'meta' else '{}' end;
  lines jsonb; l jsonb; inp jsonb; si sale_items; pr products; q int; p bigint; p0 bigint; lst bigint; maxp numeric;
  money boolean := false; fields text[] := '{}'; mb jsonb := '{}'; ma jsonb := '{}'; imb jsonb := '[]'; ima jsonb := '[]';
  im jsonb; cur jsonb; v text; br_from uuid; br_to uuid; res jsonb; ed sale_edits; t timestamptz := now(); nn text; nt text; mode text;
  mode_changed boolean := false; k text; ln jsonb;
begin
  if exists (select 1 from sale_edits where id = eid) then return bp_sales_edit(jsonb_build_object('id', eid)); end if;
  select * into s from sales where id = bp_uuid_or_null(a->>'sale_id') and deleted_at is null for update;
  if s.id is null then perform bp_raise('NOT_FOUND'); end if;
  if s.status <> 'paid' then perform bp_raise('SALE_VOID'); end if;
  if bp_closed_day(left(s.sold_at, 10)) and (coalesce(ea->>'after_close', 'owner') = 'block' or not owner) then perform bp_raise('DAY_CLOSED'); end if;
  maxp := coalesce(nullif(bp_lim_int('max_discount_pct'), 0), 0);
  mode := case when meta ? 'price_mode' then case when meta->>'price_mode' = 'wholesale' then 'wholesale' else null end end;
  mode_changed := meta ? 'price_mode' and mode is distinct from (case when s.price_mode = 'wholesale' then 'wholesale' end);
  lines := coalesce((select jsonb_agg(x) from jsonb_array_elements(bp_sale_lines(s.id)) x where (x->>'remaining_qty')::int > 0), '[]');
  if items is not null then
    for inp in select value from jsonb_array_elements(items) loop
      if coalesce(inp->>'ref_item_id', '') = '' then
        money := true;
        if not bp_ea_may(fl, 'items', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
        continue;
      end if;
      l := (select x from jsonb_array_elements(lines) x where x->>'ref_item_id' = inp->>'ref_item_id' limit 1);
      if l is null then perform bp_raise('NOT_FOUND'); end if;
      q := round(bp_num_or(inp->>'qty', 'INVALID_QTY'));
      p0 := (l->>'price')::bigint;
      p := coalesce(round(bp_num_or(inp->>'price', 'INVALID_PRICE')), p0);
      if q <> (l->>'remaining_qty')::int then
        money := true;
        if not bp_ea_may(fl, 'items', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
      end if;
      if p <> p0 then
        money := true;
        select * into si from sale_items where id = (inp->>'ref_item_id')::uuid;
        select * into pr from products where id = bp_uuid_or_null(l->>'product_id');
        lst := coalesce(si.list_price, p0);
        if not ((mode_changed and bp_ea_may(fl, 'price_mode', owner, sup) and pr.id is not null
                 and (p = pr.price or (pr.wholesale is not null and p = pr.wholesale)))
             or (p < p0 and bp_ea_may(fl, 'discount', owner, sup) and (owner or (maxp > 0 and p >= ceil(lst * (100 - maxp) / 100))))
             or (bp_ea_may(fl, 'items', owner, sup) and (owner or bp_lim_bool('edit_price')))) then
          perform bp_raise('FORBIDDEN');
        end if;
      end if;
      -- the line's note / technician (the invoice's own lines)
      if (inp ? 'line_note' or inp ? 'svc_tech') then
        select * into si from sale_items where id = bp_uuid_or_null(inp->>'ref_item_id') and sale_id = s.id;
        if si.id is not null then
          nn := case when inp ? 'line_note' then left(nullif(trim(inp->>'line_note'), ''), 300) else si.line_note end;
          nt := case when inp ? 'svc_tech' then left(nullif(trim(inp->>'svc_tech'), ''), 60) else si.svc_tech end;
          if nn is distinct from si.line_note or nt is distinct from si.svc_tech then
            if not bp_ea_may(fl, 'line_note', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
            imb := imb || jsonb_build_object('id', si.id, 'name', si.name, 'line_note', si.line_note, 'svc_tech', si.svc_tech);
            ima := ima || jsonb_build_object('id', si.id, 'name', si.name, 'line_note', nn, 'svc_tech', nt);
          end if;
        end if;
      end if;
    end loop;
    if exists (select 1 from jsonb_array_elements(lines) x where not exists (
        select 1 from jsonb_array_elements(items) y where y->>'ref_item_id' = x->>'ref_item_id')) then
      money := true;
      if not bp_ea_may(fl, 'items', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
    end if;
  end if;
  if money then fields := array_append(fields, 'items'); end if;
  cur := bp_sale_current(s.id);
  if a ? 'customer_name' and nullif(trim(a->>'customer_name'), '') is distinct from cur->>'customer_name' then
    if not bp_ea_may(fl, 'customer', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
    fields := array_append(fields, 'customer');
  end if;
  -- the details on the invoice itself
  if meta ? 'customer_phone' then
    v := left(nullif(regexp_replace(coalesce(meta->>'customer_phone', ''), '[^0-9+]', '', 'g'), ''), 20);
    if v is distinct from s.customer_phone then
      if not bp_ea_may(fl, 'customer', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
      mb := mb || jsonb_build_object('customer_phone', s.customer_phone); ma := ma || jsonb_build_object('customer_phone', v); fields := array_append(fields, 'customer');
    end if;
  end if;
  if meta ? 'buyer_vat' then
    v := nullif(regexp_replace(coalesce(meta->>'buyer_vat', ''), '\\D', '', 'g'), '');
    if v is not null and length(v) <> 15 then perform bp_raise('INVALID_VAT_NO'); end if;
    if v is distinct from s.buyer_vat then
      if not bp_ea_may(fl, 'customer', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
      mb := mb || jsonb_build_object('buyer_vat', s.buyer_vat); ma := ma || jsonb_build_object('buyer_vat', v); fields := array_append(fields, 'customer');
    end if;
  end if;
  if mode_changed then
    if not bp_ea_may(fl, 'price_mode', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
    mb := mb || jsonb_build_object('price_mode', s.price_mode); ma := ma || jsonb_build_object('price_mode', mode); fields := array_append(fields, 'price_mode');
  end if;
  if meta ? 'seller' and bp_uuid_or_null(meta->>'seller') is distinct from s.created_by then
    if not bp_ea_may(fl, 'seller', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
    if bp_uuid_or_null(meta->>'seller') is not null and not exists (select 1 from staff_access where id = bp_uuid_or_null(meta->>'seller')
        and role in ('owner','staff') and deleted_at is null) then perform bp_raise('NOT_FOUND'); end if;
    mb := mb || jsonb_build_object('created_by', s.created_by); ma := ma || jsonb_build_object('created_by', bp_uuid_or_null(meta->>'seller')); fields := array_append(fields, 'seller');
  end if;
  if meta ? 'sold_at' then
    v := left(replace(coalesce(meta->>'sold_at', ''), 'T', ' '), 16);
    if v <> left(s.sold_at, 16) then
      if left(v, 10) <> left(s.sold_at, 10) or v !~ '^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}$' then perform bp_raise('EDIT_SAME_DAY'); end if;
      if not bp_ea_may(fl, 'sold_at', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
      v := v || ':' || coalesce(nullif(substr(s.sold_at, 18, 2), ''), '00');
      mb := mb || jsonb_build_object('sold_at', s.sold_at); ma := ma || jsonb_build_object('sold_at', v); fields := array_append(fields, 'sold_at');
    end if;
  end if;
  if meta ? 'note' and left(nullif(trim(meta->>'note'), ''), 500) is distinct from s.note then
    if not bp_ea_may(fl, 'note', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
    mb := mb || jsonb_build_object('note', s.note); ma := ma || jsonb_build_object('note', left(nullif(trim(meta->>'note'), ''), 500)); fields := array_append(fields, 'note');
  end if;
  if meta ? 'branch_id' and bp_uuid_or_null(meta->>'branch_id') is not null then
    br_from := bp_br_eff(s.branch_id); br_to := bp_uuid_or_null(meta->>'branch_id');
    if br_to <> br_from then
      if not exists (select 1 from branches where id = br_to and deleted_at is null) then perform bp_raise('NOT_FOUND'); end if;
      if not bp_ea_may(fl, 'branch', owner, sup) then perform bp_raise('FORBIDDEN'); end if;
      mb := mb || jsonb_build_object('branch_id', br_from); ma := ma || jsonb_build_object('branch_id', br_to); fields := array_append(fields, 'branch');
    else br_to := null;
    end if;
  end if;
  if jsonb_array_length(ima) > 0 then fields := array_append(fields, 'line_note'); mb := mb || jsonb_build_object('items', imb); ma := ma || jsonb_build_object('items', ima); end if;
  select coalesce(array_agg(distinct f), '{}') into fields from unnest(fields) f;
  if cardinality(fields) = 0 then perform bp_raise('NO_CHANGES'); end if;
  if coalesce(trim(a->>'reason_code'), '') = '' then perform bp_raise('REASON_REQUIRED'); end if;

  -- money + the version (bp_sales_edit), then the details in the same transaction
  perform set_config('bp.edit_price_ok', '1', true);
  perform set_config('bp.edit_meta', '1', true);
  perform set_config('bp.edit_owner_limit', coalesce(nullif(ea->>'owner_limit', ''), '0'), true);
  res := bp_sales_edit(jsonb_strip_nulls(jsonb_build_object('id', eid, 'sale_id', s.id, 'reason_code', a->'reason_code', 'reason_text', a->'reason_text',
    'method', a->'method', 'card', a->'card', 'approvalId', a->'approvalId',
    'customer_name', case when a ? 'customer_name' then coalesce(a->'customer_name', '""') end,
    'items', coalesce((select jsonb_agg(case when coalesce(x->>'ref_item_id', '') <> '' then jsonb_strip_nulls(jsonb_build_object('ref_item_id', x->'ref_item_id',
               'qty', x->'qty', 'price', x->'price', 'restock', x->'restock')) else x end) from jsonb_array_elements(items) x),
             (select jsonb_agg(jsonb_build_object('ref_item_id', x->'ref_item_id', 'qty', x->'remaining_qty', 'price', x->'price')) from jsonb_array_elements(lines) x), '[]'))));
  perform set_config('bp.edit_price_ok', '', true);
  perform set_config('bp.edit_meta', '', true);
  perform set_config('bp.edit_owner_limit', '', true);
  if not (res ? 'edit') then return res; end if; -- the owner's approval is needed first
  if ma = '{}'::jsonb then -- every edit marks the invoice (the owner's alert, the newer edit wins on sync)
    update sales set edited_at = t, updated_at = greatest(t, updated_at + interval '1 millisecond') where id = s.id;
  else
    im := coalesce(s.items_meta, '{}');
    for ln in select value from jsonb_array_elements(ima) loop
      update sale_items set line_note = ln->>'line_note', svc_tech = ln->>'svc_tech', updated_at = greatest(t, updated_at + interval '1 millisecond')
       where id = (ln->>'id')::uuid;
      im := im || jsonb_build_object(ln->>'id', jsonb_strip_nulls(jsonb_build_object('n', ln->>'line_note', 't', ln->>'svc_tech')));
    end loop;
    update sales set
      customer_phone = case when ma ? 'customer_phone' then ma->>'customer_phone' else customer_phone end,
      buyer_vat = case when ma ? 'buyer_vat' then ma->>'buyer_vat' else buyer_vat end,
      price_mode = case when ma ? 'price_mode' then ma->>'price_mode' else price_mode end,
      created_by = case when ma ? 'created_by' then (ma->>'created_by')::uuid else created_by end,
      sold_at = case when ma ? 'sold_at' then ma->>'sold_at' else sold_at end,
      note = case when ma ? 'note' then ma->>'note' else note end,
      branch_id = case when br_to is not null then br_to else branch_id end,
      items_meta = case when im = '{}'::jsonb then null else im end,
      edited_at = t, updated_at = greatest(t, updated_at + interval '1 millisecond')
     where id = s.id;
    -- a new branch: the pieces leave its stock and come back to the old one (fixed ids, as the PC)
    if br_to is not null then
      for l in select x from jsonb_array_elements(lines) x loop
        if nullif(l->>'product_id', '') is null or not coalesce((l->>'track_stock')::boolean, false) then continue; end if;
        insert into stock_moves(id, product_id, change, reason, ref_id, branch_id)
        values (bp_uuid5(s.id::text || ':' || (l->>'ref_item_id') || ':branch:' || eid || ':back'), (l->>'product_id')::uuid, (l->>'remaining_qty')::int, 'sale_branch', s.id, br_from),
               (bp_uuid5(s.id::text || ':' || (l->>'ref_item_id') || ':branch:' || eid || ':out'), (l->>'product_id')::uuid, -(l->>'remaining_qty')::int, 'sale_branch', s.id, br_to)
        on conflict (id) do nothing;
      end loop;
    end if;
  end if;
  update sale_edits set before = before || jsonb_build_object('meta', mb), after = after || jsonb_build_object('meta', ma, 'fields', to_jsonb(fields))
   where id = eid returning * into ed;
  return res || jsonb_build_object('sale', bp_sale_json(s.id, sc), 'edit', to_jsonb(ed) - 'sync_xid');
end $$;

-- may this person edit the field? (shared/editall.mjs mayEditField; defaults: branch off, who per field)
create or replace function bp_ea_may(fl jsonb, f text, owner boolean, sup boolean) returns boolean language plpgsql immutable as $$
declare on_ boolean; who text;
begin
  on_ := coalesce((fl->f->>'on')::boolean, f <> 'branch');
  who := coalesce(fl->f->>'who', case f when 'items' then 'super' when 'discount' then 'super' when 'price_mode' then 'owner'
                                        when 'seller' then 'owner' when 'sold_at' then 'owner' when 'branch' then 'owner' else 'all' end);
  if not on_ then return false; end if;
  if owner then return true; end if;
  return case who when 'owner' then false when 'super' then sup else true end;
end $$;

revoke all on function bp_sales_edit_all(jsonb) from public, anon;
grant execute on function bp_sales_edit_all(jsonb) to authenticated;

-- ============================================================================ sync: sales.edited_at / items_meta, sync_rules 43
do $$ declare d text; seg text; seg2 text; i int; j int; n int;
  ea text := '(excluded.edited_at is not null and excluded.edited_at > coalesce(sales.edited_at, ''''-infinity''''::timestamptz))';
  col text; sets text := '';
begin
  d := pg_get_functiondef('bp_sync_cols(text)'::regprocedure);
  if position('''edited_at''' in d) = 0 then
    d := replace(d, '''pay_fixed_at'']', '''pay_fixed_at'',''edited_at'',''items_meta'']');
    if position('''edited_at''' in d) = 0 then raise exception 'bp_sync_cols: the sales list was not found (run 0131 first)'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_sync_push(jsonb)'::regprocedure);
  if position('edited_at' in d) = 0 then
    i := position('elsif t = ''sales'' then' in d);
    j := position('elsif t = ''purchases'' then' in d);
    if i = 0 or j <= i then raise exception 'bp_sync_push: the sales branch was not found'; end if;
    seg := substr(d, i, j - i);
    foreach col in array array['customer_phone','buyer_vat','price_mode','created_by','sold_at','note','branch_id','items_meta','edited_at'] loop
      sets := sets || format('%s = case when %s then excluded.%s else sales.%s end, ', col, ea, col, col);
    end loop;
    if position('updated_at = greatest(sales.updated_at, excluded.updated_at)' in seg) = 0
       or position('or (sales.card_part = 0 and excluded.card_part > 0)' in seg) = 0 then
      raise exception 'bp_sync_push: the sales branch changed';
    end if;
    seg2 := replace(seg, 'updated_at = greatest(sales.updated_at, excluded.updated_at)', sets || 'updated_at = greatest(sales.updated_at, excluded.updated_at)');
    seg2 := replace(seg2, 'or (sales.card_part = 0 and excluded.card_part > 0)', 'or (sales.card_part = 0 and excluded.card_part > 0) or ' || ea);
    -- the lines' corrected note / technician come with the sale that carries them (sale_items are append-only)
    seg2 := seg2 || 'if jsonb_typeof(r->''items_meta'') = ''object'' and exists (select 1 from sales x where x.id = (r->>''id'')::uuid and x.edited_at = (r->>''edited_at'')::timestamptz) then
          update sale_items si set line_note = m.value->>''n'', svc_tech = m.value->>''t''
            from jsonb_each(r->''items_meta'') m where si.id = bp_uuid_or_null(m.key) and si.sale_id = (r->>''id'')::uuid;
        end if;
      ';
    execute replace(d, seg, seg2);
  end if;
  d := pg_get_functiondef('bp_me(jsonb)'::regprocedure);
  select coalesce(max((m[1])::int), 0) into n from regexp_matches(d, '''sync_rules'', ([0-9]+)', 'g') m;
  if n < 43 then
    d := regexp_replace(d, '''sync_rules'', [0-9]+', '''sync_rules'', 43');
    execute d;
  end if;
end $$;
`;export{e as default};
