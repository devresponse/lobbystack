/**
 * The channels a customer writes to a business's number on, which the same
 * reply job, caps, allowance and team take-over serve: texts, and WhatsApp
 * (docs/features/whatsapp.md). A website chat is written too, but in the
 * business's own widget, with rules of its own.
 */
export const TEXT_CHANNELS = ["sms", "whatsapp"] as const;
export type TextChannel = (typeof TEXT_CHANNELS)[number];

export function isTextChannel(channel: string | null | undefined): channel is TextChannel {
  return channel === "sms" || channel === "whatsapp";
}

/** The channel a conversation's customer is written to on: WhatsApp in a WhatsApp chat, and by text from any other, as from a call's page. */
export function textChannelOf(channel: string | null | undefined): TextChannel {
  return channel === "whatsapp" ? "whatsapp" : "sms";
}
