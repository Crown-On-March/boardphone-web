const e=`-- 0131: Crown On March POS 3.18 — «💳 تصحيح طريقة الدفع» (pay-fix previews 1-4, approved 2026-12-21).
--   Sales › invoice › ✏ تعديل › the payment tab corrects how a sold invoice was really paid (the cashier pressed
--   cash, the customer paid by card...). The invoice number, items and total never change; no credit / debit note.
--   * sales.pay_fixed_at: when the payment was corrected. bp_sync_push now takes a sale's payment columns from a
--     device whose fix is newer (before 3.18 a sale's payment never changed after the insert); a PC pulls them the
--     same way (electron/sync.js PAY_FIX_COLS).
--   * bp_sales_payfix(a {sale_id, method cash|card|transfer|split, card_part, card {...}, reason_code, reason_text,
--     approvalId?, id?}): the web / phone screens' fix, the same rules as the PC (electron/payfix.js): the sale's live
--     sale_vaults rows reversed and the new split added (append-only rows), a sale_edits version, the activity log.
--   * Settings: sales_rules.payfix (shared/payfix.mjs).   * permission: pay_fix (also «تعديل فاتورة محفوظة» holders).
--   * sync: sales.pay_fixed_at, sync_rules 42.
-- Safe to run twice.

alter table sales add column if not exists pay_fixed_at timestamptz;

-- ============================================================================ the web's fix
create or replace function bp_sales_payfix(a jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r text := bp_require(array['owner','staff']); s sales; eid uuid := coalesce(bp_uuid_or_null(a->>'id'), gen_random_uuid());
  pf jsonb := coalesce(bp_sales_rules()->'payfix', '{}'); rules jsonb := bp_sales_rules();
  tom text := coalesce(a->>'method', ''); m text; cp bigint := 0; due bigint; frm text; card jsonb := null; ed sale_edits;
  appr uuid := bp_uuid_or_null(a->>'approvalId'); ap approvals; lim bigint; cash_before bigint; cash_after bigint; c jsonb; p jsonb;
  rw record; ver int; bef jsonb; aft jsonb; closed boolean; lbl text; sc boolean := bp_see_cost();
  ap_mode text := coalesce(pf->>'approval', 'req'); l4_mode text := coalesce(pf->>'last4', 'opt');
begin
  if not (bp_can('sales', 'edit') or bp_lim_bool('pay_fix')) then perform bp_raise('FORBIDDEN'); end if;
  if exists (select 1 from sale_edits where id = eid) then -- retry after a lost answer
    select * into ed from sale_edits where id = eid;
    return jsonb_build_object('sale', bp_sale_json(ed.sale_id, sc), 'edit', to_jsonb(ed) - 'sync_xid');
  end if;
  if coalesce((pf->>'on')::boolean, true) = false then perform bp_raise('PAYFIX_OFF'); end if;
  if coalesce(trim(a->>'reason_code'), '') = '' then perform bp_raise('REASON_REQUIRED'); end if;
  if tom not in ('cash','card','transfer','split') then perform bp_raise('INVALID_PAYMENT'); end if;
  select * into s from sales where id = bp_uuid_or_null(a->>'sale_id') and deleted_at is null for update;
  if s.id is null then perform bp_raise('NOT_FOUND'); end if;
  if s.status <> 'paid' then perform bp_raise('SALE_VOID'); end if;
  if s.card_terminal = 'recharge' then perform bp_raise('PAYFIX_RECHARGE'); end if;
  if s.payment_method = 'transfer' and coalesce(s.note, '') like 'تمارا%' then perform bp_raise('PAYFIX_TAMARA'); end if;
  if coalesce(pf->>'window', 'day') = 'edit' and bp_hours_since(s.sold_at) > coalesce((rules->>'edit_window_h')::numeric, 24) then
    perform bp_raise('EDIT_WINDOW_PASSED');
  end if;
  closed := bp_closed_day(left(s.sold_at, 10));
  if closed and (coalesce(pf->>'after_close', 'block') = 'block' or r <> 'owner') then perform bp_raise('DAY_CLOSED'); end if;
  due := greatest(0, s.total - coalesce(s.credit_applied, 0));
  frm := case when s.payment_method = 'cash' and coalesce(s.card_part, 0) > 0 then 'split' else s.payment_method end;
  if tom = 'split' then
    cp := coalesce(nullif(a->>'card_part', '')::bigint, 0);
    if not (cp > 0 and cp < due) then perform bp_raise('PAYFIX_SPLIT'); end if;
  end if;
  m := case when tom = 'split' then 'cash' else tom end;
  if frm = tom and tom not in ('card','split') then perform bp_raise('NO_CHANGES'); end if;
  if tom in ('card','split') then
    card := bp_card_clean(a->'card', false);
    if ap_mode = 'req' and card->>'approval' is null then perform bp_raise('CARD_APPROVAL_REQUIRED'); end if;
    if l4_mode = 'req' and card->>'last4' is null then perform bp_raise('INVALID_CARD'); end if;
    if ap_mode = 'hide' then card := card || '{"approval":null}'; end if;
    if l4_mode = 'hide' then card := card || '{"last4":null}'; end if;
    if frm = tom and (tom <> 'split' or cp = coalesce(s.card_part, 0)) and (card->>'terminal') is not distinct from s.card_terminal then
      perform bp_raise('NO_CHANGES');
    end if;
  end if;
  -- more than the owner's limit leaves the drawer: the owner approves (the refund approval of Edit invoice)
  cash_before := case frm when 'cash' then due when 'split' then due - s.card_part else 0 end;
  cash_after := case tom when 'cash' then due when 'split' then due - cp else 0 end;
  lim := coalesce(nullif(pf->>'owner_limit', '')::bigint, 0);
  if r <> 'owner' and lim > 0 and cash_before - cash_after > lim then
    lbl := s.device_code || '-' || s.invoice_no;
    if appr is null then
      return bp_need_approval('refund', cash_before - cash_after, lim, jsonb_build_object('label', lbl, 'payfix', true));
    end if;
    ap := bp_approval_use(appr, 'refund', cash_before - cash_after, eid);
  end if;
  bef := jsonb_strip_nulls(jsonb_build_object('as', frm, 'method', s.payment_method, 'card_part', nullif(s.card_part, 0),
           'last4', s.card_last4, 'approval', s.card_approval, 'terminal', s.card_terminal));
  -- 1) the money: the live vault rows reversed, the new split added (append-only, as the PC does)
  for rw in select vault_id, method, sum(amount)::bigint amt from sale_vaults where sale_id = s.id and deleted_at is null group by vault_id, method loop
    if rw.amt <> 0 then
      insert into sale_vaults(id, sale_id, vault_id, method, amount)
      values (bp_uuid5(s.id::text || ':' || rw.vault_id || ':' || rw.method || ':payfix:' || eid || ':undo'), s.id, rw.vault_id, rw.method, -rw.amt)
      on conflict (id) do nothing;
    end if;
  end loop;
  c := bp_vault_cfg();
  for p in select x from jsonb_array_elements(bp_vault_split(jsonb_build_object(
      'lines', coalesce((select jsonb_agg(jsonb_build_object('amount', i.line_total, 'vouchers', pr.category_id = bp_uuid5('default-category:Recharge cards')) order by i.created_at, i.id)
                         from sale_items i left join products pr on pr.id = i.product_id where i.sale_id = s.id and i.deleted_at is null), '[]'),
      'total', s.total, 'credit', s.credit_applied, 'method', m, 'card_part', cp,
      'device_id', bp_header_device(), 'user_id', s.created_by), c)) x loop
    if p->>'vault_id' is null or coalesce((p->>'amount')::bigint, 0) = 0 then continue; end if;
    if p->>'method' = 'cash' and (p->>'vault_id')::uuid = (c->>'main')::uuid then continue; end if;
    insert into sale_vaults(id, sale_id, vault_id, method, amount)
    values (bp_uuid5(s.id::text || ':' || (p->>'vault_id') || ':' || (p->>'method') || ':payfix:' || eid || ':new'), s.id, (p->>'vault_id')::uuid, p->>'method', (p->>'amount')::bigint)
    on conflict (id) do nothing;
  end loop;
  -- 2) the invoice's payment columns
  update sales set payment_method = m, card_part = cp,
         card_provider = card->>'provider', card_type = card->>'type', card_last4 = card->>'last4', card_approval = card->>'approval',
         card_rrn = card->>'rrn', card_terminal = card->>'terminal', card_entry = case when card is null then null else 'manual' end,
         cash_received = case when m = 'cash' and frm = 'cash' and cp = 0 then cash_received end,
         cash_change = case when m = 'cash' and frm = 'cash' and cp = 0 then cash_change end,
         pay_fixed_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond')
   where id = s.id returning * into s;
  aft := jsonb_strip_nulls(jsonb_build_object('as', tom, 'method', s.payment_method, 'card_part', nullif(s.card_part, 0),
           'last4', s.card_last4, 'approval', s.card_approval, 'terminal', s.card_terminal));
  -- 3) the history
  ver := coalesce((select max(version) from sale_edits where sale_id = s.id), 0) + 1;
  insert into sale_edits(id, sale_id, version, reason_code, reason_text, before, after, cn_id, dn_id, net, device_code, created_by, created_by_name)
  values (eid, s.id, ver, trim(a->>'reason_code'), nullif(trim(a->>'reason_text'), ''),
          jsonb_build_object('total', s.total, 'pay', bef), jsonb_build_object('total', s.total, 'pay', aft),
          null, null, 0, 'W', auth.uid(), (select display_name from profiles where user_id = auth.uid()))
  returning * into ed;
  perform bp_log('sale.payfix', 'edit', 'sale', s.id::text, s.device_code || '-' || s.invoice_no,
                 jsonb_strip_nulls(jsonb_build_object('version', ver, 'reason', ed.reason_code, 'reason_text', ed.reason_text, 'from', frm, 'to', tom,
                   'amount', due, 'card_part', nullif(cp, 0), 'approval', card->>'approval', 'seller', s.created_by)));
  return jsonb_build_object('sale', bp_sale_json(s.id, sc), 'edit', to_jsonb(ed) - 'sync_xid', 'cash_in', greatest(0, cash_after - cash_before));
end $$;
revoke all on function bp_sales_payfix(jsonb) from public, anon;
grant execute on function bp_sales_payfix(jsonb) to authenticated;

-- ============================================================================ permission: pay_fix
do $$ declare d text;
begin
  d := pg_get_functiondef('bp_perms_normalize(jsonb)'::regprocedure);
  if position('''pay_fix''' in d) = 0 then
    d := regexp_replace(d, '(''task_review''[^]]*)\\]', '\\1,''pay_fix'']');
    if position('''pay_fix''' in d) = 0 then raise exception 'bp_perms_normalize: the list was not found'; end if;
    execute d;
  end if;
end $$;

-- ============================================================================ sync: sales.pay_fixed_at, sync_rules 42
do $$ declare d text; seg text; seg2 text; i int; j int; n int;
  pf text := '(excluded.pay_fixed_at is not null and sales.status = ''''paid'''' and excluded.pay_fixed_at > coalesce(sales.pay_fixed_at, ''''-infinity''''::timestamptz))';
  col text;
begin
  -- the column travels with the sale
  d := pg_get_functiondef('bp_sync_cols(text)'::regprocedure);
  if position('''pay_fixed_at''' in d) = 0 then
    d := replace(d, '''price_mode'',''buyer_vat'']', '''price_mode'',''buyer_vat'',''pay_fixed_at'']');
    if position('''pay_fixed_at''' in d) = 0 then raise exception 'bp_sync_cols: the sales list was not found'; end if;
    execute d;
  end if;
  -- a newer fix overwrites the payment columns (the sales branch of bp_sync_push only)
  d := pg_get_functiondef('bp_sync_push(jsonb)'::regprocedure);
  if position('pay_fixed_at' in d) = 0 then
    i := position('elsif t = ''sales'' then' in d);
    j := position('elsif t = ''purchases'' then' in d);
    if i = 0 or j <= i then raise exception 'bp_sync_push: the sales branch was not found'; end if;
    seg := substr(d, i, j - i);
    seg2 := replace(seg, 'else sales.status end,',
      'else sales.status end, payment_method = case when ' || pf || ' then excluded.payment_method else sales.payment_method end,'
      || ' pay_fixed_at = case when ' || pf || ' then excluded.pay_fixed_at else sales.pay_fixed_at end,');
    foreach col in array array['card_provider','card_type','card_last4','card_approval','card_rrn','card_terminal','card_entry','cash_received','cash_change'] loop
      seg2 := replace(seg2, format('%s = coalesce(sales.%s, excluded.%s)', col, col, col),
                      format('%s = case when %s then excluded.%s else coalesce(sales.%s, excluded.%s) end', col, pf, col, col, col));
    end loop;
    seg2 := replace(seg2, 'card_part = case when sales.card_part = 0 then excluded.card_part else sales.card_part end',
                    'card_part = case when ' || pf || ' then excluded.card_part when sales.card_part = 0 then excluded.card_part else sales.card_part end');
    seg2 := replace(seg2, 'where (sales.status = ''''paid'''' and excluded.status = ''''void'''')',
                    'where (sales.status = ''''paid'''' and excluded.status = ''''void'''') or ' || pf);
    n := (length(seg2) - length(replace(seg2, 'pay_fixed_at > coalesce', ''))) / length('pay_fixed_at > coalesce');
    if n <> 13 then raise exception 'bp_sync_push: the sales branch changed (% of 13 places)', n; end if;
    execute replace(d, seg, seg2);
  end if;
  d := pg_get_functiondef('bp_me(jsonb)'::regprocedure);
  select coalesce(max((m[1])::int), 0) into n from regexp_matches(d, '''sync_rules'', ([0-9]+)', 'g') m;
  if n < 42 then
    d := regexp_replace(d, '''sync_rules'', [0-9]+', '''sync_rules'', 42');
    execute d;
  end if;
end $$;
`;export{e as default};
