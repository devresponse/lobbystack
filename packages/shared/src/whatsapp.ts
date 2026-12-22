// WhatsApp through Twilio (docs/features/whatsapp.md): its addresses, the
// 24-hour window for replies, and the link that opens a chat. The switch for
// answering is isWhatsAppRepliesEnabled in product-capabilities.ts.

/** What Twilio puts before a WhatsApp number or user ID, in From and To. */
const ADDRESS_PREFIX = "whatsapp:";
const E164 = /^\+[1-9]\d{1,14}$/;
/** A customer who hides their number: two letters, a dot, and their ID for this business's WhatsApp account. */
const USER_ID = /^[A-Z]{2}\.[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** The longest address Twilio sends, its prefix included. */
export const WHATSAPP_ADDRESS_MAX_CHARACTERS = 140;

/** The longest message Twilio takes; a longer one is refused with error 21617. */
export const WHATSAPP_MESSAGE_MAX_CHARACTERS = 1_600;

/**
 * How long after a customer's last message a business may write freely. Past
 * it WhatsApp takes only a template Meta approved, and refuses anything else
 * (Twilio's error 63016).
 */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60_000;

/** Who a WhatsApp address names: a phone number, or, for a customer who hides theirs behind a username, a user ID. */
export type WhatsAppParty = { phone: string } | { userId: string };

/** Reads one of Twilio's WhatsApp addresses, "whatsapp:+16045550199" or "whatsapp:CA.1349…". Null for anything else. */
export function parseWhatsAppAddress(value: string | null | undefined): WhatsAppParty | null {
  const address = value?.trim() ?? "";
  if (!address.startsWith(ADDRESS_PREFIX)) return null;
  const party = address.slice(ADDRESS_PREFIX.length);
  if (E164.test(party)) return { phone: party };
  return USER_ID.test(party) ? { userId: party } : null;
}

/** The address Twilio sends a WhatsApp message to or from, for a phone number or a user ID. */
export function whatsappAddress(party: string): string {
  return `${ADDRESS_PREFIX}${party}`;
}

/** Whether a business may still write freely to a customer whose last message came at this time, or never. */
export function whatsappWindowOpen(lastInboundAt: Date | null | undefined, now: Date = new Date()): boolean {
  return Boolean(lastInboundAt) && now.getTime() - lastInboundAt!.getTime() < WHATSAPP_WINDOW_MS;
}

/** The link that opens a WhatsApp chat with a number, with a first message to send if one is given. */
export function whatsappChatUrl(e164: string, text?: string): string {
  return `https://wa.me/${e164.replace(/\D/g, "")}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}
