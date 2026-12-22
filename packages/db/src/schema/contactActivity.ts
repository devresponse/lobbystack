import { index, timestamp, type ExtraConfigColumn } from "drizzle-orm/pg-core";

// What migrations 0195-0199 add for each contact's last activity
// (docs/features/contacts.md#know-what-orders-the-list): the column the
// Contacts list sorts by, which database triggers keep, and the indexes that
// read one contact's calls and appointments and the list in its order.
// index.ts imports this module through featureTables.ts and spreads or calls
// these in its own tables. Import it through index.ts, never directly.

/** The column 0197 adds to contacts. */
export const contactActivityColumns = {
  // When the contact was created or last called, texted, chatted or had an
  // appointment that has started. Null only until 0198 or the worker's pass
  // fills it in.
  lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
};

type Indexed = ExtraConfigColumn;

/** 0195: a contact's calls, newest first. */
export const callContactIndex = (table: { businessId: Indexed; contactId: Indexed; startedAt: Indexed }) => index("calls_business_contact_started_idx").on(table.businessId, table.contactId, table.startedAt.desc());

/** 0196: a contact's appointments, latest first. */
export const appointmentContactIndex = (table: { businessId: Indexed; contactId: Indexed; startsAt: Indexed }) => index("appointments_business_contact_start_idx").on(table.businessId, table.contactId, table.startsAt.desc());

/** 0199: the Contacts list's order. */
export const contactLastActivityIndex = (table: { businessId: Indexed; lastActivityAt: Indexed; id: Indexed }) => index("contacts_business_last_activity_idx").on(table.businessId, table.lastActivityAt.desc().nullsLast(), table.id);
