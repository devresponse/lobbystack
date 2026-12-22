-- Tenant policies check membership once a statement, not once a row
-- (docs/features/multitenancy.md#know-how-businesses-are-kept-apart).
--
-- Every tenant table's policy called app.has_business_membership(business_id)
-- (or app.can_access_business) for each row a query read. The function is
-- SECURITY DEFINER, so PostgreSQL can neither inline it nor run it once: a
-- member counting 50,000 contacts ran it 50,000 times, 810-853 ms on a local
-- copy, 4.4-4.8 ms with the form below.
--
-- Each policy already requires business_id = app.current_business_id(), so
-- for every row it lets through, business_id is the business in context.
-- The membership check is therefore asked about app.current_business_id()
-- instead, inside a subselect, which PostgreSQL runs once for the statement
-- (an InitPlan). Who sees which rows doesn't change:
--
--   business_id = app.current_business_id()
--   AND (SELECT app.current_actor_type() IN ('system', 'worker', 'dispatcher')
--        OR app.has_business_membership(app.current_business_id()))
--
-- A new tenant table takes this form; tenantPolicies.integration.test.ts
-- fails on a policy that checks membership row by row. businesses keeps its
-- policy: its rows are read one at a time, by id.
--
-- ALTER POLICY locks each table for a moment, the quiet ones first, the busy
-- ones last, so the busy ones are held for the shortest time. A query that
-- holds one of them for over five seconds stops this file, which changes
-- nothing then, and the next deploy runs it again.

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  standard text := $policy$business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['system', 'worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id()))$policy$;
  table_name text;
  quiet_tables text[] := ARRAY[
    'affiliate_voided_sources', 'agent_rules', 'api_keys', 'appointment_change_verifications', 'billing_accounts',
    'billing_pack_draws', 'billing_packs', 'billing_top_up_draws', 'billing_top_ups', 'billing_transactions',
    'billing_usage_months', 'business_activity_coverage', 'business_activity_daily', 'business_cancellation_requests',
    'business_context_snapshots', 'business_hours', 'business_public_profiles', 'calendar_busy_blocks',
    'calendar_connections', 'closures', 'compliance_records', 'contact_passcodes', 'email_suppressions',
    'entry_link_daily_scans', 'entry_links', 'info_package_deliveries', 'info_package_items',
    'info_package_receptionists', 'info_package_settings', 'info_packages', 'knowledge_chunks',
    'knowledge_document_receptionists', 'knowledge_documents', 'knowledge_snippet_receptionists',
    'knowledge_snippets', 'knowledge_website_rules', 'phone_numbers', 'prospect_demos',
    'receptionist_context_snapshots', 'receptionist_hours', 'receptionist_locations', 'receptionist_profiles',
    'scheduler_bookings', 'scheduler_connections', 'scheduler_service_links', 'services', 'staff',
    'staff_service_assignments', 'starter_knowledge_items', 'starter_knowledge_loads', 'storage_objects',
    'survey_answers', 'survey_cohorts', 'survey_placements', 'survey_response_cohorts', 'survey_responses',
    'survey_versions', 'surveys', 'text_reply_receptionists', 'text_reply_runs', 'text_reply_settings',
    'unanswered_question_receptionists', 'unanswered_questions', 'unit_economics_events', 'unit_economics_rollups',
    'webhook_endpoints', 'website_ingestion_jobs', 'whatsapp_senders', 'widget_keys'
  ];
  busy_tables text[] := ARRAY[
    'audit_logs', 'notifications', 'product_events', 'ai_trace_contexts', 'ai_traces', 'idempotency_keys',
    'billing_usage_events', 'inbox_items', 'webhook_events', 'webhook_deliveries', 'webhook_delivery_attempts',
    'widget_visitors', 'transcripts', 'conversation_sessions', 'appointments', 'contacts', 'conversations',
    'messages', 'calls'
  ];
  left_per_row text;
BEGIN
  FOREACH table_name IN ARRAY quiet_tables LOOP
    EXECUTE format('ALTER POLICY %I ON public.%I USING (%s) WITH CHECK (%s)', table_name || '_tenant_isolation', table_name, standard, standard);
  END LOOP;

  -- The policies of another form: each keeps its form, with the same subselect.
  ALTER POLICY billing_checkout_requests_tenant_isolation ON public.billing_checkout_requests
    USING (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id())))
    WITH CHECK (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id())));
  ALTER POLICY billing_pack_checkouts_tenant_isolation ON public.billing_pack_checkouts
    USING (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id())))
    WITH CHECK (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id())));
  ALTER POLICY business_invitations_tenant_isolation ON public.business_invitations
    USING ((app.current_actor_type() = 'system' AND business_id = app.current_business_id())
      OR (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id()))))
    WITH CHECK ((app.current_actor_type() = 'system' AND business_id = app.current_business_id())
      OR (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id()))));
  ALTER POLICY business_memberships_tenant_isolation ON public.business_memberships
    USING ((app.current_actor_type() = 'system' AND business_id = app.current_business_id())
      OR (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id()))))
    WITH CHECK ((app.current_actor_type() = 'system' AND business_id = app.current_business_id())
      OR (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id()))));
  ALTER POLICY onboarding_number_claim_events_tenant_isolation ON public.onboarding_number_claim_events
    USING (business_id = app.current_business_id() AND (SELECT app.can_access_business(app.current_business_id()) OR app.current_actor_type() = 'worker'))
    WITH CHECK (business_id = app.current_business_id() AND (SELECT app.can_access_business(app.current_business_id()) OR app.current_actor_type() = 'worker'));
  ALTER POLICY onboarding_phone_verifications_tenant_isolation ON public.onboarding_phone_verifications
    USING (business_id = app.current_business_id() AND (SELECT app.can_access_business(app.current_business_id()) OR app.current_actor_type() = 'worker'))
    WITH CHECK (business_id = app.current_business_id() AND (SELECT app.can_access_business(app.current_business_id()) OR app.current_actor_type() = 'worker'));
  -- The worker's check on a write stays as it was: it names no membership.
  ALTER POLICY operator_notification_deliveries_tenant_isolation ON public.operator_notification_deliveries
    USING (business_id = app.current_business_id() AND (app.current_actor_type() = 'worker'
      OR (app.current_actor_type() = 'operator' AND user_id = app.current_user_id() AND (SELECT app.has_business_membership(app.current_business_id())))));
  ALTER POLICY operator_notification_preferences_tenant_isolation ON public.operator_notification_preferences
    USING (business_id = app.current_business_id() AND (app.current_actor_type() = 'worker'
      OR (app.current_actor_type() = 'operator' AND user_id = app.current_user_id() AND (SELECT app.has_business_membership(app.current_business_id())))))
    WITH CHECK (business_id = app.current_business_id() AND app.current_actor_type() = 'operator' AND user_id = app.current_user_id()
      AND (SELECT app.has_business_membership(app.current_business_id())));
  ALTER POLICY platform_partner_businesses_tenant_isolation ON public.platform_partner_businesses
    USING (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['system', 'worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id())));
  ALTER POLICY sms_consent_events_tenant_isolation ON public.sms_consent_events
    USING (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['system', 'worker']) OR app.has_business_membership(app.current_business_id())))
    WITH CHECK (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['system', 'worker']) OR app.has_business_membership(app.current_business_id())));
  ALTER POLICY feedback_submissions_access ON public.feedback_submissions
    USING (app.current_actor_type() = ANY (ARRAY['system', 'worker'])
      OR (user_id = app.current_user_id() AND (business_id IS NULL OR (business_id = app.current_business_id() AND (SELECT app.has_business_membership(app.current_business_id()))))))
    WITH CHECK (app.current_actor_type() = ANY (ARRAY['system', 'worker'])
      OR (user_id = app.current_user_id() AND (business_id IS NULL OR (business_id = app.current_business_id() AND (SELECT app.has_business_membership(app.current_business_id()))))));
  ALTER POLICY affiliate_attributions_tenant_isolation ON public.affiliate_attributions
    USING ((business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['system', 'worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id())))
      OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_attributions.affiliate_profile_id AND profile.user_id = app.current_user_id()))
    WITH CHECK ((business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['system', 'worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id())))
      OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_attributions.affiliate_profile_id AND profile.user_id = app.current_user_id()));
  ALTER POLICY affiliate_commissions_tenant_isolation ON public.affiliate_commissions
    USING (app.current_actor_type() = ANY (ARRAY['system', 'worker', 'dispatcher'])
      OR (referred_business_id = app.current_business_id() AND (SELECT app.has_business_membership(app.current_business_id())))
      OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_commissions.affiliate_profile_id AND profile.user_id = app.current_user_id()))
    WITH CHECK (app.current_actor_type() = ANY (ARRAY['system', 'worker', 'dispatcher'])
      OR (referred_business_id = app.current_business_id() AND (SELECT app.has_business_membership(app.current_business_id())))
      OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_commissions.affiliate_profile_id AND profile.user_id = app.current_user_id()));

  FOREACH table_name IN ARRAY busy_tables LOOP
    EXECUTE format('ALTER POLICY %I ON public.%I USING (%s) WITH CHECK (%s)', table_name || '_tenant_isolation', table_name, standard, standard);
  END LOOP;

  -- The busiest two, which the outbox dispatcher reads all the time.
  ALTER POLICY provider_events_tenant_isolation ON public.provider_events
    USING (app.current_actor_type() = ANY (ARRAY['system', 'dispatcher'])
      OR (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id()))))
    WITH CHECK (app.current_actor_type() = ANY (ARRAY['system', 'dispatcher'])
      OR (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id()))));
  ALTER POLICY outbox_messages_tenant_isolation ON public.outbox_messages
    USING (app.current_actor_type() = ANY (ARRAY['system', 'dispatcher'])
      OR (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id()))))
    WITH CHECK (app.current_actor_type() = ANY (ARRAY['system', 'dispatcher'])
      OR (business_id = app.current_business_id() AND (SELECT app.current_actor_type() = ANY (ARRAY['worker', 'dispatcher']) OR app.has_business_membership(app.current_business_id()))));

  -- Nothing may be left that asks about a row's own column.
  SELECT string_agg(policy.tablename || '.' || policy.policyname, ', ' ORDER BY policy.tablename) INTO left_per_row
  FROM pg_policies policy
  WHERE policy.schemaname = 'public'
    AND policy.policyname <> 'businesses_tenant_isolation'
    AND (coalesce(policy.qual, '') || ' ' || coalesce(policy.with_check, '')) ~ '(has_business_membership|can_access_business)\((?!app\.current_business_id\(\)\))';
  IF left_per_row IS NOT NULL THEN
    RAISE EXCEPTION 'These tenant policies still check membership row by row: %', left_per_row;
  END IF;
END
$$;
