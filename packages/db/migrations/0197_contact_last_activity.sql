-- Each contact's last activity, stored (docs/features/contacts.md#know-what-orders-the-list).
--
-- The Contacts list sorts contacts by when each last called, texted, chatted
-- or had an appointment, and worked that out for every contact of the business
-- on every page it read: 7.4 seconds at 5,000 contacts and over five minutes
-- at 50,000 on a local copy. contacts.last_activity_at keeps that time, so the
-- list reads its 50 rows in index order (0199).
--
-- What counts is what the list counted before: the contact's creation, its
-- calls (started_at), the messages of the conversations that name it
-- (created_at) and its appointments once they have started (starts_at).
-- Editing the contact doesn't count.
--
-- 1. app.contact_last_activity works the time out from those rows, through
--    the indexes 0195 and 0196 added and conversations_contact_idx.
-- 2. Triggers keep it in the transaction that writes them. A new call,
--    message or appointment that has started raises it. A row that moves to
--    another contact or changes its time, and a row deleted, work it out
--    again for the contact it leaves.
-- 3. Those triggers run as the transaction commits (constraint triggers,
--    deferred), after everything else it does, so it never holds the contact
--    while it waits for another row. Run as each statement ends, a reply saved
--    while a STOP came in held the contact and waited for the conversation,
--    while the STOP held the conversation and waited to opt the contact out,
--    and PostgreSQL ended one of them with a deadlock. Each reads its row
--    again, as it is then: one deleted since raises nothing. Deletes work the
--    time out as their statement ends, as they need the rows they removed.
-- 4. A raise never waits for a contact another transaction holds either. A
--    raise skipped that way is made by app.refresh_contact_activity, which the
--    worker runs every five minutes (activity.refresh). It also counts an
--    appointment once its start has passed, which no write marks.
-- 5. 0198 fills the time in for the contacts that already exist.
--
-- The release still serving while the deploy finishes never reads the column,
-- and the triggers keep it current for the rows that release writes.

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS last_activity_at timestamptz;

COMMENT ON COLUMN public.contacts.last_activity_at IS 'When the contact was created or last called, texted, chatted or had an appointment that has started. Kept by triggers and app.refresh_contact_activity (0197); orders the Contacts list.';

-- The time from the rows themselves. Reads one contact through indexes, so a
-- contact with years of calls and chats costs a few index lookups.
CREATE OR REPLACE FUNCTION app.contact_last_activity(p_business_id uuid, p_contact_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public, pg_catalog
AS $$
  SELECT greatest(
    (SELECT contact.created_at FROM public.contacts contact
      WHERE contact.id = p_contact_id AND contact.business_id = p_business_id),
    (SELECT max(contact_call.started_at) FROM public.calls contact_call
      WHERE contact_call.business_id = p_business_id AND contact_call.contact_id = p_contact_id),
    (SELECT max(latest.created_at)
      FROM public.conversations contact_conversation
      CROSS JOIN LATERAL (
        SELECT conversation_message.created_at FROM public.messages conversation_message
        WHERE conversation_message.conversation_id = contact_conversation.id
          AND conversation_message.business_id = p_business_id
        ORDER BY conversation_message.created_at DESC
        LIMIT 1
      ) latest
      WHERE contact_conversation.business_id = p_business_id AND contact_conversation.contact_id = p_contact_id),
    (SELECT max(contact_appointment.starts_at) FROM public.appointments contact_appointment
      WHERE contact_appointment.business_id = p_business_id AND contact_appointment.contact_id = p_contact_id
        AND contact_appointment.starts_at <= now())
  )
$$;

REVOKE ALL ON FUNCTION app.contact_last_activity(uuid, uuid) FROM PUBLIC;

-- Raises a contact's time to p_at, unless another transaction holds the
-- contact (see 4. above). A contact with no time yet, one 0198 hasn't reached,
-- gets the whole of it worked out instead.
CREATE OR REPLACE FUNCTION app.raise_contact_last_activity(p_business_id uuid, p_contact_id uuid, p_at timestamptz)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_stored timestamptz;
BEGIN
  IF p_contact_id IS NULL OR p_at IS NULL THEN
    RETURN;
  END IF;
  SELECT contact.last_activity_at INTO v_stored
  FROM public.contacts contact
  WHERE contact.id = p_contact_id AND contact.business_id = p_business_id
    AND (contact.last_activity_at IS NULL OR contact.last_activity_at < p_at)
  FOR NO KEY UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE public.contacts contact
  SET last_activity_at = CASE WHEN v_stored IS NULL THEN greatest(p_at, app.contact_last_activity(p_business_id, p_contact_id)) ELSE p_at END
  WHERE contact.id = p_contact_id AND contact.business_id = p_business_id;
END
$$;

REVOKE ALL ON FUNCTION app.raise_contact_last_activity(uuid, uuid, timestamptz) FROM PUBLIC;

-- Works a contact's time out again, after a row left it or moved back in
-- time. Rare, so it waits for the contact like any write. A contact or a
-- business that is gone, as one being deleted with everything of it, is left.
CREATE OR REPLACE FUNCTION app.recount_contact_last_activity(p_business_id uuid, p_contact_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_at timestamptz;
BEGIN
  IF p_contact_id IS NULL
    OR NOT EXISTS (SELECT 1 FROM public.businesses business WHERE business.id = p_business_id)
    OR NOT EXISTS (SELECT 1 FROM public.contacts contact WHERE contact.id = p_contact_id AND contact.business_id = p_business_id) THEN
    RETURN;
  END IF;
  v_at := app.contact_last_activity(p_business_id, p_contact_id);
  UPDATE public.contacts contact
  SET last_activity_at = v_at
  WHERE contact.id = p_contact_id AND contact.business_id = p_business_id
    AND contact.last_activity_at IS DISTINCT FROM v_at;
END
$$;

REVOKE ALL ON FUNCTION app.recount_contact_last_activity(uuid, uuid) FROM PUBLIC;

-- A new contact starts at its creation, or at a later time it was given.
CREATE OR REPLACE FUNCTION app.contact_last_activity_default()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.last_activity_at := greatest(NEW.last_activity_at, NEW.created_at);
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION app.contact_last_activity_default() FROM PUBLIC;

DROP TRIGGER IF EXISTS contacts_last_activity_default ON public.contacts;
CREATE TRIGGER contacts_last_activity_default
  BEFORE INSERT ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION app.contact_last_activity_default();

-- Calls: a call raises its contact's time to its start, as the call is when
-- the transaction commits.
CREATE OR REPLACE FUNCTION app.call_contact_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_contact_id uuid;
  v_started_at timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.contact_id IS NOT NULL
    AND (OLD.contact_id IS DISTINCT FROM NEW.contact_id OR NEW.started_at < OLD.started_at) THEN
    PERFORM app.recount_contact_last_activity(OLD.business_id, OLD.contact_id);
  END IF;
  SELECT contact_call.contact_id, contact_call.started_at INTO v_contact_id, v_started_at
  FROM public.calls contact_call
  WHERE contact_call.id = NEW.id AND contact_call.business_id = NEW.business_id;
  IF FOUND THEN
    PERFORM app.raise_contact_last_activity(NEW.business_id, v_contact_id, v_started_at);
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION app.call_contact_activity() FROM PUBLIC;

DROP TRIGGER IF EXISTS calls_contact_activity_insert ON public.calls;
CREATE CONSTRAINT TRIGGER calls_contact_activity_insert
  AFTER INSERT ON public.calls
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.contact_id IS NOT NULL)
  EXECUTE FUNCTION app.call_contact_activity();

DROP TRIGGER IF EXISTS calls_contact_activity_update ON public.calls;
CREATE CONSTRAINT TRIGGER calls_contact_activity_update
  AFTER UPDATE OF contact_id, started_at ON public.calls
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.contact_id IS DISTINCT FROM NEW.contact_id OR OLD.started_at IS DISTINCT FROM NEW.started_at)
  EXECUTE FUNCTION app.call_contact_activity();

-- Messages: a message raises the time of the contact its conversation names,
-- as both are when the transaction commits.
CREATE OR REPLACE FUNCTION app.message_contact_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_contact_id uuid;
  v_conversation_id uuid;
  v_created_at timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT conversation.contact_id INTO v_contact_id
    FROM public.conversations conversation
    WHERE conversation.id = OLD.conversation_id AND conversation.business_id = OLD.business_id;
    PERFORM app.recount_contact_last_activity(OLD.business_id, v_contact_id);
  END IF;
  SELECT conversation_message.conversation_id, conversation_message.created_at INTO v_conversation_id, v_created_at
  FROM public.messages conversation_message
  WHERE conversation_message.id = NEW.id AND conversation_message.business_id = NEW.business_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT conversation.contact_id INTO v_contact_id
  FROM public.conversations conversation
  WHERE conversation.id = v_conversation_id AND conversation.business_id = NEW.business_id;
  PERFORM app.raise_contact_last_activity(NEW.business_id, v_contact_id, v_created_at);
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION app.message_contact_activity() FROM PUBLIC;

DROP TRIGGER IF EXISTS messages_contact_activity_insert ON public.messages;
CREATE CONSTRAINT TRIGGER messages_contact_activity_insert
  AFTER INSERT ON public.messages
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.message_contact_activity();

DROP TRIGGER IF EXISTS messages_contact_activity_update ON public.messages;
CREATE CONSTRAINT TRIGGER messages_contact_activity_update
  AFTER UPDATE OF conversation_id, created_at ON public.messages
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.conversation_id IS DISTINCT FROM NEW.conversation_id OR OLD.created_at IS DISTINCT FROM NEW.created_at)
  EXECUTE FUNCTION app.message_contact_activity();

-- Conversations: a chat linked to a contact brings its messages to the contact
-- it names when the transaction commits, and the contact it leaves is worked
-- out again.
CREATE OR REPLACE FUNCTION app.conversation_contact_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_contact_id uuid;
BEGIN
  PERFORM app.recount_contact_last_activity(OLD.business_id, OLD.contact_id);
  SELECT conversation.contact_id INTO v_contact_id
  FROM public.conversations conversation
  WHERE conversation.id = NEW.id AND conversation.business_id = NEW.business_id;
  IF v_contact_id IS NOT NULL THEN
    PERFORM app.raise_contact_last_activity(NEW.business_id, v_contact_id, (
      SELECT max(conversation_message.created_at) FROM public.messages conversation_message
      WHERE conversation_message.conversation_id = NEW.id AND conversation_message.business_id = NEW.business_id
    ));
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION app.conversation_contact_activity() FROM PUBLIC;

DROP TRIGGER IF EXISTS conversations_contact_activity_update ON public.conversations;
CREATE CONSTRAINT TRIGGER conversations_contact_activity_update
  AFTER UPDATE OF contact_id ON public.conversations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.contact_id IS DISTINCT FROM NEW.contact_id)
  EXECUTE FUNCTION app.conversation_contact_activity();

-- Appointments count once they have started: one that starts later is
-- counted by app.refresh_contact_activity when its start passes.
CREATE OR REPLACE FUNCTION app.appointment_contact_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_contact_id uuid;
  v_starts_at timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.starts_at <= now()
    AND (OLD.contact_id IS DISTINCT FROM NEW.contact_id OR NEW.starts_at < OLD.starts_at OR NEW.starts_at > now()) THEN
    PERFORM app.recount_contact_last_activity(OLD.business_id, OLD.contact_id);
  END IF;
  SELECT appointment.contact_id, appointment.starts_at INTO v_contact_id, v_starts_at
  FROM public.appointments appointment
  WHERE appointment.id = NEW.id AND appointment.business_id = NEW.business_id;
  IF FOUND AND v_starts_at <= now() THEN
    PERFORM app.raise_contact_last_activity(NEW.business_id, v_contact_id, v_starts_at);
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION app.appointment_contact_activity() FROM PUBLIC;

DROP TRIGGER IF EXISTS appointments_contact_activity_insert ON public.appointments;
CREATE CONSTRAINT TRIGGER appointments_contact_activity_insert
  AFTER INSERT ON public.appointments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.appointment_contact_activity();

DROP TRIGGER IF EXISTS appointments_contact_activity_update ON public.appointments;
CREATE CONSTRAINT TRIGGER appointments_contact_activity_update
  AFTER UPDATE OF contact_id, starts_at ON public.appointments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.contact_id IS DISTINCT FROM NEW.contact_id OR OLD.starts_at IS DISTINCT FROM NEW.starts_at)
  EXECUTE FUNCTION app.appointment_contact_activity();

-- Deletes, a statement at a time, so deleting a call's conversation works
-- each contact out once. A deleted row's contact is worked out again from
-- what is left. Rows of a business being deleted are skipped: the business
-- row goes first, and its contacts go with it. A message names its contact
-- through its conversation, so messages that go with their conversation
-- leave it to the conversation's trigger.
CREATE OR REPLACE FUNCTION app.deleted_contact_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
BEGIN
  PERFORM app.recount_contact_last_activity(left_contact.business_id, left_contact.contact_id)
  FROM (
    SELECT DISTINCT deleted_row.business_id, deleted_row.contact_id
    FROM deleted_rows deleted_row
    WHERE deleted_row.contact_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.businesses business WHERE business.id = deleted_row.business_id)
  ) left_contact;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION app.deleted_contact_activity() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.deleted_message_contact_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
BEGIN
  PERFORM app.recount_contact_last_activity(left_contact.business_id, left_contact.contact_id)
  FROM (
    SELECT DISTINCT conversation.business_id, conversation.contact_id
    FROM (SELECT DISTINCT business_id, conversation_id FROM deleted_rows) deleted_message
    JOIN public.conversations conversation
      ON conversation.id = deleted_message.conversation_id AND conversation.business_id = deleted_message.business_id
    WHERE conversation.contact_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.businesses business WHERE business.id = deleted_message.business_id)
  ) left_contact;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION app.deleted_message_contact_activity() FROM PUBLIC;

DROP TRIGGER IF EXISTS calls_contact_activity_delete ON public.calls;
CREATE TRIGGER calls_contact_activity_delete
  AFTER DELETE ON public.calls
  REFERENCING OLD TABLE AS deleted_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.deleted_contact_activity();

DROP TRIGGER IF EXISTS messages_contact_activity_delete ON public.messages;
CREATE TRIGGER messages_contact_activity_delete
  AFTER DELETE ON public.messages
  REFERENCING OLD TABLE AS deleted_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.deleted_message_contact_activity();

DROP TRIGGER IF EXISTS conversations_contact_activity_delete ON public.conversations;
CREATE TRIGGER conversations_contact_activity_delete
  AFTER DELETE ON public.conversations
  REFERENCING OLD TABLE AS deleted_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.deleted_contact_activity();

DROP TRIGGER IF EXISTS appointments_contact_activity_delete ON public.appointments;
CREATE TRIGGER appointments_contact_activity_delete
  AFTER DELETE ON public.appointments
  REFERENCING OLD TABLE AS deleted_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.deleted_contact_activity();

-- The worker's five-minute pass (activity.refresh): fills in a time that is
-- missing, as for a contact 0198 skipped because another transaction held it,
-- and raises times from the last hour's calls and messages, which a skipped
-- raise left behind, and from the appointments that started in the last day.
-- Returns how many contacts it filled in and raised.
--
-- It reads each business through its own indexes (business_id first), so a
-- pass costs a few index lookups a business plus the rows that are recent.
-- Like app.refresh_business_activity, it runs once at a time and never waits
-- for a contact another transaction holds: that contact waits for the next
-- pass.
CREATE OR REPLACE FUNCTION app.refresh_contact_activity(p_limit integer DEFAULT 1000)
RETURNS TABLE (filled integer, raised integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
BEGIN
  IF NULLIF(current_setting('app.actor_type', true), '') IS DISTINCT FROM 'worker' THEN
    RAISE EXCEPTION 'Only the worker refreshes contact activity.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  filled := 0;
  raised := 0;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('contact-activity', 0)) THEN
    RETURN NEXT;
    RETURN;
  END IF;

  WITH missing AS (
    SELECT missing_contact.id, missing_contact.business_id
    FROM public.businesses business
    CROSS JOIN LATERAL (
      SELECT contact.id, contact.business_id
      FROM public.contacts contact
      WHERE contact.business_id = business.id AND contact.last_activity_at IS NULL
      LIMIT greatest(p_limit, 1)
      FOR NO KEY UPDATE OF contact SKIP LOCKED
    ) missing_contact
    LIMIT greatest(p_limit, 1)
  )
  UPDATE public.contacts contact
  SET last_activity_at = app.contact_last_activity(missing.business_id, missing.id)
  FROM missing
  WHERE contact.id = missing.id AND contact.business_id = missing.business_id;
  GET DIAGNOSTICS filled = ROW_COUNT;

  WITH latest AS (
    SELECT recent.business_id, recent.contact_id, max(recent.at) AS at
    FROM public.businesses business
    CROSS JOIN LATERAL (
      SELECT recent_call.business_id, recent_call.contact_id, recent_call.started_at AS at
      FROM public.calls recent_call
      WHERE recent_call.business_id = business.id AND recent_call.started_at > now() - interval '1 hour'
        AND recent_call.contact_id IS NOT NULL
      UNION ALL
      SELECT conversation.business_id, conversation.contact_id, recent_message.created_at
      FROM public.messages recent_message
      JOIN public.conversations conversation
        ON conversation.id = recent_message.conversation_id AND conversation.business_id = recent_message.business_id
      WHERE recent_message.business_id = business.id AND recent_message.created_at > now() - interval '1 hour'
        AND conversation.contact_id IS NOT NULL
      UNION ALL
      SELECT started.business_id, started.contact_id, started.starts_at
      FROM public.appointments started
      WHERE started.business_id = business.id AND started.starts_at > now() - interval '1 day'
        AND started.starts_at <= now()
    ) recent
    GROUP BY recent.business_id, recent.contact_id
  ), behind AS (
    SELECT contact.id, contact.business_id, latest.at
    FROM latest
    JOIN public.contacts contact ON contact.id = latest.contact_id AND contact.business_id = latest.business_id
    WHERE contact.last_activity_at < latest.at
    FOR NO KEY UPDATE OF contact SKIP LOCKED
  )
  UPDATE public.contacts contact
  SET last_activity_at = behind.at
  FROM behind
  WHERE contact.id = behind.id AND contact.business_id = behind.business_id;
  GET DIAGNOSTICS raised = ROW_COUNT;

  RETURN NEXT;
END
$$;

REVOKE ALL ON FUNCTION app.refresh_contact_activity(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.refresh_contact_activity(integer) TO lobbystack_worker;
