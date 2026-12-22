import { z } from "zod";

// An address as Twilio's WhatsApp webhooks give it: "whatsapp:" and a phone
// number, or a customer's WhatsApp ID, up to 140 characters in all.
const address = z.string().min(3).max(140);
const detail = z.string().max(1_000).optional();

/**
 * A WhatsApp message to one of the deployment's numbers, as Twilio's webhook
 * sends it (docs/features/whatsapp.md): a text's fields, with "whatsapp:"
 * before both addresses, the name on the customer's WhatsApp profile, the
 * customer's WhatsApp ID, and a place they shared.
 */
export const twilioWhatsAppInboundSchema = z.object({
  From: address,
  To: address,
  Body: z.string().max(10_000).default(""),
  MessageSid: z.string().min(1).max(255).optional(),
  SmsSid: z.string().min(1).max(255).optional(),
  NumMedia: z.coerce.number().int().nonnegative().optional(),
  ProfileName: detail,
  WaId: z.string().max(140).optional(),
  ExternalUserId: z.string().max(140).optional(),
  Latitude: z.string().max(64).optional(),
  Longitude: z.string().max(64).optional(),
  Address: detail,
  Label: detail,
}).refine((value) => Boolean(value.MessageSid ?? value.SmsSid), { error: "A Twilio message SID is required.", path: ["MessageSid"] });
