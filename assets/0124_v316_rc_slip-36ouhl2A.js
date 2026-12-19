const e=`-- 2026-12-20 the recharge device's slip scanned on the Sale screen (recharge-device-link previews S1-S5, approved).
-- Same rules as shared/rcslip.mjs and electron/repo.js (createSale rcSerial + rcSerialFind):
--   * bp_sales_rc_serial(a {serial}) -> {sale_id, label, sold_at} of the sale a card's serial was already recorded in
--     (its voucher line keeps «📟 serial» as its note), or null. The Sale screen asks before adding the card.
--   * bp_sales_rc_slip(a {sale_id, lines: [{product_id, serial}]}): called by the web / phone screen right after
--     bp_sales_create (like bp_sales_recharge). The caller's own fresh sale (10 min): each «من رصيد» line of that
--     product gets «📟 serial» as its note (whatever Settings › Sale notes say; a note it already has stays after it).
--     A serial already recorded in another sale is refused (RC_SLIP_DUP) when sales_rules.cart.rc_dedupe is on.
-- No new table, no sync change (sale_items.line_note already syncs, 0061). Run after 0120. Safe to run twice.

create or replace function bp_rc_serial_clean(v text) returns text language sql immutable set search_path = public as $$
  select case when regexp_replace(coalesce(v, ''), '[\\s-]', '', 'g') ~ '^[A-Za-z0-9]{6,40}$'
              then regexp_replace(coalesce(v, ''), '[\\s-]', '', 'g') end
$$;

create or replace function bp_sales_rc_serial(a jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare ser text := bp_rc_serial_clean(a->>'serial'); s record;
begin
  perform bp_require(array['owner','staff']);
  perform bp_need('pos', 'add');
  if ser is null then perform bp_raise('INVALID_INPUT'); end if;
  select x.id, x.device_code, x.invoice_no, x.sold_at into s
    from sale_items i join sales x on x.id = i.sale_id
   where i.deleted_at is null and x.deleted_at is null and (i.line_note = '📟 ' || ser or i.line_note like '📟 ' || ser || ' · %')
   order by x.sold_at limit 1;
  if s.id is null then return 'null'::jsonb; end if;
  return jsonb_build_object('sale_id', s.id, 'label', coalesce(s.device_code, 'A') || '-' || s.invoice_no, 'sold_at', s.sold_at);
end $$;
revoke all on function bp_sales_rc_serial(jsonb) from public, anon;
grant execute on function bp_sales_rc_serial(jsonb) to authenticated;

create or replace function bp_sales_rc_slip(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  sid uuid := bp_uuid_or_null(a->>'sale_id');
  cv jsonb := coalesce(bp_sale_rules()->'cart', '{}');
  dedupe boolean := coalesce(cv->'rc_dedupe', 'true') <> 'false'::jsonb;
  s sales; x jsonb; ser text; pid uuid; li record; done int := 0;
begin
  perform bp_require(array['owner','staff']);
  perform bp_need('pos', 'add');
  if sid is null or coalesce(jsonb_typeof(a->'lines'), '') <> 'array' then perform bp_raise('INVALID_INPUT'); end if;
  select * into s from sales where id = sid and deleted_at is null;
  if s.id is null or s.created_by is distinct from auth.uid() then perform bp_raise('NOT_FOUND'); end if;
  if s.created_at < now() - interval '10 minutes' then perform bp_raise('INVALID_INPUT'); end if;
  for x in select * from jsonb_array_elements(a->'lines') loop
    ser := bp_rc_serial_clean(x->>'serial');
    pid := bp_uuid_or_null(x->>'product_id');
    if ser is null or pid is null then perform bp_raise('INVALID_INPUT'); end if;
    if dedupe and exists (select 1 from sale_items i join sales y on y.id = i.sale_id
                           where i.deleted_at is null and y.deleted_at is null and y.id <> sid
                             and (i.line_note = '📟 ' || ser or i.line_note like '📟 ' || ser || ' · %')) then
      perform bp_raise('RC_SLIP_DUP');
    end if;
    -- the first voucher line of that product in this sale without a serial yet
    select i.id, i.line_note into li from sale_items i join products p on p.id = i.product_id
     where i.sale_id = sid and i.deleted_at is null and i.product_id = pid and p.kind = 'credit'
       and coalesce(i.line_note, '') !~ '^📟 '
     order by i.created_at, i.id limit 1;
    if li.id is null then continue; end if;
    update sale_items set line_note = left(concat_ws(' · ', '📟 ' || ser, nullif(li.line_note, '')), 300),
           updated_at = greatest(now(), updated_at + interval '1 millisecond')
     where id = li.id;
    done := done + 1;
  end loop;
  return jsonb_build_object('sale_id', sid, 'lines', done);
end $$;
revoke all on function bp_sales_rc_slip(jsonb) from public, anon;
grant execute on function bp_sales_rc_slip(jsonb) to authenticated;
`;export{e as default};
