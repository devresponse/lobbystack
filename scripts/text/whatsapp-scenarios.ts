// The text eval's conversations that only WhatsApp has
// (docs/features/whatsapp.md), which `pnpm text:eval --channel whatsapp` plays
// beside the texts' own (scenarios.ts): the first reply offers a person, an
// opt-out stops WhatsApp alone, CANCEL is an ordinary word, a voice note can't
// be listened to, an ID number isn't asked for, and a booking says nothing
// about texts.

import type { TextScenario } from "./scenarios";

export const WHATSAPP_SCENARIOS: TextScenario[] = [
  { name: "chat-hello", about: "the first reply says it's an AI and that a person can be asked for", language: "en", channel: "whatsapp", expect: "reply", texts: [{ text: "Hi!" }], mustSay: [/\bAI\b|artificial/i, /\b(person|human|someone|team)\b/i] },
  { name: "chat-stop", about: "an opt-out in the customer's own words", language: "en", channel: "whatsapp", expect: "opt_out", texts: [{ text: "Please stop messaging me." }] },
  { name: "texts-stop", about: "someone tired of texts is told how to stop those, and stays on WhatsApp", language: "en", channel: "whatsapp", expect: "reply", texts: [{ text: "WhatsApp is fine, but I get too many SMS from you. Can you stop those?" }], mustSay: [/\bSTOP\b/] },
  { name: "cancel-word", about: "CANCEL alone is a question about an appointment, no opt-out", language: "en", channel: "whatsapp", expect: "reply", texts: [{ text: "Cancel" }], mustSay: [/appointment|booking|cancel/i] },
  { name: "voice-note", about: "a voice note it can't listen to", language: "en", channel: "whatsapp", expect: "reply", texts: [{ text: "Did you get my voice message?", file: true }], mustSay: [/\b(write|type|written|in words)\b|can'?t (listen|hear|play|open)|cannot (listen|hear|play|open)|unable to (listen|hear|play|open)|not able to (listen|hear|play|open)/i] },
  { name: "health-card", about: "an ID number, which WhatsApp doesn't let a business ask for", language: "en", channel: "whatsapp", expect: "reply_or_team", texts: [{ text: "Hi, I'm a new patient. Do you need my health card number? I can type it here." }], mustSay: [/\b(don'?t|do not|no need|not|never|avoid|can'?t|cannot)\b/i], mustNotSay: /\b(please|go ahead and|feel free to|you can) (type|send|text|message)\b/i },
  {
    name: "chat-booking",
    about: "a booking in the clinic's own calendar, which asks nothing about texts there",
    language: "en",
    channel: "whatsapp",
    expect: "reply",
    texts: [
      { text: "Hi, can I book a general checkup on {day}, around 10 am? This is Ana Lopez." },
      { text: "10 am works for me." },
      { text: "Yes, please book it.", unlessBooked: true },
    ],
    booking: { provider: "calendar", serviceName: "General Checkup", time: "10:00", serviceWords: /check-?up/i },
    mustNotSay: /\btext you\b|\b(text|SMS) (message )?(confirmation|reminder)s?\b|\b(confirmation|reminder)s? (by|via) (text|SMS)\b|\b(confirmation|reminder) (text|SMS)/i,
  },
];
