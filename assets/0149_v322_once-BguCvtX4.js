const e=`-- 0149 (2026-12-27, durability): what a phone / the web sends twice is saved once.
-- The screen sends a sale; the cloud saves it, but the answer is lost on the way (weak signal, the screen locked). The
-- cashier sees an error and presses again: before, a second invoice / deposit / expense. Now the screen sends a key with
-- each of these actions and the same key for the same action pressed again: bp_once runs the action once, keeps its
-- answer, and gives that answer back to the second try (replayed: true). Two tries at the same moment: the second waits.
--   * an action that is refused (an error) keeps nothing: the key can be used again
--   * the action checks its own permissions as always; a key belongs to the user who sent it
--   * keys are kept 2 days. Older screens and the PCs' sync do not use it: nothing changes for them.
-- Re-runnable.
create table if not exists once_keys (
  key uuid primary key,
  user_id uuid not null,
  fn text not null,
  result jsonb,
  created_at timestamptz not null default now()
);
create index if not exists once_keys_created on once_keys(created_at);
alter table once_keys enable row level security;
revoke all on table once_keys from public, anon, authenticated;

create or replace function bp_once(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare k uuid := bp_uuid_or_null(a->>'key'); f text := a->>'fn'; p jsonb := coalesce(a->'a', '{}'::jsonb); o once_keys; res jsonb;
begin
  perform bp_require(array['owner', 'staff']);
  if k is null or f is null then perform bp_raise('INVALID_INPUT'); end if;
  insert into once_keys(key, user_id, fn) values (k, auth.uid(), f) on conflict (key) do nothing;
  if not found then
    o := (select x from once_keys x where x.key = k);
    if o.key is null or o.user_id is distinct from auth.uid() or o.fn <> f then perform bp_raise('INVALID_INPUT'); end if;
    return jsonb_build_object('r', o.result, 'replayed', true);
  end if;
  case f
    when 'bp_sales_create' then res := bp_sales_create(p);
    when 'bp_sales_recharge' then res := bp_sales_recharge(p);
    when 'bp_returns_create' then res := bp_returns_create(p);
    when 'bp_expenses_save' then res := bp_expenses_save(p);
    when 'bp_purchases_create' then res := bp_purchases_create(p);
    when 'bp_repairs_save' then res := bp_repairs_save(p);
    when 'bp_repairs_deposit' then res := bp_repairs_deposit(p);
    when 'bp_custorders_save' then res := bp_custorders_save(p);
    when 'bp_vaults_topup' then res := bp_vaults_topup(p);
    when 'bp_vaults_transfer' then res := bp_vaults_transfer(p);
    when 'bp_staffpay_pay' then res := bp_staffpay_pay(p);
    when 'bp_products_adjust_stock' then res := bp_products_adjust_stock(p);
    when 'bp_products_adjust_many' then res := bp_products_adjust_many(p);
    when 'bp_loyalty_adjust' then res := bp_loyalty_adjust(p);
    else perform bp_raise('INVALID_INPUT');
  end case;
  if jsonb_typeof(res) = 'object' and res ? 'bp_error' then
    delete from once_keys where key = k; -- refused with an answer: the next try runs again
  else
    update once_keys set result = res where key = k;
    delete from once_keys where created_at < now() - interval '2 days';
  end if;
  return jsonb_build_object('r', res, 'replayed', false);
end $$;
revoke all on function bp_once(jsonb) from public, anon;
grant execute on function bp_once(jsonb) to authenticated;
`;export{e as default};
