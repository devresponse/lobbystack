import { pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";

// What migration 0194 adds for WhatsApp (docs/features/whatsapp.md): each
// business's WhatsApp number, and the columns contacts gains. index.ts imports
// this module, through featureTables.ts, before it defines its own tables, so
// nothing here may read one of them while this module loads: only the
// references' callbacks, which Drizzle calls later, do. Import it through
// index.ts, which exports all of it, never directly.
//
// The database also holds the checks on the number and the status.
import { businesses } from "./index";

/** The columns WhatsApp adds to contacts. index.ts indexes the user ID, one contact each in a business. */
export const whatsappContactColumns = {
  // The customer's ID for the business's WhatsApp account, all a customer who hides their number sends.
  whatsappUserId: varchar("whatsapp_user_id", { length: 140 }),
  // Null when a person gave the contact the same name: a contact's name equal to this one is only the profile's.
  whatsappProfileName: varchar("whatsapp_profile_name", { length: 256 }),
  // Apart from smsConsentStatus: opting out of one leaves the other as it is.
  whatsappOptedOutAt: timestamp("whatsapp_opted_out_at", { withTimezone: true }),
};

/** The WhatsApp number of each business that has one, which the operator links (pnpm whatsapp-sender). */
export const whatsappSenders = pgTable(
  "whatsapp_senders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
    e164: varchar("e164", { length: 16 }).notNull(),
    /** Twilio's SID for the sender, when the operator gave it. */
    providerSenderId: varchar("provider_sender_id", { length: 64 }),
    displayName: varchar("display_name", { length: 256 }),
    status: varchar("status", { length: 16 }).$type<"pending" | "online" | "offline">().default("online").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [unique("whatsapp_senders_e164_unique").on(table.e164), unique("whatsapp_senders_business_unique").on(table.businessId)],
);

export const whatsappTables = { whatsappSenders };
