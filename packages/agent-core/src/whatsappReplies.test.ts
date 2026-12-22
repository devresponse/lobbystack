import { demoSnapshot, WHATSAPP_MESSAGE_MAX_CHARACTERS } from "@lobbystack/shared";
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

  it("starts a first reply that didn't say it's an AI with who answers, and that a person is a message away", () => {
    const label = (locale: "en" | "fr" | "es" | "sr", reply = "9 to 5.") => toWhatsAppText(reply, { aiLabel: { businessName: "Maple Clinic", locale } });
    expect(label("en")).toMatchObject({ text: "You're chatting with Maple Clinic's AI assistant. You can ask for a person at any time.\n\n9 to 5.", labeled: true, segments: 1 });
    expect(label("fr").text).toBe("Vous discutez avec l'assistant IA de Maple Clinic. Vous pouvez demander \u00E0 parler \u00E0 une personne \u00E0 tout moment.\n\n9 to 5.");
    expect(label("es").text).toContain("asistente de IA de Maple Clinic");
    expect(label("sr").text).toContain("AI asistentom firme Maple Clinic");
    expect(label("en", "Hi, I'm Maple Clinic's *AI* assistant. We're open until 5.")).toMatchObject({ text: "Hi, I'm Maple Clinic's *AI* assistant. We're open until 5.", labeled: false });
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
    expect(prompt).toContain("someone from the team will write to them here.");
    expect(prompt).not.toContain("SMS)\u0020that a customer");
    expect(prompt).not.toContain("text them back");
    expect(textAiRule(demoSnapshot, true)).not.toContain("ask for a person");
  });

  it("keeps every other rule of a text's prompt", () => {
    const rules = (value: string) => value.split("\n\n");
    const only = (left: string, right: string) => rules(left).filter((rule) => !rules(right).includes(rule));
    // The style, the first reply, a cancellation it can't make, the person rule and the opt-out at most.
    expect(only(prompt, text).length).toBeLessThanOrEqual(5);
    expect(only(text, prompt).length).toBe(only(prompt, text).length);
  });
});
