import type { TextChannel } from "@lobbystack/shared";

// The reply job writes its alerts to the team about texts. One about a
// WhatsApp chat says so (docs/features/whatsapp.md).

const WHATSAPP_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\btexting the business\b/g, "writing to the business on WhatsApp"],
  [/\btext them back\b/g, "write back"],
  [/\bwho texted\b/g, "who wrote on WhatsApp"],
  [/\bbe texted\b/g, "be written to"],
  [/\bText replies\b/g, "WhatsApp replies"],
  [/\btext conversation\b/g, "WhatsApp conversation"],
  [/\b(a|a customer's) text(s?)\b/g, "$1 WhatsApp message$2"],
  [/\btext(s?)\b/g, "message$1"],
];

/** An alert's own words, written about texts, for the channel its conversation is on. Never a customer's words, which stay as they are. */
export function alertWords(channel: TextChannel | undefined, words: string): string {
  return channel === "whatsapp" ? WHATSAPP_WORDS.reduce((text, [about, instead]) => text.replace(about, instead), words) : words;
}

/** What an alert that asks the team to answer ends with, on WhatsApp: until when they can. Someone may read Friday's on Monday. */
export function replyInTime(channel: TextChannel | undefined): string {
  return channel === "whatsapp" ? " WhatsApp lets you reply only within 24 hours of their last message." : "";
}
