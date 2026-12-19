const e=`-- 3.16 (tax-off previews, approved 2026-12-20): no VAT while e-invoicing is off. Mirror of shared/tax.mjs and
-- electron/taxfix.js. Safe to run twice.
--  * bp_vat_rate(): 0 unless sales_rules.zatca.on is true; then settings.vat_rate as before (default 15). Every
--    sale, return, edit, service and customer order made in the cloud takes it, so they carry no VAT.
--  * bp_tax_zero_past (owner, web button «تصحيح الفواتير السابقة»): writes sales_rules.tax_zeroed_at = now.
--  * the order sales_rules.tax_zeroed_at, from the web or from a PC (it syncs), zeroes once the VAT stored on the
--    cloud's invoices, credit / debit notes and archive rows made up to that moment (trigger on settings). Each PC
--    zeroes its own copy after its next pull.

create or replace function bp_vat_rate() returns numeric language plpgsql stable security definer set search_path = public as $$
declare vr text; sr text; taxed boolean := false;
begin
  select value into sr from settings where key = 'sales_rules';
  begin
    taxed := coalesce((nullif(sr, '')::jsonb #>> '{zatca,on}')::boolean, false);
  exception when others then taxed := false;
  end;
  if not taxed then return 0; end if;
  select value into vr from settings where key = 'vat_rate';
  return case when not found then 15
              when coalesce(trim(vr), '') = '' then 0
              when trim(vr) ~ '^[0-9]+(\\.[0-9]+)?$' then trim(vr)::numeric
              else 15 end;
end $$;

-- zeroes the VAT of the rows made up to \`upto\`; returns the counts
create or replace function bp_tax_zero_upto(upto timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a int; b int; c int;
begin
  update sales set vat = 0, vat_rate = 0 where (vat <> 0 or vat_rate > 0) and created_at <= upto;
  get diagnostics a = row_count;
  update adjustments set vat = 0, vat_rate = 0 where (vat <> 0 or vat_rate > 0) and created_at <= upto;
  get diagnostics b = row_count;
  update sales_archive set vat = 0 where vat <> 0 and created_at <= upto;
  get diagnostics c = row_count;
  return jsonb_build_object('sales', a, 'notes', b, 'archive', c);
end $$;

create or replace function bp_tax_zero_on_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare nw jsonb; od jsonb; t_new text; t_old text;
begin
  if new.key <> 'sales_rules' then return new; end if;
  begin nw := nullif(new.value, '')::jsonb; exception when others then return new; end;
  if tg_op = 'UPDATE' then begin od := nullif(old.value, '')::jsonb; exception when others then od := null; end; end if;
  t_new := nw->>'tax_zeroed_at'; t_old := od->>'tax_zeroed_at';
  if t_new is null or t_new = '' or (t_old is not null and t_new <= t_old) then return new; end if;
  if coalesce((nw #>> '{zatca,on}')::boolean, false) then return new; end if;
  begin
    perform bp_tax_zero_upto(t_new::timestamptz);
  exception when others then null; -- a bad stamp changes nothing
  end;
  return new;
end $$;
drop trigger if exists settings_tax_zero on settings;
create trigger settings_tax_zero after insert or update of value on settings for each row execute function bp_tax_zero_on_rules();

-- the web's button (a PC writes the same rule through its settings save)
create or replace function bp_tax_zero_past(a jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare sr jsonb; cnt jsonb; at text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  if bp_role() <> 'owner' then perform bp_raise('FORBIDDEN'); end if;
  select coalesce(nullif(value, '')::jsonb, '{}') into sr from settings where key = 'sales_rules';
  sr := coalesce(sr, '{}');
  if coalesce((sr #>> '{zatca,on}')::boolean, false) then perform bp_raise('TAX_ON'); end if;
  cnt := jsonb_build_object(
    'sales', (select count(*) from sales where vat <> 0 or vat_rate > 0),
    'notes', (select count(*) from adjustments where vat <> 0 or vat_rate > 0),
    'archive', (select count(*) from sales_archive where vat <> 0));
  insert into settings(key, value, updated_at) values ('sales_rules', (sr || jsonb_build_object('tax_zeroed_at', at))::text, now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  perform bp_log('tax.zero_past', 'reset', 'settings', null, null, cnt, 'alert');
  return jsonb_build_object('ok', true, 'at', at) || cnt;
end $$;

-- how many rows still carry VAT (the button shows when there are some)
create or replace function bp_tax_pending(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if bp_role() <> 'owner' then perform bp_raise('FORBIDDEN'); end if;
  return jsonb_build_object(
    'sales', (select count(*) from sales where vat <> 0 or vat_rate > 0),
    'notes', (select count(*) from adjustments where vat <> 0 or vat_rate > 0),
    'archive', (select count(*) from sales_archive where vat <> 0));
end $$;

revoke all on function bp_tax_zero_upto(timestamptz) from public, anon, authenticated;
revoke all on function bp_tax_zero_on_rules() from public, anon, authenticated;
do $$ declare f text; begin
  foreach f in array array['bp_tax_zero_past(jsonb)', 'bp_tax_pending(jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
`;export{e as default};
