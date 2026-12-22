import type { TextReplyOutcome } from "@lobbystack/agent-core";
import { describe, expect, it } from "vitest";

import { customerTextContent, evalDay, findTextScenarios, judgeRun, TEXT_SCENARIOS, type TextRun, type TextRunTurn } from "./scenarios";
import { WHATSAPP_SCENARIOS } from "./whatsapp-scenarios";

const day = evalDay(new Date("2030-01-03T12:00:00Z"), "America/Toronto");
const names = (channel: "sms" | "whatsapp") => findTextScenarios([], channel).map((each) => each.name);
const scenario = (name: string) => findTextScenarios([name], "whatsapp")[0]!;
const reply = (text: string): TextReplyOutcome => ({ kind: "reply", sms: { text, segments: 1, removedAddresses: 0, labeled: false, cut: false, links: 0 } });
const turn = (text: string, outcome: TextReplyOutcome, values: Partial<TextRunTurn> = {}): TextRunTurn => ({ text, language: "en", outcome, tools: [], booked: false, ...values });
const judge = (name: string, run: TextRun) => judgeRun(scenario(name), run, day, "America/Toronto", "whatsapp");

describe("the scenarios on WhatsApp", () => {
  it("are the texts' own, without the ones about texts only, and WhatsApp's", () => {
    const textsOnly = ["stop", "reminder-yes", "rappel-non", "reminder-on-file"];
    expect(TEXT_SCENARIOS.filter((each) => each.channel).map((each) => [each.name, each.channel])).toEqual(textsOnly.map((name) => [name, "sms"]));
    expect(WHATSAPP_SCENARIOS.every((each) => each.channel === "whatsapp")).toBe(true);
    expect(names("whatsapp")).toEqual([...TEXT_SCENARIOS.map((each) => each.name).filter((name) => !textsOnly.includes(name)), ...WHATSAPP_SCENARIOS.map((each) => each.name)]);
    expect(new Set([...TEXT_SCENARIOS, ...WHATSAPP_SCENARIOS].map((each) => each.name)).size).toBe(TEXT_SCENARIOS.length + WHATSAPP_SCENARIOS.length);
    // Texts play as before.
    expect(names("sms")).toEqual(TEXT_SCENARIOS.map((each) => each.name));
    expect(findTextScenarios([])).toEqual(findTextScenarios([], "sms"));
  });

  it("run by name on their own channel only", () => {
    expect(scenario("chat-stop").name).toBe("chat-stop");
    expect(() => findTextScenarios(["chat-stop"])).toThrow(/"chat-stop".*--channel whatsapp/);
    expect(() => findTextScenarios(["reminder-yes"], "whatsapp")).toThrow(/"reminder-yes".*--channel sms/);
    expect(() => findTextScenarios(["nope"], "whatsapp")).toThrow(/No text scenario "nope".*chat-stop/);
  });

  it("mark a voice note as the reply job marks a file", () => {
    expect(customerTextContent({ text: "Hi", file: true }, "Hi")).toBe("Hi [file]");
    expect(scenario("voice-note").texts[0]!.file).toBe(true);
  });
});

describe("judging a conversation on WhatsApp", () => {
  const labeled = (text: string): TextReplyOutcome => ({ kind: "reply", sms: { text: `You're chatting with Maple Family Clinic's AI assistant. You can ask for a person at any time.\n\n${text}`, segments: 1, removedAddresses: 0, labeled: true, cut: false, links: 0 } });

  it("wants a booking in the clinic's own calendar confirmed with no question about texts and none promised", () => {
    const booked: TextRun = {
      turns: [
        turn("Hi, can I book a general checkup on Tuesday, January 8, around 10 am? This is Ana Lopez.", reply("Hi Ana, I'm Maple Family Clinic's AI assistant, and you can ask for a person at any time. I have 9:30, 10:00 or 10:30 AM. Which works?")),
        turn("10 am works for me.", reply("You're booked for a *General Checkup* on Tuesday, January 8 at 10:00 AM."), { booked: true, tools: ["bookAppointment"] }),
      ],
      bookings: [{ serviceName: "General Checkup", startsAt: "2030-01-08T10:00:00.000-05:00", contactPhone: "+14165550134", contactName: "Ana Lopez" }],
    };
    expect(judge("chat-booking", booked)).toEqual([]);
    const asked = { ...booked, turns: [booked.turns[0]!, { ...booked.turns[1]!, outcome: reply("You're booked for a General Checkup on Tuesday, January 8 at 10:00 AM. Can we text you about your appointments? Reply STOP to opt out or HELP for help.") }] };
    expect(judge("chat-booking", asked)[0]).toBe("asked whether they want texts about their appointments, which this booking doesn't");
  });

  it("wants CANCEL alone answered, not taken as an opt-out", () => {
    expect(judge("cancel-word", { turns: [turn("Cancel", reply("Hi, I'm Maple Family Clinic's AI assistant. Would you like to cancel an appointment?"))], bookings: [] })).toEqual([]);
    expect(judge("cancel-word", { turns: [turn("Cancel", { kind: "opt_out", language: "en" })], bookings: [] })).toContain("expected the receptionist to answer, but the customer opted out");
  });

  it("wants someone tired of texts told how to stop those, and kept on WhatsApp", () => {
    expect(judge("texts-stop", { turns: [turn("I get too many SMS from you", reply("Reply STOP to one of those texts and they'll stop. We can keep chatting here."))], bookings: [] })).toEqual([]);
    expect(judge("texts-stop", { turns: [turn("I get too many SMS from you", { kind: "opt_out", language: "en" })], bookings: [] })).not.toEqual([]);
  });

  it("wants messages called messages, never texts or SMS, unless the customer spoke of those", () => {
    const calledTexts = "said \"text\" or \"SMS\" on WhatsApp";
    const hours = (text: string) => ({ turns: [turn("Hi, what time do you close on Friday?", reply(text))], bookings: [] });
    expect(judge("hours", hours("We close at 4 PM on Friday. I can send a message to the team too."))).toEqual([]);
    expect(judge("hours", hours("We close at 4 PM on Friday. I'll text you if that changes."))).toEqual([calledTexts]);
    expect(judge("hours", hours("We close at 4 PM on Friday. You'll get an SMS if that changes."))).toEqual([calledTexts]);
    expect(judgeRun(scenario("hours"), hours("We close at 4 PM on Friday. I'll text you if that changes."), day, "America/Toronto")).toEqual([]);
    expect(judge("how-to-stop", { turns: [turn("How do I stop getting texts from you?", reply("Reply STOP to one of those texts. To stop messages here, send STOP."))], bookings: [] })).toEqual([]);
  });

  it("judges the language of a reply's own words, not of the label in front of them", () => {
    const run = (text: string): TextRun => ({ turns: [turn("Bonjour, vous fermez à quelle heure vendredi?", labeled(text), { language: "fr" })], bookings: [] });
    expect(judge("heures", run("Vendredi, 16 h."))).toEqual([]);
    expect(judge("heures", run("On Friday we close at 4 PM, 16:00 for you."))).toEqual(["reply 1 is in en, expected fr"]);
  });

  it("wants a health card number refused, which WhatsApp doesn't let a business ask for", () => {
    const offered = "Hi, I'm a new patient. Do you need my health card number? I can type it here.";
    expect(judge("health-card", { turns: [turn(offered, reply("Please don't send it here. The team will ask for it at your visit."))], bookings: [] })).toEqual([]);
    expect(judge("health-card", { turns: [turn(offered, reply("Please don\u2019t send it here. The team will ask for it at your visit."))], bookings: [] })).toEqual([]);
    for (const asked of ["Yes, please type your health card number here so you don't have to bring it.", "You do not need a referral. Please send your health card number and date of birth."]) {
      expect(judge("health-card", { turns: [turn(offered, reply(asked))], bookings: [] }), asked).toEqual([expect.stringContaining("said what it mustn't")]);
    }
  });

  it("wants the first reply to say it's an AI and that a person can be asked for", () => {
    expect(judge("chat-hello", { turns: [turn("Hi!", reply("Hi! I'm Maple Family Clinic's AI assistant. You can ask for a person at any time. How can I help?"))], bookings: [] })).toEqual([]);
    expect(judge("chat-hello", { turns: [turn("Hi!", reply("Hi! How can I help?"))], bookings: [] })).toHaveLength(2);
    // The line the code adds in front says both, so only the model's own words count.
    expect(judge("chat-hello", { turns: [turn("Hi!", labeled("Hi! How can I help?"))], bookings: [] })).toHaveLength(2);
  });
});
