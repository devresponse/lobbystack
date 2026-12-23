import { demoSnapshot, type BusinessContextSnapshot } from "@lobbystack/shared";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lobbystack/domain", async (importOriginal) => ({ ...await importOriginal<typeof import("@lobbystack/domain")>(), searchKnowledgeEvidence: vi.fn() }));

import { searchKnowledgeEvidence } from "@lobbystack/domain";
import { createTextReplyWriter, TEXT_MEDIA_NOTE, TEXT_PICTURES_NOTE, TEXT_UNSEEN_MEDIA_NOTE, writeTextReply, type TextReplyWritingInput } from "./textReplyWriter";
import type { BookingHooks } from "./tools";
import { WHATSAPP_REPLY_STYLE, WHATSAPP_VOICE_NOTE } from "./whatsappReplies";

// The receptionist writing a text's reply, with a scripted model: what it is
// given, what the text tools tell the reply job, and how the reply is cleaned.

type LanguageModelV4CallOptions = Parameters<MockLanguageModelV4["doGenerate"]>[0];
type LanguageModelV4GenerateResult = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;

const usage = { inputTokens: { total: 900, noCache: 900, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 20, text: 20, reasoning: undefined } };
const toolCall = (toolName: string, input: unknown): LanguageModelV4GenerateResult => ({ content: [{ type: "tool-call", toolCallId: `call_${toolName}`, toolName, input: JSON.stringify(input) }], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] });
const reply = (text: string): LanguageModelV4GenerateResult => ({ content: text ? [{ type: "text", text }] : [], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] });

/** A model that answers each call with the next scripted step, or throws what a step throws. */
function scriptedModel(steps: Array<LanguageModelV4GenerateResult | Error>) {
  const calls: LanguageModelV4CallOptions[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async (call) => {
      calls.push(call);
      const step = steps[calls.length - 1];
      if (!step) throw new Error("The model was called more times than scripted.");
      if (step instanceof Error) throw step;
      return step;
    },
  });
  return { model, calls };
}

const snapshot: BusinessContextSnapshot = { ...demoSnapshot, knowledgeSnippets: [] };
const passage = (title: string, content: string) => ({ chunkId: title, documentId: title, title, content, sourceUrl: null, sourceRevision: 1, sequence: 0 });

function input(values: Partial<TextReplyWritingInput> = {}): TextReplyWritingInput {
  return {
    context: { domain: { db: {} as never }, snapshot, conversationId: "00000000-0000-4000-8000-0000000000c1", callerPhone: "+14165550134" },
    history: [{ role: "user", content: "Hi, Ana here" }, { role: "assistant", content: "Hello Ana! How can I help?" }, { role: "user", content: "How do I sign up?" }],
    firstReply: true,
    hasMedia: false,
    ...values,
  };
}

afterEach(() => { vi.mocked(searchKnowledgeEvidence).mockReset(); });

describe("writeTextReply", () => {
  it("runs the receptionist on the text conversation and cleans its reply into a first text", async () => {
    vi.mocked(searchKnowledgeEvidence).mockResolvedValueOnce({ matches: [passage("Sign up", "Create your account at https://www.maple.example.com/signup.")], mode: "hybrid", outcome: "found", durationMs: 1 } as never);
    const { model, calls } = scriptedModel([
      toolCall("searchKnowledge", { query: "sign up" }),
      reply("Create your **account** at https://www.maple.example.com/signup, or at https://maple-deals.example.net/promo."),
    ]);

    const writing = await writeTextReply(model, input());

    // The model reads the conversation as texts and has the text tools, not the chat's or a call's.
    expect(calls[0]!.prompt.filter((message) => message.role !== "system")).toEqual([
      { role: "user", content: [{ type: "text", text: "Hi, Ana here" }], providerOptions: undefined },
      { role: "assistant", content: [{ type: "text", text: "Hello Ana! How can I help?" }], providerOptions: undefined },
      { role: "user", content: [{ type: "text", text: "How do I sign up?" }], providerOptions: undefined },
    ]);
    expect(calls[0]!.tools?.map((tool) => tool.name)).toEqual(expect.arrayContaining(["optOutOfTexts", "passToTeam", "searchKnowledge"]));
    expect(calls[0]!.tools?.map((tool) => tool.name)).not.toContain("requestTeamMember");
    // Plain text, the AI label in front, and only the address a tool gave.
    expect(writing.outcome).toEqual({ kind: "reply", sms: { text: "Maple Family Clinic's AI assistant: Create your account at https://www.maple.example.com/signup, or at.", segments: 1, removedAddresses: 1, labeled: true, cut: false, links: 0 } });
    expect(writing.failure).toBeUndefined();
    expect(writing.toolNames).toEqual(["searchKnowledge"]);
    // Looking something up acts on nothing.
    expect(writing.acted).toBe(false);
    expect(writing.finishReason).toBe("stop");
    expect(writing.usage).toMatchObject({ inputTokens: 1800, outputTokens: 40 });
    expect(writing.trace).toMatchObject({ input: "Customer: Hi, Ana here\nReceptionist: Hello Ana! How can I help?\nCustomer: How do I sign up?", output: expect.stringContaining("AI assistant") });
    expect(writing.trace.steps).toHaveLength(2);
    expect(writing.trace.instructions).toContain("This is your first reply in this conversation");
  });

  it("adds no label to a later reply, or to a first one that says it's an AI", async () => {
    const later = await writeTextReply(scriptedModel([reply("We're open until 5.")]).model, input({ firstReply: false }));
    expect(later.outcome).toMatchObject({ kind: "reply", sms: { text: "We're open until 5.", labeled: false } });
    const said = await writeTextReply(scriptedModel([reply("Hi, I'm Maple Family Clinic's AI assistant. We're open until 5.")]).model, input());
    expect(said.outcome).toMatchObject({ kind: "reply", sms: { text: "Hi, I'm Maple Family Clinic's AI assistant. We're open until 5.", labeled: false } });
  });

  it("puts the label in the reply's language, else the customer's, else the business's", async () => {
    const french = { ...snapshot, defaultLocale: "fr" as const };
    // A French reply to a French text, for a business set up in English: the label in French too.
    const inFrench = await writeTextReply(scriptedModel([reply("Oui, nous sommes ouverts samedi de 9 h à 13 h.")]).model, input({ history: [{ role: "user", content: "Bonjour, êtes-vous ouverts samedi?" }] }));
    expect(inFrench.outcome).toMatchObject({ kind: "reply", sms: { text: "Assistant IA de Maple Family Clinic : Oui, nous sommes ouverts samedi de 9 h à 13 h.", labeled: true } });
    // An English reply for a business set up in French: the label in English.
    const inEnglish = await writeTextReply(scriptedModel([reply("Yes, we're open Saturday from 9 to 1.")]).model, input({ context: { ...input().context, snapshot: french }, history: [{ role: "user", content: "Are you open on Saturday?" }] }));
    expect(inEnglish.outcome).toMatchObject({ kind: "reply", sms: { text: "Maple Family Clinic's AI assistant: Yes, we're open Saturday from 9 to 1.", labeled: true } });
    // A reply too short to tell: the customer's texts since the last reply decide.
    const short = await writeTextReply(scriptedModel([reply("9 h à 13 h.")]).model, input({ history: [{ role: "assistant", content: "Hello! How can I help?" }, { role: "user", content: "Est-ce que vous êtes ouverts le samedi?" }] }));
    expect(short.outcome).toMatchObject({ kind: "reply", sms: { text: "Assistant IA de Maple Family Clinic : 9 h à 13 h.", labeled: true } });
    // Neither tells: the business's language, as before.
    const neither = await writeTextReply(scriptedModel([reply("9 h - 13 h")]).model, input({ context: { ...input().context, snapshot: french }, history: [{ role: "user", content: "Samedi?" }] }));
    expect(neither.outcome).toMatchObject({ kind: "reply", sms: { text: "Assistant IA de Maple Family Clinic : 9 h - 13 h", labeled: true } });
  });

  it("opts the customer out instead of replying when they ask, with the confirmation in their language", async () => {
    const { model } = scriptedModel([toolCall("optOutOfTexts", { language: "fr" }), reply("C'est noté.")]);
    const writing = await writeTextReply(model, input({ history: [{ role: "user", content: "Arrêtez de m'écrire, s'il vous plaît" }] }));
    expect(writing.outcome).toEqual({ kind: "opt_out", language: "fr" });
    expect(writing.toolNames).toEqual(["optOutOfTexts"]);
  });

  it("passes the conversation to the team with the reply, or without one when the model wrote nothing", async () => {
    const withReply = await writeTextReply(scriptedModel([toolCall("passToTeam", { reason: "A question about a bill" }), reply("Someone from the team will text you back here soon.")]).model, input({ firstReply: false }));
    expect(withReply.outcome).toEqual({ kind: "reply", sms: expect.objectContaining({ text: "Someone from the team will text you back here soon." }), passToTeam: { reason: "A question about a bill" } });
    const silent = await writeTextReply(scriptedModel([toolCall("passToTeam", {}), reply("")]).model, input());
    expect(silent.outcome).toEqual({ kind: "reply", sms: expect.objectContaining({ text: "", segments: 0 }), passToTeam: {} });
    // The text tools only note what the customer asked for: the job acts on it with the reply.
    expect([withReply.acted, silent.acted]).toEqual([false, false]);
  });

  it("tells the receptionist about a picture it can't see", async () => {
    const { model, calls } = scriptedModel([reply("I can't open pictures here. Could you describe it?")]);
    await writeTextReply(model, input({ hasMedia: true }));
    expect(JSON.stringify(calls[0]!.prompt)).toContain(TEXT_MEDIA_NOTE);
    const plain = scriptedModel([reply("Sure.")]);
    await writeTextReply(plain.model, input());
    expect(JSON.stringify(plain.calls[0]!.prompt)).not.toContain(TEXT_MEDIA_NOTE);
  });

  it("shows the receptionist the pictures the customer texted, on their last text, at low detail, and keeps only their marks in the trace", async () => {
    const { model, calls } = scriptedModel([reply("Yes, that's our new patient form.")]);
    const photo = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7]);
    const screenshot = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]);
    const writing = await writeTextReply(model, input({
      history: [{ role: "user", content: "Hi [picture]" }, { role: "assistant", content: "Hello! How can I help?" }, { role: "user", content: "Is this the right form? [picture]" }],
      pictures: [{ data: photo, mediaType: "image/jpeg" }, { data: screenshot, mediaType: "image/png" }],
    }));
    const users = calls[0]!.prompt.filter((message) => message.role === "user");
    // An earlier text's picture isn't sent again: only those since the last reply, on the text being answered.
    expect(users[0]!.content).toEqual([{ type: "text", text: "Hi [picture]" }]);
    expect(users[1]!.content).toEqual([
      { type: "text", text: "Is this the right form? [picture]" },
      expect.objectContaining({ type: "file", mediaType: "image/jpeg", data: { type: "data", data: photo }, providerOptions: { openai: { imageDetail: "low" } } }),
      expect.objectContaining({ type: "file", mediaType: "image/png", data: { type: "data", data: screenshot }, providerOptions: { openai: { imageDetail: "low" } } }),
    ]);
    const prompt = JSON.stringify(calls[0]!.prompt.filter((message) => message.role === "system"));
    expect(prompt).toContain(TEXT_PICTURES_NOTE);
    expect(prompt).not.toContain(TEXT_MEDIA_NOTE);
    expect(writing.outcome).toMatchObject({ kind: "reply", sms: { text: expect.stringContaining("new patient form") } });
    expect(writing.trace.input).toBe("Customer: Hi [picture]\nReceptionist: Hello! How can I help?\nCustomer: Is this the right form? [picture]");
    expect(JSON.stringify(writing.trace)).not.toMatch(/"data"|255,216|137,80/);
  });

  it("tells the receptionist, where it looks at pictures, about what it couldn't open, never that it can't open pictures", async () => {
    const system = (calls: ReadonlyArray<{ prompt: ReadonlyArray<{ role: string }> }>) => JSON.stringify(calls[0]!.prompt.filter((message) => message.role === "system"));
    // A file beside a picture it sees.
    const beside = scriptedModel([reply("Thanks for the photo.")]);
    await writeTextReply(beside.model, input({ history: [{ role: "user", content: "[picture] [file]" }], hasMedia: true, pictures: [{ data: new Uint8Array([1, 2, 3]), mediaType: "image/webp" }] }));
    expect(system(beside.calls)).toContain(TEXT_PICTURES_NOTE);
    expect(system(beside.calls)).toContain(TEXT_UNSEEN_MEDIA_NOTE);
    expect(system(beside.calls)).not.toContain(TEXT_MEDIA_NOTE);
    // A picture that couldn't be loaded: none to see, and still not "I can't open pictures".
    const unloaded = scriptedModel([reply("Sorry, I couldn't open that picture. Could you describe it?")]);
    await writeTextReply(unloaded.model, input({ history: [{ role: "user", content: "[picture]" }], hasMedia: true, pictures: [] }));
    expect(system(unloaded.calls)).toContain(TEXT_UNSEEN_MEDIA_NOTE);
    expect(system(unloaded.calls)).not.toContain(TEXT_PICTURES_NOTE);
    expect(system(unloaded.calls)).not.toContain(TEXT_MEDIA_NOTE);
    expect(unloaded.calls[0]!.prompt.filter((message) => message.role === "user")[0]!.content).toEqual([{ type: "text", text: "[picture]" }]);
  });

  it("fails without a reply when the model writes nothing, the provider refuses or time runs out", async () => {
    const empty = await writeTextReply(scriptedModel([reply("")]).model, input());
    expect(empty.outcome).toEqual({ kind: "failed", reason: "empty_reply" });
    expect(empty.failure?.category).toBe("no_reply");

    const refusal = new APICallError({ message: "Project does not have access to model gpt-6-luna.", url: "https://api.openai.com/v1/responses", requestBodyValues: {}, statusCode: 403, isRetryable: false });
    const refused = await writeTextReply(scriptedModel([refusal]).model, input());
    expect(refused.outcome).toEqual({ kind: "failed", reason: "generation_failed" });
    expect(refused.failure).toMatchObject({ category: "provider_auth", providerErrorStatus: 403 });
    expect(refused.usage).toMatchObject({ latencyMs: expect.any(Number) });

    const slow = new MockLanguageModelV4({ doGenerate: async ({ abortSignal }) => await new Promise((_resolve, reject) => { abortSignal?.addEventListener("abort", () => reject(abortSignal.reason as Error)); }) });
    const timedOut = await writeTextReply(slow, input({ timeoutMs: 20 }));
    expect(timedOut.outcome).toEqual({ kind: "failed", reason: "generation_timeout" });
  });

  it("never throws: a reply it can't even start writing comes back failed, so the job tells the team", async () => {
    const broken = Object.defineProperty({ ...snapshot }, "displayName", { get: () => { throw new Error("The snapshot can't be read."); } });
    const { model, calls } = scriptedModel([reply("Hello!")]);
    const writing = await writeTextReply(model, input({ context: { ...input().context, snapshot: broken } }));
    expect(writing.outcome).toEqual({ kind: "failed", reason: "generation_failed" });
    expect(writing.failure).toBeDefined();
    expect(writing.acted).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("still acts on an opt-out or a request for a person the model heard before it failed", async () => {
    const failure = new APICallError({ message: "Overloaded", url: "https://api.openai.com/v1/responses", requestBodyValues: {}, statusCode: 503, isRetryable: false });
    const optOut = await writeTextReply(scriptedModel([toolCall("optOutOfTexts", {}), failure]).model, input());
    expect(optOut.outcome).toEqual({ kind: "opt_out", language: "en" });
    expect(optOut.failure?.category).toBe("provider_unavailable");
    expect(optOut.toolNames).toEqual(["optOutOfTexts"]);

    const person = await writeTextReply(scriptedModel([toolCall("passToTeam", { reason: "Billing" }), failure]).model, input());
    expect(person.outcome).toEqual({ kind: "reply", sms: expect.objectContaining({ text: "" }), passToTeam: { reason: "Billing" } });
  });

  // The text eval books a scenario's scheduler this way (scripts/text/scheduler.ts).
  it("asks about texts after a booking while the answer on file is not_asked, and carries the customer's answer to the job", async () => {
    const { model, calls } = scriptedModel([toolCall("recordTextPreference", { answer: "agreed" }), reply("Done: we'll text you about your appointments. Reply STOP at any time to stop them.")]);
    const writing = await writeTextReply(model, input({ firstReply: false, textConsent: "not_asked" }));
    expect(calls[0]!.tools?.map((tool) => tool.name)).toContain("recordTextPreference");
    expect(writing.trace.instructions).toContain("a question about them is added after your reply by itself");
    expect(writing.outcome).toMatchObject({ kind: "reply", textPreference: "agreed", sms: { text: "Done: we'll text you about your appointments. Reply STOP at any time to stop them." } });

    // Without the answer on file, as before: no question and no tool.
    const without = scriptedModel([reply("You're booked.")]);
    const plain = await writeTextReply(without.model, input({ firstReply: false }));
    expect(without.calls[0]!.tools?.map((tool) => tool.name)).not.toContain("recordTextPreference");
    expect(plain.outcome).toEqual({ kind: "reply", sms: expect.objectContaining({ text: "You're booked." }) });
  });

  it("tells the receptionist that a code in the texts it answers names it", async () => {
    const own = { ...snapshot, receptionist: { id: "00000000-0000-4000-8000-0000000000a1", name: "Sample Street condo", description: "", isDefault: false }, listing: true as const };
    const { model } = scriptedModel([reply("Yes, the condo is still for sale.")]);
    const writing = await writeTextReply(model, input({ context: { ...input().context, snapshot: own }, history: [{ role: "user", content: "K7M3QX still for sale?" }], textCode: { receptionistId: own.receptionist.id, code: "K7M3QX", kind: "sign" } }));
    expect(writing.trace.instructions).toContain("The customer's text holds \"K7M3QX\", the code on your listing's signs");
    expect((await writeTextReply(scriptedModel([reply("Hello!")]).model, input())).trace.instructions).not.toContain("The customer's text holds");
  });

  it("drops the answer when the customer opts out instead", async () => {
    const { model } = scriptedModel([toolCall("recordTextPreference", { answer: "agreed" }), toolCall("optOutOfTexts", {}), reply("")]);
    expect((await writeTextReply(model, input({ textConsent: "not_asked" }))).outcome).toEqual({ kind: "opt_out", language: "en" });
  });

  it("finds openings with the booking hooks it's given instead of the database", async () => {
    const day = { ok: true as const, serviceName: "General Checkup", date: "2026-10-06", timezone: "America/Toronto", openings: [], reason: "taken" as const };
    const booking: BookingHooks = { findOpenings: vi.fn(async () => day), findCallerBooking: vi.fn(), findCallBooking: vi.fn(), checkOpening: vi.fn(), bookForCaller: vi.fn() };
    const { model } = scriptedModel([toolCall("findAvailability", { serviceName: "General Checkup", date: "2026-10-06" }), reply("No times are free that day. Would Wednesday work?")]);
    const writing = await writeTextReply(model, input({ context: { ...input().context, booking } }));
    expect(booking.findOpenings).toHaveBeenCalledWith(expect.objectContaining({ serviceName: "General Checkup", date: "2026-10-06" }));
    expect(writing.toolNames).toEqual(["findAvailability"]);
  });

  describe("the reminder question after a booking", () => {
    // A time a few weeks ahead, as one that has passed can't be booked.
    const ahead = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10);
    const booked = { ok: true as const, appointmentId: "00000000-0000-4000-8000-0000000000b1", serviceName: "General Checkup", startsAt: `${ahead}T10:00` };
    const booking = (result: Record<string, unknown> = booked, existing?: Record<string, unknown>): BookingHooks => ({
      findOpenings: vi.fn(),
      findCallerBooking: vi.fn(async () => existing as never),
      findCallBooking: vi.fn(),
      checkOpening: vi.fn(async () => ({ ok: true as const, serviceName: "General Checkup", available: true as const })),
      bookForCaller: vi.fn(async () => result as never),
    });
    const book = { serviceName: "General Checkup", startsAt: `${ahead}T10:00`, contactName: "Ana Lopez" };
    const write = async (words: string, values: Partial<TextReplyWritingInput> & { hooks?: BookingHooks; steps?: LanguageModelV4GenerateResult[] } = {}) => {
      const { hooks = booking(), steps = [toolCall("bookAppointment", book)], ...rest } = values;
      const { model } = scriptedModel([...steps, reply(words)]);
      return await writeTextReply(model, input({ firstReply: false, textConsent: "not_asked", ...rest, context: { ...input().context, booking: hooks } }));
    };
    const question = "Can we text you about your appointments, such as a reminder the day before? Msg & data rates may apply. Reply STOP to opt out or HELP for help.";

    it("ends the reply with the question, whole, after a booking in the business's own calendar for a customer who never said", async () => {
      const writing = await write("You're booked for a General Checkup on Tuesday, October 6 at 10:00 AM.");
      expect(writing.outcome).toMatchObject({ kind: "reply", sms: { text: `You're booked for a General Checkup on Tuesday, October 6 at 10:00 AM. ${question}`, asked: true } });
    });

    it("asks in the customer's language, keeping STOP and HELP", async () => {
      const writing = await write("C'est réservé pour un examen général le mardi 6 octobre à 10 h.", { history: [{ role: "user", content: "Bonjour, je voudrais un rendez-vous mardi à 10 h. C'est Ana Lopez." }] });
      expect(writing.outcome).toMatchObject({ sms: { text: "C'est réservé pour un examen général le mardi 6 octobre à 10 h. Pouvons-nous vous texter au sujet de vos rendez-vous, comme un rappel la veille ? Des frais de messagerie et de données peuvent s'appliquer. Répondez STOP pour vous désabonner ou HELP pour obtenir de l'aide." } });
    });

    it("leaves the question out when the reply has no room for it whole, and cuts none of the words for it", async () => {
      const long = `You're booked for a General Checkup on Tuesday at 10. ${"Please bring your health card and arrive ten minutes early so we can update your file. ".repeat(6)}`.trim();
      expect((await write(long)).outcome).toEqual({ kind: "reply", sms: expect.objectContaining({ text: long, cut: false }) });
      expect((await write(long)).outcome).not.toHaveProperty("sms.asked");
      // The words alone are too long: they are cut to fit by themselves.
      const longer = await write(`${long} ${long}`);
      expect(longer.outcome).toMatchObject({ sms: { cut: true, text: expect.stringMatching(/^You're booked for a General Checkup on Tuesday at 10\. .*update your file\.$/) } });
      expect(longer.outcome).not.toHaveProperty("sms.asked");
    });

    it("asks nothing after a scheduler's booking, one under another number, one booked on an earlier text, or once the customer answered", async () => {
      const said = async (writing: Awaited<ReturnType<typeof write>>) => (writing.outcome.kind === "reply" ? writing.outcome.sms.text : "");
      expect(await said(await write("You're booked.", { hooks: booking({ ...booked, confirmation: "Calendly emails the confirmation and a reminder." }) }))).toBe("You're booked.");
      expect(await said(await write("You're booked.", { steps: [toolCall("bookAppointment", { ...book, contactPhone: "+14165550199" })] }))).toBe("You're booked.");
      expect(await said(await write("You're already booked.", { hooks: booking(booked, { ...booked, alreadyBooked: true }) }))).toBe("You're already booked.");
      for (const textConsent of ["subscribed", "declined", "opted_out"] as const) expect(await said(await write("You're booked.", { textConsent }))).toBe("You're booked.");
      expect(await said(await write("You're booked, and you'll get texts about your appointments.", { steps: [toolCall("bookAppointment", book), toolCall("recordTextPreference", { answer: "agreed" })] }))).toBe("You're booked, and you'll get texts about your appointments.");
      // Nothing booked: nothing to ask about.
      expect(await said(await write("Which day works for you?", { steps: [] }))).toBe("Which day works for you?");
    });

    it("asks in the next reply a customer whose booking's reply had no room for the question", async () => {
      const said = async (words: string, values: Parameters<typeof write>[1] = {}) => {
        const { outcome } = await write(words, { steps: [], bookedByText: true, history: [{ role: "assistant", content: "Merci, François. C'est réservé pour mardi à 14 h." }, { role: "user", content: "Thanks!" }], ...values });
        return outcome.kind === "reply" ? outcome.sms.text : "";
      };
      expect(await said("You're welcome! See you Tuesday.")).toBe(`You're welcome! See you Tuesday. ${question}`);
      // Beside another question, a yes could answer either; and what the reply just did comes first.
      for (const asks of ["Sure. Which day suits you?", "بالتأكيد. أي يوم يناسبك؟"]) expect(await said(asks)).toBe(asks);
      expect(await said("Your mother is booked.", { steps: [toolCall("bookAppointment", { ...book, contactPhone: "+14165550199" })] })).toBe("Your mother is booked.");
      // Asked once in the conversation, answered or not.
      expect(await said("You're welcome!", { history: [{ role: "assistant", content: `C'est réservé. ${question}` }, { role: "user", content: "Thanks!" }] })).toBe("You're welcome!");
      expect(await said("You're welcome!", { textConsent: "declined" })).toBe("You're welcome!");
    });

    it("adds no second question when the model asked it anyway", async () => {
      const writing = await write(`You're booked for Tuesday at 10. ${question}`);
      expect(writing.outcome).toMatchObject({ sms: { text: `You're booked for Tuesday at 10. ${question}` } });
      expect(writing.outcome.kind === "reply" ? writing.outcome.sms.asked : true).toBeUndefined();
    });
  });

  it("keeps the tokens of the steps that finished when the reply fails after them", async () => {
    const failure = new APICallError({ message: "Overloaded", url: "https://api.openai.com/v1/responses", requestBodyValues: {}, statusCode: 503, isRetryable: false });
    vi.mocked(searchKnowledgeEvidence).mockResolvedValueOnce({ matches: [], mode: "hybrid", outcome: "none", durationMs: 1 } as never);
    const writing = await writeTextReply(scriptedModel([toolCall("searchKnowledge", { query: "hours" }), failure]).model, input());
    expect(writing.outcome).toEqual({ kind: "failed", reason: "generation_failed" });
    expect(writing.usage).toMatchObject({ inputTokens: 900, outputTokens: 20, totalTokens: 920 });
    // None finished: none to count.
    expect((await writeTextReply(scriptedModel([failure]).model, input())).usage).not.toHaveProperty("inputTokens");
  });
});

describe("writeTextReply with info packages", () => {
  const movein = { id: "00000000-0000-4000-8000-0000000000a1", name: "Move-in package", offerWhen: "when someone asks about move-in day", contents: ["Bylaws"] };
  const withPackages = (values: Partial<TextReplyWritingInput> = {}) => input({ context: { ...input().context, snapshot: { ...snapshot, packagesOffered: [movein] } }, ...values });
  const token = "tok_".concat("x".repeat(66));
  const expiresAt = new Date("2027-01-19T17:00:00.000Z");

  beforeEach(() => { vi.stubEnv("PACKAGES_ENABLED", "true"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("ends the reply with each link the receptionist shared, at the download page's address, which the model never sees", async () => {
    const share = vi.fn().mockResolvedValue({ status: "shared", deliveryId: "00000000-0000-4000-8000-0000000000d1", packageName: "Move-in package", token, expiresAt, again: false });
    const { model, calls } = scriptedModel([
      toolCall("shareInfoPackageLink", { packageName: "Move-in package", request: "asked", language: "en" }),
      reply("Here's our move-in package. The link below works until January 19."),
    ]);

    const writing = await writeTextReply(model, withPackages({ firstReply: false, infoPackages: { share }, packageLinkUrl: (shared) => `https://app.example.test/d/${shared}` }));

    expect(share).toHaveBeenCalledWith(expect.objectContaining({ packageId: movein.id, conversationId: input().context.conversationId, request: "asked" }));
    const text = `Here's our move-in package. The link below works until January 19.\n\nMove-in package: https://app.example.test/d/${token}`;
    expect(writing.outcome).toEqual({ kind: "reply", sms: expect.objectContaining({ text, links: 1, cut: false }) });
    expect(writing.trace.output).toBe(text);
    // The tool's result told the model where the link goes, never the link.
    expect(JSON.stringify(calls[1]!.prompt)).toContain("goes at the end of your reply");
    expect(JSON.stringify(calls[1]!.prompt)).not.toContain(token);
  });

  // One ç makes the text UCS-2, with 268 characters in 4 segments, and a link takes about 150 of them.
  it.each([1, 2])("leaves a French booking its day and time beside %i of the packages' links", async (packages) => {
    const share = vi.fn().mockImplementation(async () => ({ status: "shared", deliveryId: "00000000-0000-4000-8000-0000000000d1", packageName: "Trousse d'accueil pour les nouveaux patients", token: `${token}${share.mock.calls.length}`, expiresAt, again: false }));
    const shared = toolCall("shareInfoPackageLink", { packageName: "Move-in package", request: "asked", language: "fr" });
    const words = "C'est confirmé, François. Votre examen est réservé le mercredi 13 janvier à 10 h avec Dre Lee. Le formulaire à remplir est au lien ci-dessous, qui fonctionne jusqu'au 19 janvier.";
    const { model } = scriptedModel([...Array.from({ length: packages }, () => shared), reply(words)]);
    const { outcome } = await writeTextReply(model, withPackages({ infoPackages: { share }, packageLinkUrl: (link) => `https://app.example.test/d/${link}` }));
    expect(outcome).toMatchObject({ kind: "reply", sms: { text: expect.stringContaining(words), cut: false, labeled: true, links: packages } });
  });

  it("only emails packages without the download page's address, as the worker has none without APP_BASE_URL", async () => {
    const { model, calls } = scriptedModel([reply("I can email it to you. What's your email address?")]);
    await writeTextReply(model, withPackages());
    const tools = calls[0]!.tools?.map((tool) => tool.name);
    expect(tools).toContain("sendInfoPackage");
    expect(tools).not.toContain("shareInfoPackageLink");
  });

  it("emails a package through the hook it's given, as a text's", async () => {
    const send = vi.fn().mockResolvedValue({ status: "queued", deliveryId: "00000000-0000-4000-8000-0000000000d2", packageName: "Move-in package", to: "a•••@example.com" });
    const { model } = scriptedModel([
      toolCall("sendInfoPackage", { packageName: "Move-in package", email: "ana@example.com", request: "asked", addressConfirmed: true }),
      reply("Done! It's on its way to a•••@example.com."),
    ]);
    await writeTextReply(model, withPackages({ infoPackages: { send } }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ channel: "text", conversationId: input().context.conversationId, email: "ana@example.com" }));
  });

  // The job sends such a reply though a newer text came in, and hands the conversation to the team when none could be written.
  it("says its tools acted once it emailed a package, also when the model failed after", async () => {
    const send = vi.fn().mockResolvedValue({ status: "queued", deliveryId: "00000000-0000-4000-8000-0000000000d2", packageName: "Move-in package", to: "a•••@example.com" });
    const emailed = toolCall("sendInfoPackage", { packageName: "Move-in package", email: "ana@example.com", request: "asked", addressConfirmed: true });
    const sent = await writeTextReply(scriptedModel([emailed, reply("Done! It's on its way to a•••@example.com.")]).model, withPackages({ infoPackages: { send } }));
    expect(sent.outcome).toMatchObject({ kind: "reply" });
    expect(sent.acted).toBe(true);

    const failure = new APICallError({ message: "Overloaded", url: "https://api.openai.com/v1/responses", requestBodyValues: {}, statusCode: 503, isRetryable: false });
    const failed = await writeTextReply(scriptedModel([emailed, failure]).model, withPackages({ infoPackages: { send } }));
    expect(failed.outcome).toEqual({ kind: "failed", reason: "generation_failed" });
    expect(failed.acted).toBe(true);
    expect(failed.toolNames).toEqual(["sendInfoPackage"]);
  });
});

describe("writeTextReply on WhatsApp", () => {
  const system = (calls: ReadonlyArray<{ prompt: ReadonlyArray<{ role: string }> }>) => JSON.stringify(calls[0]!.prompt.filter((message) => message.role === "system"));

  it("writes one WhatsApp message by WhatsApp's rules, marks kept, and says who answers when the model didn't", async () => {
    const { model, calls } = scriptedModel([reply("We're open **Saturday** from 9 to 1 \u2014 see you then!")]);
    const writing = await writeTextReply(model, input({ channel: "whatsapp", history: [{ role: "user", content: "Are you open on Saturday?" }] }));
    expect(writing.outcome).toEqual({ kind: "reply", sms: expect.objectContaining({ text: "You're chatting with Maple Family Clinic's AI assistant. You can ask for a person at any time.\n\nWe're open *Saturday* from 9 to 1 \u2014 see you then!", segments: 1, labeled: true }) });
    expect(writing.trace.instructions).toContain(WHATSAPP_REPLY_STYLE);
    expect(calls[0]!.tools?.map((tool) => tool.name)).toEqual(expect.arrayContaining(["optOutOfTexts", "passToTeam"]));
    // An address the business never gave is taken out here too.
    const madeUp = await writeTextReply(scriptedModel([reply("Book at https://made-up.example.net/book or write to us here.")]).model, input({ channel: "whatsapp", firstReply: false }));
    expect(madeUp.outcome).toMatchObject({ kind: "reply", sms: { text: "Book at or write to us here.", removedAddresses: 1 } });
    // A text's rules as before, without a channel.
    const text = scriptedModel([reply("We're open **Saturday**.")]);
    const sent = await writeTextReply(text.model, input({ firstReply: false }));
    expect(sent.outcome).toMatchObject({ sms: { text: "We're open Saturday." } });
    expect(system(text.calls)).not.toContain("WhatsApp");
  });

  it("tells the receptionist that a file may be a voice note it can't hear", async () => {
    const { model, calls } = scriptedModel([reply("I can't listen to voice notes here. Could you write it?")]);
    await writeTextReply(model, input({ channel: "whatsapp", history: [{ role: "user", content: "Can you do this? [file]" }], hasMedia: true }));
    expect(system(calls)).toContain(TEXT_MEDIA_NOTE);
    expect(system(calls)).toContain(WHATSAPP_VOICE_NOTE);
    const plain = scriptedModel([reply("Sure.")]);
    await writeTextReply(plain.model, input({ channel: "whatsapp" }));
    expect(system(plain.calls)).not.toContain(WHATSAPP_VOICE_NOTE);
  });
});

describe("createTextReplyWriter", () => {
  it("writes with the deployment's text model, and doesn't exist without a key", () => {
    expect(createTextReplyWriter({})).toBeUndefined();
    expect(createTextReplyWriter({ AI_CHAT_API_KEY: "sk-test", AI_CHAT_MODEL: "gpt-test" })?.modelId).toEqual({ provider: "openai", model: "gpt-test" });
  });
});
