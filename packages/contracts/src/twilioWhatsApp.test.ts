import { describe, expect, it } from "vitest";

import { twilioInboundMedia, twilioWhatsAppInboundSchema } from "./index";

// Twilio's webhook for a WhatsApp message (docs/features/whatsapp.md): the
// same fields as a text's, with whatsapp: before both addresses, the name of
// the customer's WhatsApp profile and, for a customer who shares no phone
// number, WhatsApp's own ID of up to 128 characters after its country.

const SID = `SM${"0123456789abcdef".repeat(2)}`;
const message = { MessageSid: SID, From: "whatsapp:+16045550111", To: "whatsapp:+16045550199", Body: "Are you open Sunday?" };

describe("twilioWhatsAppInboundSchema", () => {
  it("keeps the addresses, the words, the profile's name and the customer's WhatsApp ID", () => {
    expect(twilioWhatsAppInboundSchema.parse({ ...message, ProfileName: "Ana 🌷", WaId: "16045550111", ExternalUserId: "whatsapp:CA.1A2B3C", NumMedia: "0", ChannelMetadata: "{}" }))
      .toEqual({ ...message, ProfileName: "Ana 🌷", WaId: "16045550111", ExternalUserId: "whatsapp:CA.1A2B3C", NumMedia: 0 });
  });

  it("takes an address as long as a customer's WhatsApp ID, which a text's never is", () => {
    const longest = `whatsapp:CA.${"A1b2".repeat(32)}`;
    expect(longest).toHaveLength(140);
    expect(twilioWhatsAppInboundSchema.parse({ ...message, From: longest, ExternalUserId: longest })).toMatchObject({ From: longest, ExternalUserId: longest });
    expect(twilioWhatsAppInboundSchema.safeParse({ ...message, From: `${longest}x` }).success).toBe(false);
  });

  it("takes a message with no words, as a voice note or a shared place has", () => {
    const { Body: _words, ...wordless } = message;
    expect(twilioWhatsAppInboundSchema.parse({ ...wordless, Latitude: "49.2827", Longitude: "-123.1207", Address: "800 Robson St", Label: "Robson Square" }))
      .toEqual({ ...message, Body: "", Latitude: "49.2827", Longitude: "-123.1207", Address: "800 Robson St", Label: "Robson Square" });
  });

  it("refuses a message without its SID or either address", () => {
    const refused = (fields: Record<string, unknown>) => twilioWhatsAppInboundSchema.safeParse(fields).error?.issues.map((issue) => issue.path.join("."));
    const { MessageSid: _sid, ...noSid } = message;
    const { To: _to, ...noNumber } = message;
    expect(refused(noSid)).toEqual(["MessageSid"]);
    expect(refused(noNumber)).toEqual(["To"]);
    expect(twilioWhatsAppInboundSchema.safeParse({ ...noSid, SmsSid: SID }).success).toBe(true);
  });

  it("has its files read as a text's are", () => {
    const sid = `ME${"c3".repeat(16)}`;
    expect(twilioInboundMedia({ MessageSid: SID, NumMedia: "1", MediaUrl0: `https://api.twilio.com/2010-04-01/Accounts/AC${"ab".repeat(16)}/Messages/${SID}/Media/${sid}`, MediaContentType0: "audio/ogg; codecs=opus" })).toEqual([{ sid, contentType: "audio/ogg" }]);
  });
});
