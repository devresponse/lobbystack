import { describe, expect, it } from "vitest";

import { alertWords } from "./alerts";

describe("an alert's words for its channel", () => {
  it("leaves a text's as they are, and an alert that doesn't say its channel", () => {
    expect(alertWords("sms", "New text conversation")).toBe("New text conversation");
    expect(alertWords(undefined, "New text conversation")).toBe("New text conversation");
  });

  it("names WhatsApp where the job's alerts say texts", () => {
    const said = (words: string) => alertWords("whatsapp", words);
    expect(said("New text conversation")).toBe("New WhatsApp conversation");
    expect(said("Your receptionist is answering a customer's texts. Open the inbox to read the conversation or take it over.")).toBe("Your receptionist is answering a customer's WhatsApp messages. Open the inbox to read the conversation or take it over.");
    expect(said("Someone texting the business asked to talk with a person. The receptionist told them someone from the team will text them back.")).toBe("Someone writing to the business on WhatsApp asked to talk with a person. The receptionist told them someone from the team will write back.");
    expect(said("The receptionist sent them no reply, so they haven't heard yet that someone will text them back.")).toBe("The receptionist sent them no reply, so they haven't heard yet that someone will write back.");
    expect(said("The receptionist booked an appointment for a customer who texted, but they can't be texted any more, as after a STOP, so its reply wasn't sent.")).toBe("The receptionist booked an appointment for a customer who wrote on WhatsApp, but they can't be written to any more, as after a STOP, so its reply wasn't sent.");
    expect(said("Text replies paused in a conversation")).toBe("WhatsApp replies paused in a conversation");
    expect(said("The receptionist wrote as many replies in one conversation as it may in an hour, so the customer's next texts wait for the team for up to an hour.")).toBe("The receptionist wrote as many replies in one conversation as it may in an hour, so the customer's next messages wait for the team for up to an hour.");
    expect(said("The receptionist stopped while it was writing a reply to a customer's text, so no reply was sent. It may already have acted on the text, such as booking an appointment or taking a message")).toBe("The receptionist stopped while it was writing a reply to a customer's WhatsApp message, so no reply was sent. It may already have acted on the message, such as booking an appointment or taking a message");
  });
});
