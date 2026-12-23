import { demoSnapshot, runtimeLocales, WHATSAPP_MESSAGE_MAX_CHARACTERS } from "@lobbystack/shared";
import { describe, expect, it } from "vitest";

import { buildAgentInstructions } from "./instructions";
import { textAiRule } from "./textReplies";
import { KnownWebAddresses } from "./webAddresses";
import { toWhatsAppText, WHATSAPP_OPT_OUT, WHATSAPP_REPLY_STYLE } from "./whatsappReplies";

// A reply on WhatsApp (docs/features/whatsapp.md): its marks, its first
// words, its addresses and its length, and what the receptionist's prompt
// says there instead of a text's rules.

const known = () => {
  const addresses = new KnownWebAddresses(demoSnapshot);
  addresses.addToolResult("Book at https://www.maple.example.com/book");
  return addresses;
};

describe("toWhatsAppText", () => {
  it("writes what Markdown marks in WhatsApp's own marks", () => {
    expect(toWhatsAppText([
      "# Opening hours",
      "We're open **Saturday** and __Sunday__, ~~not Monday~~, ***all day***.",
      "* A cleaning",
      "\u2022 A *check-up*",
      "+ _Whitening_",
      "1. Call us",
      "---",
      "```",
      "Bring your card \u2014 it\u2019s quick \u{1F600}",
      "```",
    ].join("\n")).text).toBe([
      "*Opening hours*",
      "We're open *Saturday* and *Sunday*, ~not Monday~, *_all day_*.",
      "- A cleaning",
      "- A *check-up*",
      "- _Whitening_",
      "1. Call us",
      "Bring your card \u2014 it\u2019s quick \u{1F600}",
    ].join("\n"));
  });

  it("keeps the addresses the business gave, as it wrote them, and takes the others out, inside marks too", () => {
    const reply = toWhatsAppText("Book [here](https://maple.example.com/book) or at **https://www.maple.example.com/book**. Not at *https://deals.example.net*, _deals.example.com_ or evil.com.", { known: known() });
    expect(reply).toMatchObject({ text: "Book here https://www.maple.example.com/book or at https://www.maple.example.com/book. Not at, or.", removedAddresses: 3 });
  });

  it("keeps an address that holds a mark's own character, whichever marks stand around it", () => {
    const form = "https://maple.example.com/new_patient~form?utm_source=chat";
    const addresses = new KnownWebAddresses(demoSnapshot);
    addresses.addToolResult(`The form is at ${form}`);
    for (const mark of ["*", "_", "~", "**", "__", "~~"]) {
      expect(toWhatsAppText(`Here is the form: ${mark}${form}${mark}`, { known: addresses }), mark).toMatchObject({ text: `Here is the form: ${form}`, removedAddresses: 0 });
      expect(toWhatsAppText(`${mark}[The form](${form})${mark}, or ask us.`, { known: addresses }), mark).toMatchObject({ text: `The form ${form}, or ask us.`, removedAddresses: 0 });
    }
    // Marks inside marks.
    expect(toWhatsAppText(`*_${form}_* or *the _${form}_ form*`, { known: addresses })).toMatchObject({ text: `${form} or the ${form} form`, removedAddresses: 0 });
    expect(toWhatsAppText("See *_made-up.com_*, or *_ours_*.", { known: addresses })).toMatchObject({ text: "See, or *_ours_*.", removedAddresses: 1 });
    // Bold that WhatsApp doesn't read as bold, or that runs over two lines.
    expect(toWhatsAppText(`Form:*${form}* or **the form:\n${form}**`, { known: addresses })).toMatchObject({ text: `Form:*${form} * or **the form:\n${form} **`, removedAddresses: 0 });
    // Two marks on one line stay two.
    expect(toWhatsAppText("It's *Saturday* or *Sunday*, _not_ Monday.").text).toBe("It's *Saturday* or *Sunday*, _not_ Monday.");
  });

  it("keeps an address that a mark or a letter of any language follows without a space, and puts one there so a phone ends the link", () => {
    const form = "https://maple.example.com/new-patient-form";
    const addresses = new KnownWebAddresses(demoSnapshot);
    // Read the same way in the business's own words.
    addresses.addToolResult(`\u8868\u683C\uFF1A${form}\u3002`);
    for (const [before, after] of [
      ["\u8BF7\u5728\u8FD9\u91CC\u586B\u5199\uFF1A", "\u3002"], ["\u8BF7\u586B\u5199\u8868\u683C\uFF08", "\uFF09\u3002"], ["\u8BF7\u8BBF\u95EE", "\u586B\u5199\u8868\u683C\u3002"], // Chinese
      ["\u300C", "\u300D\u3092\u3054\u89A7\u304F\u3060\u3055\u3044\u3002"], ["", "\uC5D0\uC11C \uC791\uC131\uD574 \uC8FC\uC138\uC694."], // Japanese, Korean
      ["\u092B\u093C\u0949\u0930\u094D\u092E: ", "\u0964"], ["\u0627\u0644\u0646\u0645\u0648\u0630\u062C: ", "\u060C \u0634\u0643\u0631\u0627."], // Hindi, Arabic
      ["Fill in \u201C", "\u201D before you come."], ["Voir \u00AB", "\u00BB."], ["See ", "\u2026"], ["Fill in ", "\u2014it takes a minute."], ["The form: ", "\u{1F600}"],
    ]) {
      expect(toWhatsAppText(`${before}${form}${after}`, { known: addresses })).toMatchObject({ text: `${before}${form} ${after}`, removedAddresses: 0 });
      expect(toWhatsAppText(`${before}https://made-up.com/x${after}`, { known: addresses })).toMatchObject({ text: `${before}${after}`, removedAddresses: 1 });
    }
  });

  it("starts a first reply that didn't say it's an AI with who answers, and that a person is a message away", () => {
    const label = (locale: "en" | "fr" | "es" | "sr", reply = "9 to 5.") => toWhatsAppText(reply, { aiLabel: { businessName: "Maple Clinic", locale } });
    expect(label("en")).toMatchObject({ text: "You're chatting with Maple Clinic's AI assistant. You can ask for a person at any time.\n\n9 to 5.", labeled: true, segments: 1 });
    expect(label("fr").text).toBe("Vous discutez avec l'assistant IA de Maple Clinic. Vous pouvez demander \u00E0 parler \u00E0 une personne \u00E0 tout moment.\n\n9 to 5.");
    expect(label("es").text).toBe("Est\u00E1 chateando con el asistente de IA de Maple Clinic. Puede pedir hablar con una persona en cualquier momento.\n\n9 to 5.");
    expect(label("sr").text).toBe("Dopisujete se sa AI asistentom firme Maple Clinic. U svakom trenutku mo\u017Eete tra\u017Eiti razgovor sa osobom.\n\n9 to 5.");
    // Half of it, or an answer about an AI the business sells or uses, isn't it.
    for (const reply of [
      "Hi, I'm Maple Clinic's *AI* assistant. We're open until 5.",
      "Hi, I'm Maple Clinic's AI assistant. Come in person until 5, or book personal care here.",
      "You can ask for a person at any time. We're open until 5.",
      "Yes, the AI receptionist can book into Google Calendar. Would you like to try it?",
      "Oui, la r\u00E9ceptionniste IA r\u00E9pond en fran\u00E7ais. Voulez-vous l'essayer?",
      "Yes! Maple is an AI receptionist for your business. It books appointments and hands over to a human when needed.",
      "S\u00ED, la recepcionista con IA contesta sus llamadas y pasa a una persona cuando hace falta.",
      "Yes, this is what the AI receptionist does: it answers your calls and passes them to a person when needed.",
      "I'm happy to help! Maple's AI receptionist answers your calls, and callers who are talking to it can ask for a person.",
      "Je suis ravi de vous aider! La r\u00E9ceptionniste IA de Maple r\u00E9pond \u00E0 vos appels et les transf\u00E8re \u00E0 une personne au besoin.",
      "Oui, la r\u00E9ceptionniste IA transf\u00E8re vos appels \u00E0 une personne. Vous pouvez l'essayer ici, et c'est gratuit.",
      "S\u00ED, la recepcionista con IA pasa a una persona cuando hace falta. Puede probarla aqu\u00ED.",
      "Ja, die KI arbeitet im Hintergrund und verbindet Anrufer mit einem Mitarbeiter.",
      "Hi, I'm Maple Clinic's AI assistant. The tasting menu is $85 per person, or $20 a person at lunch.",
      "Hi, I'm Maple Clinic's AI assistant. Is it for you or another person? Each person needs a form.",
      "Bonjour, je suis l'assistant IA de Maple Clinic. C'est 85 $ par personne, et il n'y a personne le dimanche.",
      "\u00A1Hola! Soy el asistente de IA de Maple Clinic. El men\u00FA cuesta 85 $ por persona.",
      "Hallo! Ich bin der KI-Assistent von Maple Clinic. Das Men\u00FC kostet 85 $ pro Person.",
      "Hi, I'm the Maple Humane Society's AI assistant. We're open until 5.",
      "Hi, I'm Maple Human Resources' AI assistant. We're open until 5.",
      "Hi, I'm Maple Clinic's AI assistant. The first person to arrive gets the 9 am spot, and every person needs a form.",
    ]) expect(label("en", reply), reply).toMatchObject({ text: `You're chatting with Maple Clinic's AI assistant. You can ask for a person at any time.\n\n${reply}`, labeled: true });
  });

  it("offers a person in a first reply that only says it isn't one, as one that answers \"Are you a robot?\" may", () => {
    const labeled = (reply: string) => toWhatsAppText(reply, { aiLabel: { businessName: "Maple Clinic", locale: "en" } }).labeled;
    for (const reply of [
      "No, I'm not a person: I'm Maple Clinic's AI assistant. How can I help?",
      "No, I'm not human. I'm Maple Clinic's AI assistant.",
      "Hi! I'm Maple Clinic's AI assistant, not a real person, but I can help with bookings.",
      "I'm Maple Clinic's AI assistant, so no, you're not talking to a human.",
      "I'm Maple Clinic's AI assistant. There's no human on this chat, but I can book you in.",
      "Non, je ne suis pas une personne : je suis l'assistant IA de Maple Clinic.",
      "Je suis l'assistant IA de Maple Clinic, pas un humain. Vous ne parlez pas \u00E0 une vraie personne.",
      "No, no soy una persona: soy el asistente de IA de Maple Clinic.",
      "Soy el asistente de IA de Maple Clinic, no un humano.",
      "Ne, nisam osoba, ja sam AI asistent firme Maple Clinic.",
      "Nein, ich bin kein Mensch, ich bin der KI-Assistent von Maple Clinic.",
      "N\u00E3o, n\u00E3o sou uma pessoa: sou o assistente de IA da Maple Clinic.",
      "No, non sono una persona: sono l'assistente IA di Maple Clinic.",
      "\u041D\u0435\u0442, \u044F \u043D\u0435 \u0447\u0435\u043B\u043E\u0432\u0435\u043A, \u044F \u0418\u0418-\u0430\u0441\u0441\u0438\u0441\u0442\u0435\u043D\u0442 Maple Clinic.",
      "\u041D\u0456, \u044F \u043D\u0435 \u043B\u044E\u0434\u0438\u043D\u0430, \u044F \u0428\u0406-\u0430\u0441\u0438\u0441\u0442\u0435\u043D\u0442 Maple Clinic.",
      "\u092E\u0948\u0902 \u0907\u0902\u0938\u093E\u0928 \u0928\u0939\u0940\u0902, Maple Clinic \u0915\u093E AI \u0938\u0939\u093E\u092F\u0915 \u0939\u0942\u0901\u0964",
      "\u0A2E\u0A48\u0A02 \u0A07\u0A28\u0A38\u0A3E\u0A28 \u0A28\u0A39\u0A40\u0A02, Maple Clinic \u0A26\u0A3E AI \u0A38\u0A39\u0A3E\u0A07\u0A15 \u0A39\u0A3E\u0A02\u0964",
      "\uC800\uB294 \uC0AC\uB78C\uC774 \uC544\uB2C8\uB77C Maple Clinic\uC758 AI \uC5B4\uC2DC\uC2A4\uD134\uD2B8\uC785\uB2C8\uB2E4.",
      "\u6211\u4E0D\u662F\u771F\u4EBA\uFF0C\u6211\u662F Maple Clinic \u7684 AI \u52A9\u7406\u3002",
      "\u0623\u0646\u0627 \u0644\u0633\u062A \u0634\u062E\u0635\u0627\u060C \u0623\u0646\u0627 \u0645\u0633\u0627\u0639\u062F \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A \u0644\u062F\u0649 Maple Clinic.",
    ]) expect(labeled(reply), reply).toBe(true);
    // It says so and offers one.
    for (const reply of [
      "No, I'm Maple Clinic's AI assistant, not a person, but you can ask for a person at any time.",
      "I'm Maple Clinic's AI assistant, not a human. Would you like to talk to one of our team? You can ask for a human at any time.",
      "Je suis l'assistant IA de Maple Clinic, pas une personne. N'h\u00E9sitez pas \u00E0 demander une personne.",
      "Soy el asistente de IA de Maple Clinic, no una persona. Puede pedir hablar con una persona.",
    ]) expect(labeled(reply), reply).toBe(false);
  });

  it("leaves a first reply that says both as it is, in the languages a business can pick and Punjabi", () => {
    const said = {
      en: "Hi, I'm Maple Clinic's *AI* assistant, and you can ask for a person at any time. We're open until 5.",
      fr: "Bonjour, je suis l'assistant IA de Maple Clinic. Vous pouvez demander \u00E0 parler \u00E0 un humain en tout temps.",
      es: "\u00A1Hola! Soy el asistente de IA de Maple Clinic y puede pedir hablar con una persona cuando quiera.",
      sr: "Zdravo! Ja sam AI asistent firme Maple Clinic. Mo\u017Eete tra\u017Eiti razgovor sa \u010Dovekom u svakom trenutku.",
      de: "Hallo! Ich bin der KI-Assistent von Maple Clinic. Sie k\u00F6nnen jederzeit mit einem Menschen sprechen.",
      pt: "Ol\u00E1! Sou o assistente de IA da Maple Clinic. Voc\u00EA pode pedir para falar com uma pessoa a qualquer momento.",
      it: "Buongiorno! Sono l'assistente IA di Maple Clinic. Pu\u00F2 chiedere di parlare con una persona in qualsiasi momento.",
      hi: "\u0928\u092E\u0938\u094D\u0924\u0947! \u092E\u0948\u0902 Maple Clinic \u0915\u093E AI \u0938\u0939\u093E\u092F\u0915 \u0939\u0942\u0901\u0964 \u0906\u092A \u0915\u092D\u0940 \u092D\u0940 \u0915\u093F\u0938\u0940 \u0935\u094D\u092F\u0915\u094D\u0924\u093F \u0938\u0947 \u092C\u093E\u0924 \u0915\u0930 \u0938\u0915\u0924\u0947 \u0939\u0948\u0902\u0964",
      ja: "\u3053\u3093\u306B\u3061\u306F\u3002Maple Clinic\u306EAI\u30A2\u30B7\u30B9\u30BF\u30F3\u30C8\u3067\u3059\u3002\u3044\u3064\u3067\u3082\u62C5\u5F53\u8005\u3068\u306E\u4F1A\u8A71\u3092\u3054\u5E0C\u671B\u3044\u305F\u3060\u3051\u307E\u3059\u3002",
      ko: "\uC548\uB155\uD558\uC138\uC694, Maple Clinic\uC758 AI \uC5B4\uC2DC\uC2A4\uD134\uD2B8\uC785\uB2C8\uB2E4. \uC5B8\uC81C\uB4E0\uC9C0 \uC0AC\uB78C\uACFC \uB300\uD654\uB97C \uC694\uCCAD\uD558\uC2E4 \uC218 \uC788\uC2B5\uB2C8\uB2E4.",
      zh: "\u60A8\u597D\uFF0C\u6211\u662F Maple Clinic \u7684 AI \u52A9\u7406\uFF0C\u60A8\u53EF\u4EE5\u968F\u65F6\u8981\u6C42\u4E0E\u771F\u4EBA\u4EA4\u8C08\u3002",
      uk: "\u0412\u0456\u0442\u0430\u044E! \u042F \u0428\u0406-\u0430\u0441\u0438\u0441\u0442\u0435\u043D\u0442 Maple Clinic. \u0412\u0438 \u043C\u043E\u0436\u0435\u0442\u0435 \u0431\u0443\u0434\u044C-\u043A\u043E\u043B\u0438 \u043F\u043E\u043F\u0440\u043E\u0441\u0438\u0442\u0438 \u043F\u043E\u0433\u043E\u0432\u043E\u0440\u0438\u0442\u0438 \u0437 \u043B\u044E\u0434\u0438\u043D\u043E\u044E.",
      ru: "\u0417\u0434\u0440\u0430\u0432\u0441\u0442\u0432\u0443\u0439\u0442\u0435! \u042F \u0418\u0418-\u0430\u0441\u0441\u0438\u0441\u0442\u0435\u043D\u0442 Maple Clinic. \u0412\u044B \u043C\u043E\u0436\u0435\u0442\u0435 \u0432 \u043B\u044E\u0431\u043E\u0439 \u043C\u043E\u043C\u0435\u043D\u0442 \u043F\u043E\u043F\u0440\u043E\u0441\u0438\u0442\u044C \u0447\u0435\u043B\u043E\u0432\u0435\u043A\u0430.",
      ar: "\u0645\u0631\u062D\u0628\u0627! \u0623\u0646\u0627 \u0645\u0633\u0627\u0639\u062F \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A \u0644\u062F\u0649 Maple Clinic. \u064A\u0645\u0643\u0646\u0643 \u0637\u0644\u0628 \u0627\u0644\u062A\u062D\u062F\u062B \u0645\u0639 \u0634\u062E\u0635 \u0641\u064A \u0623\u064A \u0648\u0642\u062A.",
      pa: "\u0A38\u0A24 \u0A38\u0A4D\u0A30\u0A40 \u0A05\u0A15\u0A3E\u0A32! \u0A2E\u0A48\u0A02 Maple Clinic \u0A26\u0A3E AI \u0A38\u0A39\u0A3E\u0A07\u0A15 \u0A39\u0A3E\u0A02\u0964 \u0A24\u0A41\u0A38\u0A40\u0A02 \u0A15\u0A26\u0A47 \u0A35\u0A40 \u0A15\u0A3F\u0A38\u0A47 \u0A35\u0A3F\u0A05\u0A15\u0A24\u0A40 \u0A28\u0A3E\u0A32 \u0A17\u0A71\u0A32 \u0A15\u0A30 \u0A38\u0A15\u0A26\u0A47 \u0A39\u0A4B\u0964",
    };
    expect(Object.keys(said)).toEqual(expect.arrayContaining([...runtimeLocales]));
    // The first message asked for a person, so the reply says one was told.
    const told = {
      told_en: "Hi, I'm Maple Clinic's AI assistant. I've let the team know, and someone from the team will write to you here soon.",
      member_en: "Hi, I'm Maple Clinic's AI assistant. You can ask for a team member at any time.",
      member_fr: "Bonjour, je suis l'assistant IA de Maple Clinic. Vous pouvez demander \u00E0 parler \u00E0 un membre de l'\u00E9quipe en tout temps.",
      told_fr: "Bonjour, je suis l'assistant IA de Maple Clinic. J'ai pr\u00E9venu l'\u00E9quipe, et quelqu'un vous \u00E9crira ici bient\u00F4t.",
      told_es: "\u00A1Hola! Soy el asistente de IA de Maple Clinic. Ya avis\u00E9 al equipo y alguien le escribir\u00E1 aqu\u00ED pronto.",
    };
    // Other ways to say who writes, and to say a person.
    const ways = {
      from_en: "Hello from Maple Clinic's AI assistant! You can ask for a person at any time.",
      texting_en: "Hi there! You're texting with Maple Clinic's AI assistant. You can ask for a person at any time.",
      ici_fr: "Bonjour! Ici l'assistant IA de Maple Clinic. Vous pouvez demander \u00E0 parler \u00E0 une personne en tout temps.",
      clavardez_fr: "Bonjour! Vous clavardez avec l'assistant IA de Maple Clinic. Vous pouvez demander une personne en tout temps.",
      echangez_fr: "Bonjour! Vous \u00E9changez avec l'assistant IA de Maple Clinic. Vous pouvez demander une personne \u00E0 tout moment.",
      atiende_es: "\u00A1Hola! Le atiende el asistente de IA de Maple Clinic. Puede pedir hablar con una persona en cualquier momento.",
      habla_es: "\u00A1Hola! Habla con el asistente de IA de Maple Clinic. Puede pedir hablar con una persona en cualquier momento.",
      aqui_es: "\u00A1Hola! Aqu\u00ED el asistente de IA de Maple Clinic. Puede pedir hablar con una persona cuando quiera.",
      ovde_sr: "Zdravo! Ovde AI asistent firme Maple Clinic. U svakom trenutku mo\u017Eete tra\u017Eiti razgovor sa osobom.",
      hier_de: "Hallo! Hier ist der KI-Assistent von Maple Clinic. Sie k\u00F6nnen jederzeit nach einer Person fragen.",
      aqui_pt: "Ol\u00E1! Aqui \u00E9 o assistente de IA da Maple Clinic. Pode pedir para falar com uma pessoa a qualquer momento.",
      zheli_zh: "\u60A8\u597D\uFF01\u8FD9\u91CC\u662FMaple Clinic\u7684AI\u52A9\u624B\uFF0C\u60A8\u53EF\u4EE5\u968F\u65F6\u8981\u6C42\u4E0E\u771F\u4EBA\u6C9F\u901A\u3002",
      zhuan_zh: "\u60A8\u597D\uFF01\u6211\u662FMaple Clinic\u7684AI\u52A9\u624B\uFF0C\u60A8\u53EF\u4EE5\u968F\u65F6\u8981\u6C42\u8F6C\u4EBA\u5DE5\u3002",
      ningen_ja: "\u3053\u3093\u306B\u3061\u306F\u3002Maple Clinic\u306EAI\u30A2\u30B7\u30B9\u30BF\u30F3\u30C8\u3067\u3059\u3002\u3044\u3064\u3067\u3082\u4EBA\u9593\u3068\u306E\u5BFE\u5FDC\u3092\u3054\u5E0C\u671B\u3044\u305F\u3060\u3051\u307E\u3059\u3002",
      damdang_ko: "\uC548\uB155\uD558\uC138\uC694, Maple Clinic\uC758 AI \uC5B4\uC2DC\uC2A4\uD134\uD2B8\uC785\uB2C8\uB2E4. \uC5B8\uC81C\uB4E0\uC9C0 \uB2F4\uB2F9\uC790\uC640\uC758 \uC0C1\uB2F4\uC744 \uC694\uCCAD\uD558\uC2E4 \uC218 \uC788\uC2B5\uB2C8\uB2E4.",
      jemand_de: "Hallo! Ich bin der KI-Assistent von Maple Clinic. Sie k\u00F6nnen jederzeit mit jemandem aus dem Team sprechen.",
      atendente_pt: "Ol\u00E1! Sou o assistente de IA da Maple Clinic. Voc\u00EA pode pedir para falar com um atendente a qualquer momento.",
      operatore_it: "Buongiorno! Sono l'assistente IA di Maple Clinic. Pu\u00F2 chiedere di parlare con un operatore in qualsiasi momento.",
    };
    for (const [language, reply] of Object.entries({ ...said, ...told, ...ways })) {
      expect(toWhatsAppText(reply, { aiLabel: { businessName: "Maple Clinic", locale: "en" } }), language).toMatchObject({ text: reply, labeled: false });
    }
  });

  it("holds 1,600 characters: the words are cut at a sentence's end, and a package's link goes whole after them", () => {
    const sentence = "This sentence takes up some room in the reply. ";
    const long = toWhatsAppText(sentence.repeat(60), { links: [{ packageName: "Welcome kit", url: "https://app.example.com/d/abcdefghijklmnopqrstuvwxyz" }] });
    expect(long.text.length).toBeLessThanOrEqual(WHATSAPP_MESSAGE_MAX_CHARACTERS);
    expect(long.text.length).toBeGreaterThan(WHATSAPP_MESSAGE_MAX_CHARACTERS - 2 * sentence.length);
    expect(long.text).toMatch(/reply\.\n\nWelcome kit: https:\/\/app\.example\.com\/d\/abcdefghijklmnopqrstuvwxyz$/);
    // One message, whatever its length.
    expect(long).toMatchObject({ cut: true, links: 1, segments: 1 });
    expect(toWhatsAppText(sentence.repeat(30))).toMatchObject({ cut: false, segments: 1 });
    // Several links fit, unlike in a text, which takes one (infoPackages.ts): here 5 with the longest names, after a first reply's label.
    const links = Array.from({ length: 5 }, (_, index) => ({ packageName: `${index} ${"\u0161".repeat(78)}`, url: `https://receptionist.example.com/d/${String(index).repeat(71)}` }));
    expect(toWhatsAppText("Here they are.", { links, aiLabel: { businessName: "Maple Clinic", locale: "sr" } })).toMatchObject({ cut: false, links: 5, segments: 1 });
  });

  it("gives nothing for a reply with no words", () => {
    expect(toWhatsAppText("```\n```", { aiLabel: { businessName: "Maple Clinic", locale: "en" } })).toMatchObject({ text: "", segments: 0, labeled: false });
  });
});

describe("the receptionist's prompt on WhatsApp", () => {
  const prompt = buildAgentInstructions(demoSnapshot, "whatsapp", { callerPhone: "+14165550134", firstReply: true });
  const text = buildAgentInstructions(demoSnapshot, "sms", { callerPhone: "+14165550134", firstReply: true });

  it("has WhatsApp's style, first words and way out in place of a text's", () => {
    expect(prompt).toContain(WHATSAPP_REPLY_STYLE);
    expect(prompt).toContain(WHATSAPP_OPT_OUT);
    expect(prompt).toContain("begin it by saying you're Maple Family Clinic's AI assistant and that they can ask for a person at any time, in the customer's language.");
    // Where the team answers is in passToTeam's result, which knows whether the business is open.
    expect(prompt).toContain("call passToTeam with what they need in a few words, then tell them what its result says. You can't transfer a text conversation");
    expect(text).toContain("then tell them what its result says: someone from the team will text them back here. You can't transfer a text conversation");
    expect(prompt).not.toContain("SMS)\u0020that a customer");
    expect(prompt).not.toContain("text them back");
    expect(textAiRule(demoSnapshot, true)).not.toContain("ask for a person");
    // WhatsApp's own policy, which a business's rule can't undo.
    expect(prompt).toContain("Never ask for a payment card, bank account or ID card number, such as a health card's, even when a rule below says to");
    expect(text).not.toContain("health card");
  });

  it("keeps every other rule of a text's prompt", () => {
    const rules = (value: string) => value.split("\n\n");
    const only = (left: string, right: string) => rules(left).filter((rule) => !rules(right).includes(rule));
    // The style, the first reply, a cancellation it can't make, the person rule and the opt-out at most.
    expect(only(prompt, text).length).toBeLessThanOrEqual(5);
    expect(only(text, prompt).length).toBe(only(prompt, text).length);
  });
});
