import { describe, expect, it } from "vitest";

import { isTextKeyword, isWhatsAppStart, isWhatsAppStop, whatsappStopReply } from "./keywords";

describe("opting out of WhatsApp", () => {
  it("takes STOP and its kin, in any case, with accents and punctuation, and only as the whole message", () => {
    for (const body of ["STOP", "stop", " Stop! ", "Arrêt", "ARRET.", "opt out", "Opt-Out", "Unsubscribe", "stopall"]) expect(isWhatsAppStop(body), body).toBe(true);
    for (const body of ["Please stop", "stop by at 3?", "", "👍", "arrêter la réservation"]) expect(isWhatsAppStop(body), body).toBe(false);
  });

  it("leaves the words only a text's rules name to the receptionist, as cancel is mostly about an appointment", () => {
    for (const body of ["Cancel", "END", "quit", "Revoke", "Help", "Aide", "Start"]) expect(isWhatsAppStop(body), body).toBe(false);
  });

  it("knows the words that bring messages back", () => {
    for (const body of ["START", "start.", "Unstop", "subscribe"]) expect(isWhatsAppStart(body), body).toBe(true);
    expect(isWhatsAppStart("Let's start Monday")).toBe(false);
  });

  it("reads a message by its own channel's words", () => {
    expect(isTextKeyword({ channel: "sms", body: "Cancel" })).toBe(true);
    expect(isTextKeyword({ channel: "whatsapp", body: "Cancel" })).toBe(false);
    expect(isTextKeyword({ channel: "whatsapp", body: "STOP" })).toBe(true);
    // Only what a customer who opted out writes brings messages back, so START is no keyword by itself.
    expect(isTextKeyword({ channel: "whatsapp", body: "Start" })).toBe(false);
  });

  it("confirms in the customer's language", () => {
    expect(whatsappStopReply("en")).toMatch(/^You won't get any more messages .*START/);
    expect(whatsappStopReply("fr")).toMatch(/^Vous ne recevrez plus de messages .*START/);
  });
});
