-- lobbystack:concurrent-index appointments_business_contact_start_idx
-- A contact's appointments, latest first: the contact page, its counts, and
-- the contact's last activity (0197). Built concurrently, as calls' is (0195).
CREATE INDEX CONCURRENTLY IF NOT EXISTS appointments_business_contact_start_idx
ON public.appointments (business_id, contact_id, starts_at DESC);
