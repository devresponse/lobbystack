-- Fills in contacts.last_activity_at (0197) for the contacts that existed
-- before it, from their calls, messages and appointments, through the indexes
-- 0195 and 0196 added. On a bench copy with 255,000 contacts, 510,000 calls,
-- 1.5 million messages and 102,000 appointments it took 20 seconds, about 80
-- microseconds a contact, and under a second below 12,000 contacts. A change
-- to a contact it has reached waits until it commits.
--
-- Its own transaction, after 0197's, whose triggers keep every contact this
-- reaches from then on. It never waits for a contact another transaction
-- holds: that contact, and a time a write commits while this runs, which this
-- can't see, are left to the worker's next pass (app.refresh_contact_activity),
-- five minutes at most.
--
-- It needs a role that sees every row, as 0073 does: under row-level security
-- the update would match nothing, so any other role skips it with a notice.
-- The worker's pass can't fill the times in then either, as 0197's functions
-- run as the role that made them, so those contacts sort last. The guide's
-- migrate signs in as the database's superuser (part 4.5, step 2).

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_filled integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE NOTICE 'Skipping the contacts'' last activity backfill: % is subject to row-level security.', current_user;
    RETURN;
  END IF;

  WITH missing AS (
    SELECT contact.id, contact.business_id
    FROM public.contacts contact
    WHERE contact.last_activity_at IS NULL
    FOR NO KEY UPDATE SKIP LOCKED
  )
  UPDATE public.contacts contact
  SET last_activity_at = app.contact_last_activity(missing.business_id, missing.id)
  FROM missing
  WHERE contact.id = missing.id AND contact.business_id = missing.business_id;
  GET DIAGNOSTICS v_filled = ROW_COUNT;
  RAISE NOTICE 'Filled in the last activity of % contacts.', v_filled;
END
$$;
