import { describe, expect, it } from "vitest";

import { parseWhatsAppAddress, WHATSAPP_MESSAGE_MAX_CHARACTERS, WHATSAPP_WINDOW_MS, whatsappAddress, whatsappChatUrl, whatsappWindowOpen } from "./whatsapp";

describe("parseWhatsAppAddress", () => {
  it("reads the phone number of a customer who shares it", () => {
    expect(parseWhatsAppAddress("whatsapp:+16045550199")).toEqual({ phone: "+16045550199" });
    expect(parseWhatsAppAddress(" whatsapp:+447700900123 ")).toEqual({ phone: "+447700900123" });
  });

  it("reads the user ID of a customer who doesn't", () => {
    expect(parseWhatsAppAddress("whatsapp:CA.13491208655302741918")).toEqual({ userId: "CA.13491208655302741918" });
    const longest = `US.${"a1B2".repeat(32)}`;
    expect(parseWhatsAppAddress(`whatsapp:${longest}`)).toEqual({ userId: longest });
  });

  it("refuses anything else, such as a text's bare number", () => {
    for (const value of ["+16045550199", "whatsapp:", "whatsapp:+", "whatsapp:+0123456789", "whatsapp:16045550199", "whatsapp:CA.", "whatsapp:C.123", "whatsapp:CA.12 34", "whatsapp:CA-13491208655302741918", `whatsapp:CA.${"9".repeat(129)}`, "messenger:123", "", null, undefined]) {
      expect(parseWhatsAppAddress(value)).toBeNull();
    }
  });
});

describe("whatsappAddress", () => {
  it("is what Twilio sends to and from, for a number or a user ID", () => {
    expect(whatsappAddress("+16045550199")).toBe("whatsapp:+16045550199");
    expect(whatsappAddress("CA.13491208655302741918")).toBe("whatsapp:CA.13491208655302741918");
  });
});

describe("whatsappWindowOpen", () => {
  const wrote = new Date("2026-12-21T18:00:00.000Z");

  it("is open for 24 hours after the customer's last message", () => {
    expect(WHATSAPP_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
    expect(whatsappWindowOpen(wrote, new Date("2026-12-21T18:00:01.000Z"))).toBe(true);
    expect(whatsappWindowOpen(wrote, new Date("2026-12-22T17:59:59.000Z"))).toBe(true);
    expect(whatsappWindowOpen(wrote, new Date("2026-12-22T18:00:00.000Z"))).toBe(false);
  });

  it("is closed for a customer who never wrote", () => {
    expect(whatsappWindowOpen(null, wrote)).toBe(false);
  });
});

describe("whatsappChatUrl", () => {
  it("opens a chat with the number, with what to write filled in", () => {
    expect(whatsappChatUrl("+16045550100")).toBe("https://wa.me/16045550100");
    expect(whatsappChatUrl("+16045550100", "K7M3QX ")).toBe("https://wa.me/16045550100?text=K7M3QX%20");
  });
});

describe("a WhatsApp message", () => {
  it("is as long as Twilio takes", () => {
    expect(WHATSAPP_MESSAGE_MAX_CHARACTERS).toBe(1_600);
  });
});
