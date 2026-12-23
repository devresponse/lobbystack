import { estimateSmsSegments, SMS_OPT_OUT_FOOTER } from "@lobbystack/domain";
import { demoSnapshot, type BusinessContextSnapshot } from "@lobbystack/shared";
import { describe, expect, it } from "vitest";

import { reminderQuestion, TEXT_REMINDER_QUESTION, TEXT_REPLY_MAX_SEGMENTS, textAiRule, textCodeNote, textLanguage, toSmsText } from "./textReplies";
import { KnownWebAddresses } from "./webAddresses";

// What a reply to a text becomes before the reply job saves and sends it
// (docs/roadmap/sms-ai-replies.md#build-it-this-way).

const snapshot: BusinessContextSnapshot = {
  ...demoSnapshot,
  knowledgeSnippets: [{ id: "booking", title: "Booking online", content: "Book online at https://maple-clinic.ca/book. Our website is maple-clinic.ca.", tags: [], priority: 10 }],
};
const known = new KnownWebAddresses(snapshot);
const label = (locale: "en" | "fr" | "es" | "sr") => ({ businessName: "Maple Family Clinic", locale });

describe("toSmsText", () => {
  it("takes Markdown out and keeps the words", () => {
    const reply = "## Hours\n**Open** today from *9* to 5.\n- Monday: 9 to 5\n* Tuesday: 9 to 5\n```\ncode\n```\nSee [our booking page](https://maple-clinic.ca/book) or `call us`.\n> Quoted\n---\n[https://maple-clinic.ca/book](https://maple-clinic.ca/book)";
    expect(toSmsText(reply, { known }).text).toBe("Hours\nOpen today from 9 to 5.\nMonday: 9 to 5\nTuesday: 9 to 5\ncode\nSee our booking page https://maple-clinic.ca/book or call us.\nQuoted\nhttps://maple-clinic.ca/book");
  });

  it("keeps to the GSM-7 alphabet where it can, and never touches an accented letter", () => {
    const plain = toSmsText("We\u2019re open \u2014 see you soon\u2026 \u{1F60A} \u201CThanks!\u201D\u00A0Bye \u{1F44B}\u{1F3FD}");
    expect(plain.text).toBe("We're open - see you soon... \"Thanks!\" Bye");
    expect(plain.segments).toBe(1);
    expect(toSmsText("R\u00E9serv\u00E9 pour vous, \u00E0 bient\u00F4t. La fen\u00EAtre est ferm\u00E9e.").text).toBe("R\u00E9serv\u00E9 pour vous, \u00E0 bient\u00F4t. La fen\u00EAtre est ferm\u00E9e.");
  });

  it("keeps the addresses the business gave, as it wrote them, and takes the others out", () => {
    const cleaned = toSmsText("Book at https://maple-clinic.ca/book or maple-clinic.ca. Deals at https://made-up.example/deals today, or fake-clinic.ca. Email info@maple-clinic.ca and ask for Mr.Smith.", { known });
    expect(cleaned.text).toBe("Book at https://maple-clinic.ca/book or https://maple-clinic.ca. Deals at today, or. Email info@maple-clinic.ca and ask for Mr.Smith.");
    expect(cleaned.removedAddresses).toBe(2);
    // Chinese, Japanese and Korean put no space after an address.
    expect(toSmsText("\u8BF7\u8BBF\u95EEhttps://maple-clinic.ca/book\u9884\u7EA6\u3002\u6216 fake-clinic.ca\u3002", { known })).toMatchObject({ text: "\u8BF7\u8BBF\u95EEhttps://maple-clinic.ca/book \u9884\u7EA6\u3002\u6216 \u3002", removedAddresses: 1 });
    // A made-up site can have a name in those letters.
    for (const site of ["\u67AB\u53F6\u8BCA\u6240.\u4E2D\u56FD", "\u4F8B\u3048.jp", "pay-\u67AB\u53F6.com"]) expect(toSmsText(`Pay at https://${site}/pay today.`, { known }), site).toMatchObject({ text: "Pay at today.", removedAddresses: 1 });
  });

  it("leaves every address without a list of the business's", () => {
    expect(toSmsText("See https://made-up.example/deals.").text).toBe("See https://made-up.example/deals.");
  });

  it("names the business's AI assistant at the start of a first reply that didn't, in the customer's interface language", () => {
    expect(toSmsText("Hi! We're open until 5.", { aiLabel: label("en") })).toMatchObject({ text: "Maple Family Clinic's AI assistant: Hi! We're open until 5.", labeled: true });
    expect(toSmsText("Bonjour, j'ai une place demain.", { aiLabel: label("fr") }).text).toBe("Assistant IA de Maple Family Clinic : Bonjour, j'ai une place demain.");
    expect(toSmsText("Hola, tenemos citas ma\u00F1ana.", { aiLabel: label("es") }).text).toBe("Asistente de IA de Maple Family Clinic: Hola, tenemos citas ma\u00F1ana.");
    expect(toSmsText("Zdravo, imamo termin sutra.", { aiLabel: label("sr") }).text).toBe("AI asistent firme Maple Family Clinic: Zdravo, imamo termin sutra.");
  });

  it("leaves a first reply that already says it's an AI as it is", () => {
    for (const reply of [
      "Hi, I'm Maple Family Clinic's AI assistant. We're open until 5.",
      "Bonjour, ici l'assistant IA de la clinique.",
      "Hola, soy el asistente virtual de la cl\u00EDnica.",
      "Hola, soy el asistente de IA de la cl\u00EDnica.",
      "Hi, I'm an AI answering for Maple Family Clinic.",
      "Bonjour, je suis une IA qui r\u00E9pond pour la clinique.",
      "Hi, this is the clinic's virtual receptionist (AI).",
    ]) {
      expect(toSmsText(reply, { aiLabel: label("en") })).toMatchObject({ text: reply, labeled: false });
    }
  });

  it("labels a first reply where AI or IA means something else, as a vet's artificial insemination", () => {
    for (const reply of ["Yes, we offer AI for cattle on weekdays.", "Oui, nous faisons l'IA des vaches en semaine.", "J'ai une place demain, et AI sessions start at 9."]) {
      expect(toSmsText(reply, { aiLabel: label("en") })).toMatchObject({ labeled: true });
    }
  });

  it("cuts a long reply at the end of the last sentence that fits in 4 segments", () => {
    const sentences = Array.from({ length: 20 }, (_, index) => `This is sentence number ${index + 1} of the reply.`).join(" ");
    const gsm = toSmsText(sentences);
    expect(gsm.cut).toBe(true);
    expect(gsm.text.endsWith(".")).toBe(true);
    expect(gsm.text.length).toBeLessThanOrEqual(612);
    expect(estimateSmsSegments(gsm.text)).toBeLessThanOrEqual(TEXT_REPLY_MAX_SEGMENTS);
    expect(gsm.segments).toBe(estimateSmsSegments(gsm.text));
    // One letter outside GSM-7 puts the whole text in UCS-2, at 67 characters a segment.
    const ucs2 = toSmsText(sentences.replace("reply", "fen\u00EAtre"));
    expect(ucs2.text.length).toBeLessThanOrEqual(268);
    expect(ucs2.text.endsWith(".")).toBe(true);
    expect(ucs2.segments).toBeLessThanOrEqual(TEXT_REPLY_MAX_SEGMENTS);
  });

  it("ends a sentence only at marks before a space, a line break or the end, never inside a word", () => {
    const filler = Array.from({ length: 20 }, (_, index) => `sentence ${index + 1} is here`).join(", ");
    expect(toSmsText(`Ask Mr.Smith at 8.30 tomorrow!!! Can you come?! Then ${filler}.`, { maxSegments: 1 })).toMatchObject({ text: "Ask Mr.Smith at 8.30 tomorrow!!! Can you come?!", cut: true });
  });

  it("reads a long run of marks that ends no sentence in one pass", () => {
    // Each mark was once a fresh start for the sentence search, so 60,000 took seconds.
    const marks = `Wow${"!".repeat(60_000)}a. We're open until 5.`;
    const started = performance.now();
    const cut = toSmsText(marks);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(cut).toMatchObject({ text: `Wow${"!".repeat(606)}...`, cut: true });
  });

  it("cuts a sentence too long to fit at its last word that does", () => {
    const cut = toSmsText(Array.from({ length: 200 }, () => "word").join(" "));
    expect(cut.text.endsWith("word...")).toBe(true);
    expect(cut.segments).toBeLessThanOrEqual(TEXT_REPLY_MAX_SEGMENTS);
  });

  it("ends a Chinese or Japanese sentence at its own mark, which no space follows", () => {
    // 67 UCS-2 characters a segment, so 268 in all.
    const chinese = "我们周一至周五上午九点到下午六点营业。周六开门吗？开门！".repeat(12);
    const japanese = "診療時間は午前九時から午後五時までです。".repeat(14);
    for (const reply of [chinese, japanese]) {
      expect(reply.length).toBeGreaterThan(268);
      for (const options of [{}, { aiLabel: label("en") }]) {
        const sms = toSmsText(reply, options);
        const words = sms.text.replace("Maple Family Clinic's AI assistant: ", "");
        expect(sms).toMatchObject({ cut: true, segments: TEXT_REPLY_MAX_SEGMENTS });
        expect(reply.startsWith(words)).toBe(true);
        expect(words).toMatch(/[。！？]$/);
      }
    }
  });

  it("cuts inside a sentence when not even one of its words fits, so no reply comes out without its words", () => {
    // One sentence with commas alone, as Chinese is often written.
    const sentence = "周一至周五上午九点开门，请带上您的保险卡，".repeat(16);
    expect(toSmsText(sentence)).toMatchObject({ text: `${sentence.slice(0, 265)}...`, cut: true, segments: 4 });
    // On a first reply too, which was the AI label and nothing else.
    const first = "Maple Family Clinic's AI assistant: ";
    expect(toSmsText(sentence, { aiLabel: label("en") })).toMatchObject({ text: `${first}${sentence.slice(0, 265 - first.length)}...`, cut: true, labeled: true });
  });

  it("leaves a short reply whole", () => {
    expect(toSmsText("We're open until 5 today.")).toEqual({ text: "We're open until 5 today.", segments: 1, removedAddresses: 0, labeled: false, cut: false, links: 0 });
  });

  it("gives nothing for a reply with no words, and labels nothing", () => {
    expect(toSmsText("  \u{1F60A}  ", { aiLabel: label("en") })).toEqual({ text: "", segments: 0, removedAddresses: 0, labeled: false, cut: false, links: 0 });
  });
});

describe("toSmsText with package links", () => {
  const url = (letter: string) => `https://app.example.test/d/${letter.repeat(70)}`;
  const movein = { packageName: "Move-in package", url: url("a") };

  it("ends the reply with each link the receptionist shared, whole, on a line of its own after the words", () => {
    const sms = toSmsText("Here's the move-in package. The link works until January 19.", { known, links: [movein] });
    const text = `Here's the move-in package. The link works until January 19.\n\nMove-in package: ${url("a")}`;
    expect(sms).toEqual({ text, segments: estimateSmsSegments(text), removedAddresses: 0, labeled: false, cut: false, links: 1 });
  });

  it("texts each link once, keeps a package's name in GSM-7, and still takes out a link the model wrote itself", () => {
    const sms = toSmsText(`Here it is: ${url("b")}`, { known, links: [movein, { packageName: "Guide d\u2019achat", url: url("c") }, movein] });
    expect(sms.text).toBe(`Here it is:\n\nMove-in package: ${url("a")}\nGuide d'achat: ${url("c")}`);
    expect(sms).toMatchObject({ removedAddresses: 1, links: 2 });
  });

  it("cuts the words to leave room for the links, and never cuts a link", () => {
    const sentences = Array.from({ length: 20 }, (_, index) => `This is sentence number ${index + 1} of the reply.`).join(" ");
    const sms = toSmsText(sentences, { links: [movein, { packageName: "Price list", url: url("d") }] });
    expect(sms.cut).toBe(true);
    expect(sms.text.endsWith(`.\n\nMove-in package: ${url("a")}\nPrice list: ${url("d")}`)).toBe(true);
    expect(sms.segments).toBeLessThanOrEqual(TEXT_REPLY_MAX_SEGMENTS);
    expect(sms.segments).toBe(estimateSmsSegments(sms.text));
  });

  it("keeps only the links that fit in the reply's segments on their own", () => {
    const links = ["e", "f", "g", "h"].map((letter) => ({ packageName: `${letter.toUpperCase()} ${"package ".repeat(14).trim()}`, url: url(letter) }));
    const sms = toSmsText("Here they are.", { links });
    expect(sms.links).toBe(2);
    expect(sms.text).toContain(url("f"));
    expect(sms.text).not.toContain(url("g"));
    expect(sms.segments).toBeLessThanOrEqual(TEXT_REPLY_MAX_SEGMENTS);
  });

  it("labels a first reply that is only a link, so it still says it's an AI", () => {
    expect(toSmsText("", { aiLabel: label("en"), links: [movein] })).toMatchObject({ text: `Maple Family Clinic's AI assistant:\n\nMove-in package: ${url("a")}`, labeled: true, links: 1 });
  });

  it("keeps a first reply's AI label ahead of the links, leaving out a link it has no room for", () => {
    // Two of these lines fill 3 segments on their own, so the label leaves room for one.
    const links = ["e", "f"].map((letter) => ({ packageName: `${letter.toUpperCase()} ${"package ".repeat(14).trim()}`, url: url(letter) }));
    const sms = toSmsText("", { aiLabel: label("en"), links, maxSegments: 3 });
    expect(sms).toMatchObject({ text: `Maple Family Clinic's AI assistant:\n\n${links[0]!.packageName}: ${url("e")}`, labeled: true, links: 1 });
    expect(sms.segments).toBeLessThanOrEqual(3);
  });
});

describe("textLanguage", () => {
  it("tells English, French and Spanish apart by their common words", () => {
    expect(textLanguage("Yes, we're open Saturday from 9 to 1.")).toBe("en");
    expect(textLanguage("Oui, nous sommes ouverts samedi de 9 h à 13 h.")).toBe("fr");
    expect(textLanguage("Est-ce que vous êtes ouverts le samedi?")).toBe("fr");
    expect(textLanguage("Sí, estamos abiertos el sábado de 9 a 13 h y puede reservar por teléfono.")).toBe("es");
  });

  it("reads Spanish as Spanish, not French, though they share words such as de, la and que", () => {
    expect(textLanguage("Hola, ¿la clínica está abierta de 9 a 5?")).toBe("es");
    expect(textLanguage("Que la cita sea en la mañana, de ser posible.")).not.toBe("fr");
  });

  it("says nothing when the text has too few common words or mixes languages", () => {
    expect(textLanguage("OK")).toBeUndefined();
    expect(textLanguage("9 h - 13 h")).toBeUndefined();
    expect(textLanguage("Bonjour, yes please")).toBeUndefined();
  });
});

describe("textAiRule", () => {
  it("has the first reply say it's the business's AI assistant, and any reply when asked", () => {
    expect(textAiRule(demoSnapshot, true)).toContain("This is your first reply in this conversation: begin it by saying you're Maple Family Clinic's AI assistant");
    expect(textAiRule(demoSnapshot, false)).not.toContain("first reply");
    expect(textAiRule(demoSnapshot, false)).toContain("Whenever the customer asks whether they're texting with a person or a machine, say you're Maple Family Clinic's AI assistant.");
  });
});

describe("the reminder question", () => {
  it("ends with the opt-out line every appointment text ends with, in each language, and stays in GSM-7", () => {
    expect(TEXT_REMINDER_QUESTION).toBe(reminderQuestion("en"));
    expect(estimateSmsSegments(TEXT_REMINDER_QUESTION)).toBe(1);
    for (const locale of ["en", "fr", "es", "sr"] as const) {
      expect(reminderQuestion(locale).endsWith(` ${SMS_OPT_OUT_FOOTER[locale]}`)).toBe(true);
      // Two segments at most: one in English, two in the longer languages, never UCS-2's 70 characters a segment.
      expect(estimateSmsSegments(reminderQuestion(locale))).toBeLessThanOrEqual(2);
    }
  });

  it("goes after the words, before the links, and not after an empty reply or one that already asks", () => {
    expect(toSmsText("You're booked.", { question: TEXT_REMINDER_QUESTION })).toMatchObject({ text: `You're booked. ${TEXT_REMINDER_QUESTION}`, asked: true });
    expect(toSmsText("You're booked.", { question: TEXT_REMINDER_QUESTION, links: [{ packageName: "Move-in package", url: "https://app.example.test/d/a" }] }).text).toBe(`You're booked. ${TEXT_REMINDER_QUESTION}\n\nMove-in package: https://app.example.test/d/a`);
    expect(toSmsText("", { question: TEXT_REMINDER_QUESTION }).text).toBe("");
    expect(toSmsText(`Booked. ${TEXT_REMINDER_QUESTION}`, { question: TEXT_REMINDER_QUESTION }).text).toBe(`Booked. ${TEXT_REMINDER_QUESTION}`);
  });
});

describe("the reminder question beside words that don't leave it room", () => {
  // One letter outside GSM-7, such as ê, puts the whole text in UCS-2, where the French question leaves about 60 characters.
  it("is left out, so a booking's day and time are never cut for it", () => {
    for (const [locale, reply] of [
      ["fr", "Merci, François. Votre nettoyage est réservé le mardi 12 janvier à 14 h avec Dre Lee."],
      ["es", "Gracias, José. Su cita de limpieza está confirmada para el martes 12 de enero a las 2:00 p. m. con la Dra. Lee."],
      ["sr", "Odlično, Marija. Zakazali smo vam čišćenje zuba za utorak, 12. januar 2027. u 14:00 kod dr Lee."],
      ["en", "Thanks, François! Your cleaning with Dr. Lee is booked for Tuesday, January 12, 2027 at 2:00 PM."],
    ] as const) {
      const sms = toSmsText(reply, { aiLabel: label(locale), question: reminderQuestion(locale) });
      expect(sms, locale).toMatchObject({ cut: false, labeled: true });
      expect(sms.text.endsWith(reply), locale).toBe(true);
      expect(sms.asked, locale).toBeUndefined();
    }
  });

  it("is left out of a reply too long on its own as well, which keeps every sentence that fits", () => {
    const visit = "Votre nettoyage est réservé le mardi 12 janvier à 14 h avec Dre Lee.";
    const sms = toSmsText(`Merci, François. ${visit} ${"Apportez votre carte d'assurance maladie et vos radiographies. ".repeat(6)}`, { question: reminderQuestion("fr") });
    expect(sms).toMatchObject({ cut: true, segments: 4 });
    expect(sms.text).toContain(visit);
    expect(sms.text).not.toContain("STOP");
    expect(sms.asked).toBeUndefined();
  });

  it("takes no room from a package's link", () => {
    // The two links fit in 4 segments, and wouldn't beside the question.
    const links = ["a", "b"].map((letter) => ({ packageName: `${letter.toUpperCase()} ${"package ".repeat(14).trim()}`, url: `https://app.example.test/d/${letter.repeat(70)}` }));
    const sms = toSmsText("C'est fait.", { question: reminderQuestion("fr"), links });
    expect(sms).toMatchObject({ links: 2, cut: false });
    expect(sms.asked).toBeUndefined();
  });
});

describe("textCodeNote", () => {
  const condo = { id: "00000000-0000-4000-8000-0000000000a1", name: "Sample Street condo", description: "", isDefault: false };
  const desk = { id: "00000000-0000-4000-8000-0000000000a2", name: "Front desk", description: "", isDefault: true };

  it("tells a receptionist that its own sign's code or MLS® number means the text is about it", () => {
    expect(textCodeNote({ receptionist: condo, listing: true }, { receptionistId: condo.id, code: "K7M3QX", kind: "sign" })).toBe("The customer's text holds \"K7M3QX\", the code on your listing's signs, so they're texting about your listing. Don't ask which listing they mean.");
    expect(textCodeNote({ receptionist: condo, listing: true }, { receptionistId: condo.id, code: "R2891234", kind: "listing" })).toBe("The customer's text holds \"R2891234\", your listing's MLS® number, so they're texting about your listing. Don't ask which listing they mean.");
    expect(textCodeNote({ receptionist: desk }, { receptionistId: desk.id, code: "K7M3QX", kind: "sign" })).toBe("The customer's text holds \"K7M3QX\", the code on your signs, so they're texting about you.");
  });

  it("tells the default answering for a paused or archived one that the code is the one that brought them", () => {
    expect(textCodeNote({ receptionist: desk, listing: true }, { receptionistId: condo.id, code: "K7M3QX", kind: "sign" })).toBe("The customer's text holds \"K7M3QX\", the code on the sign that brought them here.");
    expect(textCodeNote({ receptionist: desk, listing: true }, { receptionistId: condo.id, code: "R2891234", kind: "listing" })).toBe("The customer's text holds \"R2891234\", the MLS® number of the listing that brought them here.");
  });

  it("says nothing without a code", () => {
    expect(textCodeNote({ receptionist: condo, listing: true }, undefined)).toBe("");
  });
});
