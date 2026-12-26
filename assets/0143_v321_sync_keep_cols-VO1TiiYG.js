const e=`-- 0143 (2026-12-26): a PC that leaves a column out no longer empties it in the cloud. Run after 0142. Safe to run twice.
-- bp_sync_push wrote every column of a last-writer-wins row (notes, expense_series, products ...) from what the PC sent, and a
-- column the PC did not send came in as null. A PC leaves out what it thinks the cloud cannot store yet (sync_rules), and an
-- older app does not know the newer columns at all: a task answered on such a PC lost its assignment (notes.task) for everyone.
-- Now only the columns in the row are written; a column sent as null is still emptied. No new table or column, no sync_rules change.

do $$
declare f text := pg_get_functiondef('public.bp_sync_push(jsonb)'::regprocedure);
  old_set constant text := 'where x not in (''id'',''key'',''created_at'',''created_by'',''created_by_name''));';
  new_set constant text := 'where x not in (''id'',''key'',''created_at'',''created_by'',''created_by_name'') and r ? x);';
begin
  if position(new_set in f) = 0 then
    if position(old_set in f) = 0 then raise exception 'bp_sync_push: the list of columns to write was not found'; end if;
    execute replace(f, old_set, new_set);
  end if;
end $$;
`;export{e as default};
