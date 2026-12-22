import { isSmsKeyword, normalizeSmsKeyword } from "../sms";

// Opting out of WhatsApp messages (docs/features/whatsapp.md#opt-out). No
// carrier stops them, so LobbyStack takes the words and confirms them itself.
// Fewer count than in a text: the other words a text's rules name (CANCEL,
// END, QUIT, REVOKE, HELP) mean something else in a chat, such as an
// appointment to cancel, so the receptionist answers those.

const STOP_WORDS = new Set(["STOP", "STOPALL", "UNSUBSCRIBE", "OPTOUT", "ARRET"]);
const START_WORDS = new Set(["START", "UNSTOP", "SUBSCRIBE"]);

/** Whether a WhatsApp message is only a word that opts out: STOP, arrêt, "opt out" and their kin. */
export function isWhatsAppStop(body: string): boolean {
  return STOP_WORDS.has(normalizeSmsKeyword(body));
}

/** Whether a WhatsApp message is only a word that opts back in. It counts as one only from a customer who opted out. */
export function isWhatsAppStart(body: string): boolean {
  return START_WORDS.has(normalizeSmsKeyword(body));
}

/** Whether a customer's message is only one of its channel's keywords, which nothing but a fixed reply answers. */
export function isTextKeyword(message: { channel: string; body: string }): boolean {
  return message.channel === "whatsapp" ? isWhatsAppStop(message.body) : isSmsKeyword(message.body);
}

/** The language a word that opts out asks for its confirmation in. */
export function whatsappStopLanguage(body: string): "en" | "fr" {
  return normalizeSmsKeyword(body) === "ARRET" ? "fr" : "en";
}

// The chat already shows the business's name, so neither confirmation opens with one, as a text's must.

/** The one confirmation of an opt-out. */
export function whatsappStopReply(language: "en" | "fr"): string {
  return language === "fr" ? "Vous ne recevrez plus de messages de notre part sur WhatsApp. Envoyez START pour les recevoir de nouveau." : "You won't get any more messages from us on WhatsApp. Send START to get them again.";
}

/** The one confirmation of START, in both languages: the word doesn't say which. */
export const WHATSAPP_START_REPLY = "You'll get our messages on WhatsApp again. Send STOP to opt out.\n\nVous recevrez de nouveau nos messages sur WhatsApp. Envoyez ARRÊT pour ne plus les recevoir.";
