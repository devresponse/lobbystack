-- Answering WhatsApp messages with the receptionist (docs/features/whatsapp.md).
--
-- whatsapp_senders holds the WhatsApp number of each business that has one:
-- a number registered as a WhatsApp sender in the deployment's Twilio account.
-- The operator links it (pnpm whatsapp-sender), since a number pointed at the
-- wrong business would hand it someone else's customers. One number a
-- business, and one business a number.
--
-- app.resolve_business_by_whatsapp_number finds the business a message is
-- for: the one the number is linked to, or, for a number nobody linked, the
-- business whose phone number it is, as for a text.
--
-- contacts gains the customer's WhatsApp user ID, which is all a customer who
-- hides their number behind a username sends, their profile name, and when
-- they opted out of WhatsApp messages, which is apart from their consent to
-- texts.
--
-- text_reply_settings gains a second mode, for WhatsApp, off as the first one
-- starts. Nothing answers there unless the deployment's
-- AI_WHATSAPP_REPLIES_ENABLED is on as well.
--
-- app.refresh_business_activity counts WhatsApp messages with the chats and
-- texts of the All businesses page.
--
-- Everything is new and nothing reads it until a message comes to the new
-- webhook, so the release still serving while the deploy finishes ignores it.
-- Undoing this file drops the table, the function and the four columns, and
-- runs 0157's app.refresh_business_activity again.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.whatsapp_senders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  e164 varchar(16) NOT NULL CHECK (e164 ~ '^\+[1-9][0-9]{1,14}$'),
  provider_sender_id varchar(64),
  display_name varchar(256),
  status varchar(16) NOT NULL DEFAULT 'online' CHECK (status IN ('pending', 'online', 'offline')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_senders_e164_unique UNIQUE (e164),
  CONSTRAINT whatsapp_senders_business_unique UNIQUE (business_id)
);

ALTER TABLE public.whatsapp_senders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_senders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS whatsapp_senders_tenant_isolation ON public.whatsapp_senders;
CREATE POLICY whatsapp_senders_tenant_isolation ON public.whatsapp_senders
  USING (business_id = app.current_business_id() AND (app.current_actor_type() IN ('system', 'worker', 'dispatcher') OR app.has_business_membership(business_id)))
  WITH CHECK (business_id = app.current_business_id() AND (app.current_actor_type() IN ('system', 'worker', 'dispatcher') OR app.has_business_membership(business_id)));
-- The dashboard reads it. The operator's script links and unlinks as the worker, which also reads it to send.
GRANT SELECT ON public.whatsapp_senders TO lobbystack_app, lobbystack_readonly;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_senders TO lobbystack_worker;

COMMENT ON TABLE public.whatsapp_senders IS 'The WhatsApp number of each business that has one, registered as a sender in the deployment''s Twilio account.';
COMMENT ON COLUMN public.whatsapp_senders.provider_sender_id IS 'Twilio''s SID for the sender (XE...), when the operator gave it.';
COMMENT ON COLUMN public.whatsapp_senders.display_name IS 'The name customers see in WhatsApp, which Meta approved.';
COMMENT ON COLUMN public.whatsapp_senders.status IS 'online: messages go out from it. pending, before Twilio finishes registering it, and offline: they don''t.';

CREATE OR REPLACE FUNCTION app.resolve_business_by_whatsapp_number(p_e164 text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.whatsapp_senders sender WHERE sender.e164 = p_e164) THEN (
      SELECT sender.business_id
      FROM public.whatsapp_senders sender
      INNER JOIN public.businesses business ON business.id = sender.business_id
      WHERE sender.e164 = p_e164 AND business.status = 'active'
    )
    ELSE app.resolve_business_by_phone(p_e164)
  END
$$;

REVOKE ALL ON FUNCTION app.resolve_business_by_whatsapp_number(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_business_by_whatsapp_number(text) TO lobbystack_app, lobbystack_worker;

COMMENT ON FUNCTION app.resolve_business_by_whatsapp_number(text) IS 'The active business a WhatsApp message to this number is for: the one the number is linked to, else the one whose phone number it is.';

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS whatsapp_user_id varchar(140),
  ADD COLUMN IF NOT EXISTS whatsapp_profile_name varchar(256),
  ADD COLUMN IF NOT EXISTS whatsapp_opted_out_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS contacts_business_whatsapp_user_unique ON public.contacts (business_id, whatsapp_user_id) WHERE whatsapp_user_id IS NOT NULL;

COMMENT ON COLUMN public.contacts.whatsapp_user_id IS 'The customer''s user ID for the business''s WhatsApp account, such as CA.1349..., which stands in for a phone number they don''t share.';
COMMENT ON COLUMN public.contacts.whatsapp_profile_name IS 'The name on the customer''s WhatsApp profile, as of their last message.';
COMMENT ON COLUMN public.contacts.whatsapp_opted_out_at IS 'When the customer asked for no more WhatsApp messages; cleared when they write START. Their consent to texts is sms_consent_status.';

ALTER TABLE public.text_reply_settings
  ADD COLUMN IF NOT EXISTS whatsapp_mode varchar(16) NOT NULL DEFAULT 'off'
    CONSTRAINT text_reply_settings_whatsapp_mode_check CHECK (whatsapp_mode IN ('off', 'always'));

COMMENT ON COLUMN public.text_reply_settings.whatsapp_mode IS 'Answer WhatsApp: off, or always. Replies also need the deployment''s AI_WHATSAPP_REPLIES_ENABLED.';

-- 0157's count names the channels of its chats and texts in one place. The
-- function is long and otherwise as it was, so its own text gains the channel
-- and it is made again from that, with its owner and its grants kept.
DO $$
DECLARE
  v_function text := pg_get_functiondef('app.refresh_business_activity(boolean, integer)'::regprocedure);
  v_channels constant text := 'IN (''sms'', ''web_chat'', ''widget'')';
  v_with_whatsapp constant text := 'IN (''sms'', ''whatsapp'', ''web_chat'', ''widget'')';
BEGIN
  IF position(v_with_whatsapp IN v_function) > 0 THEN
    RETURN;
  END IF;
  IF position(v_channels IN v_function) = 0 THEN
    RAISE EXCEPTION 'app.refresh_business_activity no longer names its chat channels as 0157 did';
  END IF;
  EXECUTE replace(v_function, v_channels, v_with_whatsapp);
END
$$;
