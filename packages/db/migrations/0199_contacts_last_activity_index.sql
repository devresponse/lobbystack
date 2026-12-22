-- lobbystack:concurrent-index contacts_business_last_activity_idx
-- The Contacts list, latest activity first (0197), read a page at a time in
-- this order. Built concurrently, once 0198 has filled the times in.
CREATE INDEX CONCURRENTLY IF NOT EXISTS contacts_business_last_activity_idx
ON public.contacts (business_id, last_activity_at DESC NULLS LAST, id);
