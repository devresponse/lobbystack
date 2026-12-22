import { WHATSAPP_MESSAGE_MAX_CHARACTERS } from "@lobbystack/shared";

import { cleanReply, markdownLines, type ReplyForm, type SmsText, type SmsTextOptions } from "./textReplies";
import { writtenAddresses } from "./webAddresses";

// The receptionist's replies on WhatsApp (docs/features/whatsapp.md): what its
// prompt says there in place of a text's rules, and toWhatsAppText, which
// cleans what the model wrote. The other rules and tools are a text's
// (textReplies.ts, textTools.ts), whose words the style explains. A reply is
// one message of at most 1,600 characters in WhatsApp's own marks.

/** How a reply on WhatsApp is written. */
export const WHATSAPP_REPLY_STYLE = "You are answering WhatsApp messages that a customer sent to the business's WhatsApp number. Keep each reply short, under 500 characters when you can, and ask one question at a time. Where it helps, such as for a time or a few choices, write *bold* between single asterisks and a list as lines that start with \"- \"; otherwise write plain sentences, with no headings, tables or emoji. Reply in the language of the customer's latest message. Your tools and some rules below call the person you're helping \"the caller\", and call messages \"texts\": here, that's the customer and the WhatsApp messages you write to each other. To the customer, say message, never text or SMS.";

/** When the customer asks to stop messages: optOutOfTexts, which stops WhatsApp messages only (docs/features/whatsapp.md#opt-out). */
export const WHATSAPP_OPT_OUT = "When the customer asks not to get messages from the business any more, in any words and any language, such as \"please stop messaging me\", use optOutOfTexts and don't write a reply: a confirmation goes out by itself. It stops WhatsApp messages only, so when they mean SMS texts, tell them to reply STOP to one of those texts. When they only ask how to stop the messages here, tell them to send STOP.";

/** What the receptionist is told, beside a text's note about a file it doesn't see: on WhatsApp it is often a voice note. */
export const WHATSAPP_VOICE_NOTE = "On WhatsApp, what a message marks as [file] is often a voice note, which you can't listen to. When it matters to your answer, say so and ask them to write it instead.";

/** Words in one of WhatsApp's marks, or bare when they hold an address: a mark against one would be read as part of it. */
const marked = (mark: string, words: string): string => (writtenAddresses(words).length ? words : `${mark}${words}${mark}`);

/** What Markdown marks, in WhatsApp's own marks: *bold*, a heading too, _italics_, ~struck~ and lists with a hyphen. */
function whatsappMarks(reply: string): string {
  return markdownLines(reply, (line) => {
    const heading = line.replace(/^\s{0,3}#{1,6}\s+/, "");
    return heading === line ? line.replace(/^(\s*)[*+\u2022]\s+/, "$1- ") : `**${heading.replace(/\*\*/g, "").trim()}**`;
  })
    .replace(/(\*\*\*|___)(?=\S)([^\n]*?\S)\1/g, (_, __, words: string) => marked("*", marked("_", words)))
    .replace(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, (_, __, words: string) => marked("*", words))
    .replace(/~~(?=\S)([^\n]*?\S)~~/g, (_, words: string) => marked("~", words))
    // WhatsApp's own marks, which the model was asked for, stay unless they hold an address.
    .replace(/(^|[\s(])([*_~])(?=\S)([^*_~\n]*?\S)\2(?=$|[\s).,!?:;])/gm, (_, before: string, mark: string, words: string) => `${before}${marked(mark, words)}`)
    .replace(/\bmailto:/gi, "");
}

/** What starts a conversation's first reply when the model left the AI out: who answers, and that a person is a message away. */
const WHATSAPP_AI_LABELS: ReplyForm["labels"] = {
  en: (name) => `You're chatting with ${name}'s AI assistant. You can ask for a person at any time.\n\n`,
  fr: (name) => `Vous discutez avec l'assistant IA de ${name}. Vous pouvez demander \u00E0 parler \u00E0 une personne \u00E0 tout moment.\n\n`,
  es: (name) => `Est\u00E1 chateando con el asistente de IA de ${name}. Puede pedir hablar con una persona en cualquier momento.\n\n`,
  sr: (name) => `Dopisujete se sa AI asistentom firme ${name}. U svakom trenutku mo\u017Eete tra\u017Eiti razgovor sa osobom.\n\n`,
};

const WHATSAPP_FORM: ReplyForm = {
  write: whatsappMarks,
  labels: WHATSAPP_AI_LABELS,
  fits: (text) => text.length <= WHATSAPP_MESSAGE_MAX_CHARACTERS,
  // One message, and one unit of the replies' allowance, whatever its length.
  segments: () => 1,
};

/** A model's reply as a WhatsApp message (cleanReply): in WhatsApp's marks, and at most 1,600 characters. */
export function toWhatsAppText(reply: string, options: Omit<SmsTextOptions, "maxSegments"> = {}): SmsText {
  return cleanReply(reply, options, WHATSAPP_FORM);
}
