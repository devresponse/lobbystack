import { z } from "zod";

import { interfaceLocales } from "../locales";
import { CONTACT_PASSCODE_DEFAULT_LENGTH, CONTACT_PASSCODE_LOCK_ATTEMPTS, CONTACT_PASSCODE_MAX_LENGTH, CONTACT_PASSCODE_MIN_LENGTH, isContactPasscode, isGuessableContactPasscode } from "../receptionist";
import { CONTACT_PASSCODES_MAX_PER_REQUEST } from "./constants";
import { e164, id, nullableTimestamp, timestamp } from "./primitives";

// The v1 API's contacts and their keypad PINs (GET and POST /contacts, GET and
// PATCH /contacts/{id}, PUT /contacts/passcodes, POST
// /contacts/passcodes/generate), and the contact in the contact.created event.

// A contact's language picks the copy of the reminders and confirmations they receive.
const contactLocale = z.enum(interfaceLocales).describe("Language for the contact's reminders and confirmations: en, fr, es or sr.");

const smsConsentStatuses = ["subscribed", "declined", "opted_out"] as const;

export const apiContactSchema = z.object({
  id,
  name: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  locale: z.string().nullable().describe("Language for the contact's reminders and confirmations: en, fr, es or sr. null: the business's default language when it's one of these, else en."),
  timezone: z.string().nullable(),
  passcode: z.object({
    set_at: timestamp,
    locked: z.boolean().describe(`true after ${CONTACT_PASSCODE_LOCK_ATTEMPTS} wrong PINs in a row, even across calls. A locked PIN works again only once a new one is set.`),
  }).nullable().describe("The contact's keypad PIN, which callers type to change appointments when verification_mode is passcode_required: whether there is one, never the PIN itself. null: the contact has no PIN."),
  sms_consent: z.object({
    status: z.enum(smsConsentStatuses).describe("subscribed: agreed to appointment texts, or texted START after opting out. declined: was asked and said no. opted_out: texted STOP or another opt-out word, such as UNSUBSCRIBE or ARRÊT, or asked the receptionist by text to stop the texts."),
    updated_at: nullableTimestamp.describe("When the answer was last recorded."),
  }).nullable().describe("The contact's answer about appointment texts. Only a subscribed contact gets the texts the business starts, such as reminders. null: never asked."),
  blocked_at: nullableTimestamp.describe("When the contact was blocked, from the dashboard or by the receptionist after an abusive call. Calls from a blocked contact are hung up at once, and it gets no texts, whatever sms_consent says. null: not blocked."),
  created_at: timestamp,
  updated_at: timestamp,
});

export const apiContactCreateSchema = z.strictObject({
  name: z.string().trim().min(1).max(200).optional(),
  phone: e164.optional(),
  email: z.email().max(320).optional(),
  locale: contactLocale.optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
}).refine((value) => Boolean(value.phone || value.email), { error: "Provide a phone or an email.", path: ["phone"] });

export const apiContactUpdateSchema = z.strictObject({
  name: z.string().trim().min(1).max(200).nullable().optional(),
  phone: e164.optional(),
  email: z.email().max(320).nullable().optional(),
  locale: contactLocale.nullable().optional(),
  timezone: z.string().trim().min(1).max(80).nullable().optional(),
});

const contactPasscode = z.string()
  .regex(new RegExp(`^\\d{${CONTACT_PASSCODE_MIN_LENGTH},${CONTACT_PASSCODE_MAX_LENGTH}}$`), `Use ${CONTACT_PASSCODE_MIN_LENGTH} to ${CONTACT_PASSCODE_MAX_LENGTH} digits.`)
  .refine((value) => !isContactPasscode(value) || !isGuessableContactPasscode(value), "Too easy to guess: avoid one digit repeated or digits in a row, such as 1111 or 1234.");

export const apiContactPasscodesUpdateSchema = z.strictObject({
  passcodes: z.array(z.strictObject({
    contact_id: id,
    passcode: contactPasscode.nullable().describe(`The new PIN: ${CONTACT_PASSCODE_MIN_LENGTH} to ${CONTACT_PASSCODE_MAX_LENGTH} digits, not one digit repeated or digits in a row such as 1111 or 1234. null removes the contact's PIN.`),
  })).min(1).max(CONTACT_PASSCODES_MAX_PER_REQUEST).describe(`Each item has a contact_id and its passcode: the new PIN, or null to remove the PIN. 1 to ${CONTACT_PASSCODES_MAX_PER_REQUEST} contacts, each once.`),
});

export const apiContactPasscodesGenerateSchema = z.strictObject({
  contact_ids: z.array(id).min(1).max(CONTACT_PASSCODES_MAX_PER_REQUEST).optional().describe(`1 to ${CONTACT_PASSCODES_MAX_PER_REQUEST} contacts to give a new PIN, each once, replacing any PIN they have. Leave it out to give one to contacts that have a phone number and no PIN.`),
  length: z.number().int().min(CONTACT_PASSCODE_MIN_LENGTH).max(CONTACT_PASSCODE_MAX_LENGTH).optional().describe(`Digits in each PIN, ${CONTACT_PASSCODE_MIN_LENGTH} to ${CONTACT_PASSCODE_MAX_LENGTH}. Defaults to ${CONTACT_PASSCODE_DEFAULT_LENGTH}.`),
});

export const apiGeneratedContactPasscodesSchema = z.object({
  contacts: z.array(apiContactSchema.extend({
    new_passcode: z.string().describe("The PIN just set. Only a hash of it is kept, so this is the only time it's shown: give it to the contact."),
  })).describe("The contacts that got a new PIN."),
  remaining: z.number().int().describe("Contacts that have a phone number and still no PIN. Without contact_ids, send the request again until this is 0."),
});

export type ApiContact = z.infer<typeof apiContactSchema>;
export type ApiContactCreate = z.infer<typeof apiContactCreateSchema>;
export type ApiContactUpdate = z.infer<typeof apiContactUpdateSchema>;
export type ApiContactPasscodesUpdate = z.infer<typeof apiContactPasscodesUpdateSchema>;
export type ApiContactPasscodesGenerate = z.infer<typeof apiContactPasscodesGenerateSchema>;
export type ApiGeneratedContactPasscodes = z.infer<typeof apiGeneratedContactPasscodesSchema>;
