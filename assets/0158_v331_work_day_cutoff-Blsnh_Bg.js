const e=`-- 0158: Crown On March POS — «نهاية يوم العمل» set in the evening put every punch on yesterday (bug fix, 2027-01-02).
--   The setting is read as "move the punch back by this time", which only works for an after-midnight time (03:00: a
--   punch at 01:30 still belongs to yesterday). With 23:00 (the shop closes at 11 PM) a clock-in at 11:44 AM was moved
--   back to yesterday: late by 20 hours against yesterday's shift and closed at once as a forgotten shift.
--   * bp_att_work_date(): a cutoff of 12:00 or later moves nothing (the work day ends that same evening), as
--     electron/attendance.js and src/lib/attendance.js workDate(). Every cloud attendance function reads it.
--   Punches already saved keep their work_date (they are reviewed with the owner separately).
-- Safe to run twice.

create or replace function bp_att_work_date(cfg jsonb, at text) returns text language sql immutable as $$
  select to_char(at::timestamp - (case when coalesce(bp_hhmm_min(cfg->>'day_cutoff'), 0) < 720
                                       then coalesce(bp_hhmm_min(cfg->>'day_cutoff'), 0) else 0 end) * interval '1 minute', 'YYYY-MM-DD')
$$;
`;export{e as default};
