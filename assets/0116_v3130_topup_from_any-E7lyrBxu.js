const e=`-- 3.13 (Hussain 2026-12-19, Expenses › New expense › «شحن رصيد البطاقات»): a voucher balance can be topped up from ANY
-- other vault (the drawer, the bank, a wallet or another voucher balance); before, other credit balances were refused.
-- Only bp_vaults_topup changes (the same rule as electron/vaults.js topup). Safe to run twice.

create or replace function bp_vaults_topup(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $fn$
declare paid bigint; recv bigint; v vaults; f vaults; ref uuid := gen_random_uuid(); lbl text; rsn text := nullif(left(trim(coalesce(a->>'reason', '')), 200), '');
begin
  perform bp_require(array['owner','staff']);
  if not (bp_can('vaults', 'add') or bp_lim_bool('vault_transfer') or bp_lim_bool('bal_topup')) then perform bp_raise('FORBIDDEN'); end if;
  paid := coalesce(round(bp_num_or(nullif(a->>'paid', ''), 'INVALID_AMOUNT')), 0);
  recv := coalesce(round(bp_num_or(nullif(a->>'received', ''), 'INVALID_AMOUNT')), paid);
  if paid < 0 or recv <= 0 or paid > 100000000 or recv > 100000000 then perform bp_raise('INVALID_AMOUNT'); end if;
  v := bp_vault_get(a->>'vault_id');
  if v.kind <> 'credit' or not v.active then perform bp_raise('BAL_REQUIRED'); end if;
  if paid > 0 then
    f := bp_vault_get(coalesce(nullif(a->>'from', ''), bp_vault_cfg()->>'main'));
    if not f.active then perform bp_raise('VAULT_INACTIVE'); end if;
    if f.id = v.id then perform bp_raise('INVALID_INPUT'); end if; -- 3.13: any other vault, a voucher balance too
  end if;
  perform pg_advisory_xact_lock(hashtext('bp_vault_topup'));
  lbl := 'TP-' || lpad(((select count(distinct ref_id) from vault_moves where ref_label like 'TP-%') + 1)::text, 4, '0');
  if f.id is not null then
    perform bp_vault_move(null, f.id, -paid, 'transfer', ref, lbl, coalesce(rsn, '⬆ ' || v.name), null);
    perform bp_vault_move(null, v.id, paid, 'transfer', ref, lbl, coalesce(rsn, '← ' || f.name), null);
  end if;
  if recv <> paid then
    perform bp_vault_move(null, v.id, recv - paid, 'adjust', ref, lbl, case when recv > paid then 'عمولة الشحن' else 'رسوم الشحن' end, null);
  end if;
  perform bp_log('vault.transfer', 'vault', 'vault', v.id::text, lbl,
                 jsonb_build_object('topup', true, 'balance', v.name, 'from', f.name, 'paid', paid, 'received', recv, 'reason', rsn));
  return jsonb_build_object('ref_id', ref, 'label', lbl, 'balance', coalesce((bp_vault_balances(null)->>(v.id::text))::bigint, 0));
end $fn$;
`;export{e as default};
