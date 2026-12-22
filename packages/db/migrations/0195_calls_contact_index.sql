-- lobbystack:concurrent-index calls_business_contact_started_idx
-- A contact's calls, newest first: the contact page, its counts, and the
-- contact's last activity (0197), which every call of the business was read
-- for until now. Built concurrently: calls is one of the largest tables.
CREATE INDEX CONCURRENTLY IF NOT EXISTS calls_business_contact_started_idx
ON public.calls (business_id, contact_id, started_at DESC);
