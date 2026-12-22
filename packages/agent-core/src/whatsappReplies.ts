import { WHATSAPP_MESSAGE_MAX_CHARACTERS } from "@lobbystack/shared";

import { cleanReply, markdownLines, namesAi, type ReplyForm, type SmsText, type SmsTextOptions } from "./textReplies";
import { writtenAddresses } from "./webAddresses";

// The receptionist's replies on WhatsApp (docs/features/whatsapp.md): what its
// prompt says there in place of a text's rules, and toWhatsAppText, which
// cleans what the model wrote. The other rules and tools are a text's
// (textReplies.ts, textTools.ts), whose words the style explains. A reply is
// one message of at most 1,600 characters in WhatsApp's own marks.

/** How a reply on WhatsApp is written. */
export const WHATSAPP_REPLY_STYLE = "You are answering WhatsApp messages that a customer sent to the business's WhatsApp number. Keep each reply short, under 500 characters when you can, and ask one question at a time. Where it helps, such as for a time or a few choices, write *bold* between single asterisks and a list as lines that start with \"- \"; otherwise write plain sentences, with no headings, tables or emoji. Reply in the language of the customer's latest message. Your tools and some rules below call the person you're helping \"the caller\", and call messages \"texts\": here, that's the customer and the WhatsApp messages you write to each other. To the customer, say message, never text or SMS. Never ask for a payment card, bank account or ID card number, such as a health card's, even when a rule below says to, because WhatsApp doesn't allow it: say the team will ask for it another way.";

/** When the customer asks to stop messages: optOutOfTexts, which stops WhatsApp messages only (docs/features/whatsapp.md#opt-out). */
export const WHATSAPP_OPT_OUT = "When the customer asks not to get messages from the business any more, in any words and any language, such as \"please stop messaging me\", use optOutOfTexts and don't write a reply: a confirmation goes out by itself. It stops WhatsApp messages only, so when they mean SMS texts, tell them to reply STOP to one of those texts. When they only ask how to stop the messages here, tell them to send STOP.";

/** What the receptionist is told, beside a text's note about a file it doesn't see: on WhatsApp it is often a voice note. */
export const WHATSAPP_VOICE_NOTE = "On WhatsApp, what a message marks as [file] is often a voice note, which you can't listen to. When it matters to your answer, say so and ask them to write it instead.";

/** Words in one of WhatsApp's marks, or bare when they hold an address: a mark against one would be read as part of it. */
const marked = (mark: string, words: string): string => {
  const inner = ownMarks(words);
  return writtenAddresses(inner).length ? inner : `${mark}${inner}${mark}`;
};

/** WhatsApp's own marks, which the model was asked for, kept unless they hold an address. */
const ownMarks = (text: string): string => text.replace(/(^|[\s(])([*_~])(?=\S)([^\n]*?\S)\2(?=$|[\s).,!?:;])/gm, (_, before: string, mark: string, words: string) => `${before}${marked(mark, words)}`);

/** What Markdown marks, in WhatsApp's own marks: *bold*, a heading too, _italics_, ~struck~ and lists with a hyphen. */
function whatsappMarks(reply: string): string {
  const marks = markdownLines(reply, (line) => {
    const heading = line.replace(/^\s{0,3}#{1,6}\s+/, "");
    return heading === line ? line.replace(/^(\s*)[*+\u2022]\s+/, "$1- ") : `**${heading.replace(/\*\*/g, "").trim()}**`;
  })
    .replace(/(\*\*\*|___)(?=\S)([^\n]*?\S)\1/g, (_, __, words: string) => marked("*", marked("_", words)))
    .replace(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, (_, __, words: string) => marked("*", words))
    .replace(/~~(?=\S)([^\n]*?\S)~~/g, (_, words: string) => marked("~", words));
  return ownMarks(marks).replace(/\bmailto:/gi, "");
}

/** What starts a conversation's first reply when the model left half of it out: who answers, and that a person is a message away. */
const WHATSAPP_AI_LABELS: ReplyForm["labels"] = {
  en: (name) => `You're chatting with ${name}'s AI assistant. You can ask for a person at any time.\n\n`,
  fr: (name) => `Vous discutez avec l'assistant IA de ${name}. Vous pouvez demander \u00E0 parler \u00E0 une personne \u00E0 tout moment.\n\n`,
  es: (name) => `Est\u00E1 chateando con el asistente de IA de ${name}. Puede pedir hablar con una persona en cualquier momento.\n\n`,
  sr: (name) => `Dopisujete se sa AI asistentom firme ${name}. U svakom trenutku mo\u017Eete tra\u017Eiti razgovor sa osobom.\n\n`,
};

// The same in the model's own words, in the languages a business can pick
// (runtimeLocales in @lobbystack/shared) and Punjabi. A language these miss
// gets the label too.
/** An AI's name, beside those namesAi reads. */
const AI_NAME_ELSEWHERE = new RegExp([
  String.raw`(?<!\p{L})(?:KI|ИИ|ШІ)(?!\p{L})`, // German, Russian, Ukrainian
  String.raw`assistente (?:d[ei] )?(?:IA|AI)(?!\p{L})`, // Portuguese, Italian
  String.raw`(?<!\p{Script=Latin})AI[ -]?(?!\p{Script=Latin})\p{L}`, // before a word in other letters than Latin
  "एआई|ਏਆਈ|人工智能|人工知能|인공지능|الذكاء الاصطناعي",
].join("|"), "u");
/** How whoever writes says who it is, such as "I'm" or "you're chatting with", which an answer about an AI the business sells doesn't. "I'm happy to help" says nothing. */
const SPEAKS_FOR_ITSELF = new RegExp([
  String.raw`(?<!\p{L})(?:(?:I['\u2019]m|I am)(?! (?:happy|glad|here|sorry|afraid|sure))|this is(?! (?:what|how|why|where))|you['\u2019]ve reached|you(?:['\u2019]re| are) (?:chatting|speaking|talking|texting) (?:with|to)|(?:hello|hi) from [^!?\n]{1,60}['\u2019]s? AI)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:je suis(?! (?:ravi|heureu|l\u00E0|d\u00E9sol\u00E9))|vous (?:discutez|parlez|clavardez|\u00E9changez) avec|ici l['\u2019]assistante? IA)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:soy|est\u00E1 (?:chateando|hablando) con|(?:le atiende|habla con|aqu\u00ED) (?:el|la) asistente|ja sam|\u0458\u0430 \u0441\u0430\u043C|ovde AI|ich bin|hier ist (?:der|die) KI|sou|aqui \u00E9 [oa] assistente|sono|\u044F)(?!\p{L})`,
  "मैं|ਮੈਂ|です|입니다|我是|(?:这里|這裡)是[^。！？\n]{0,40}AI|أنا",
].join("|"), "iu");
/** A person's name, but not "in person", which is about a visit, "personal", or a person who only counts, as in "$20 a person" or "each person". */
const PERSON_NAME = new RegExp([
  String.raw`(?<!\p{L})(?<!(?<!\p{L})(?:in|en|di|per|par|por|pro|each|every|first|second|one|another|no|cada|jede|y a|\d an?) )person(?:a|ne)?(?!\p{L})`, // English, French, Spanish, German, Italian
  String.raw`(?<!\p{L})(?:someone (?:from|on) (?:the|our) team|a (?:team|staff) member|quelqu['\u2019]un|un membre de (?:l['\u2019]|notre )\u00E9quipe|alguien|jemand(?:em|en)? aus (?:dem|unserem) team)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:human(?!e| resources)|humain|uman|operatore|osob|čov[ej]|mensch|mitarbeiter|pessoa|atendente|людин|особ|человек|людьми|сотрудник)`,
  "व्यक्ति|इंसान|ਵਿਅਕਤੀ|ਇਨਸਾਨ|担当者|スタッフ|人間|사람|상담원|직원|담당자|真人|人工客服|转人工|轉人工|شخص|إنسان|موظف",
].join("|"), "iu");
/** That no person writes, such as "not a real person", which offers none. */
const DENIES_PERSON = new RegExp([
  String.raw`(?<!\p{L})not (?:(?:talking|speaking|chatting) (?:to|with) )?(?:an? )?(?:real |actual )?(?:person|human)`,
  String.raw`(?<!\p{L})pas (?:(?:\u00E0|avec) )?(?:une? )?(?:vraie? |\u00EAtre )?(?:personne|humain)`,
  String.raw`(?<!\p{L})(?:(?:no|non|n\u00E3o) (?:(?:soy|sono|sou) )?(?:una? |uma )?(?:persona|human|umano|pessoa)|nisam (?:osoba|čovek)|kein(?:e|en)? (?:person|mensch)|не (?:человек|людина))`,
  "(?:इंसान|व्यक्ति) नहीं|(?:ਇਨਸਾਨ|ਵਿਅਕਤੀ) ਨਹੀਂ|사람이 아|不是真人|لست (?:شخص|إنسان)",
].join("|"), "giu");

/** Whether a first reply's start says both by itself: that an AI answers, and that a person can. An AI's name alone isn't enough: the business may sell or use one. */
function introduces(reply: string): boolean {
  const start = reply.slice(0, 300).replace(/[*_~]/g, "");
  return (namesAi(reply) || AI_NAME_ELSEWHERE.test(start)) && SPEAKS_FOR_ITSELF.test(start) && PERSON_NAME.test(start.replace(DENIES_PERSON, ""));
}

const WHATSAPP_FORM: ReplyForm = {
  write: whatsappMarks,
  labels: WHATSAPP_AI_LABELS,
  introduces,
  fits: (text) => text.length <= WHATSAPP_MESSAGE_MAX_CHARACTERS,
  // One message, and one unit of the replies' allowance, whatever its length.
  segments: () => 1,
};

/** A model's reply as a WhatsApp message (cleanReply): in WhatsApp's marks, and at most 1,600 characters. */
export function toWhatsAppText(reply: string, options: Omit<SmsTextOptions, "maxSegments"> = {}): SmsText {
  return cleanReply(reply, options, WHATSAPP_FORM);
}
