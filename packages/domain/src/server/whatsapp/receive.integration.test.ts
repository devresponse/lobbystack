import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditLogs, businesses, businessHours, calls, contacts, conversations, conversationSessions, entryLinks, messages, phoneNumbers, providerEvents, receptionistProfiles, services, staff, transcripts, webhookEndpoints, webhookEvents, type DatabaseTransaction } from "@lobbystack/db";
import { TEXT_REPLY_DELAY_MS } from "@lobbystack/shared";

import { bookAppointment } from "../booking";
import { findOrCreateContactByPhone } from "../contacts";
import { finalizeConversationSession, loadCallSummaryInput, readConversationThreadInTransaction } from "../conversations";
import { encryptWebhookSecret, generateWebhookSecret } from "../publicApi/webhookTransport";
import { asOwner, asWorker, inboundWhatsApp, minutesAgo, rollbackTest, seedWhatsAppShop, vancouverNumber, whatsappTestClient, whatsappUserId } from "./fixtures.testing";
import { whatsappOptedOutInTransaction } from "./reach";
import { receiveInboundWhatsApp } from "./receive";

// A customer's WhatsApp message as the webhook hands it over, against
// PostgreSQL with the worker's role: whose it is, where it lands, who hears
// of it, and opting out.

const client = whatsappTestClient();
afterAll(async () => { await client?.pool.end(); });
afterEach(() => { vi.useRealTimers(); });
const test = (run: (tx: DatabaseTransaction) => Promise<void>) => async () => await rollbackTest(client!, run);

const NEW_MESSAGE = "New message needs a reply";

describe.skipIf(!client)("a WhatsApp message comes in", () => {
  it("lands in a WhatsApp conversation of the customer's own, beside their texts, and alerts the team", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx, { whatsappMode: "off" });
    const customer = vancouverNumber();
    await asOwner(tx);
    const [contact] = await tx.insert(contacts).values({ businessId: shop.businessId, phone: customer, name: "Robin", smsConsentStatus: "opted_out" }).returning({ id: contacts.id });
    const [texts] = await tx.insert(conversations).values({ businessId: shop.businessId, contactId: contact!.id, channel: "sms" }).returning({ id: conversations.id });

    const received = await shop.receive({ from: customer, body: "Are you open Saturday?" });
    expect(received).toEqual({ messageId: expect.any(String), duplicate: false });
    expect(await shop.contacts()).toEqual([expect.objectContaining({ id: contact!.id, name: "Robin", optedOutAt: null, smsConsent: "opted_out" })]);
    const chats = await shop.conversations();
    expect(chats.map((row) => row.channel).sort()).toEqual(["sms", "whatsapp"]);
    const chat = chats.find((row) => row.channel === "whatsapp")!;
    expect(chat).toMatchObject({ contactId: contact!.id, state: "ai_active" });
    expect(chat.id).not.toBe(texts!.id);
    expect(await shop.thread()).toEqual([expect.objectContaining({ id: received.messageId, conversationId: chat.id, direction: "inbound", channel: "whatsapp", body: "Are you open Saturday?", status: "received" })]);
    expect(await tx.select({ channel: conversationSessions.channel }).from(conversationSessions).where(eq(conversationSessions.conversationId, chat.id))).toEqual([{ channel: "whatsapp" }]);
    expect((await shop.outbox("realtime.publish")).map((row) => row.payload.type)).toContain("message.upserted");
    expect(await shop.alerts()).toEqual([NEW_MESSAGE]);

    // The next one joins it, and brings it back from the archive.
    await tx.update(conversations).set({ archivedAt: new Date() }).where(eq(conversations.id, chat.id));
    await shop.receive({ from: customer, body: "Or Sunday?" });
    expect((await shop.conversations()).find((row) => row.id === chat.id)).toMatchObject({ archivedAt: null });
    expect((await shop.thread()).map((row) => row.conversationId)).toEqual([chat.id, chat.id]);
  }));

  it("takes a message Twilio delivers twice once", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const sid = `SM${randomUUID().replaceAll("-", "")}`;
    const customer = vancouverNumber();
    expect(await shop.receive({ from: customer, sid })).toMatchObject({ duplicate: false });
    expect(await shop.receive({ from: customer, sid })).toEqual({ duplicate: true });
    expect(await shop.thread()).toHaveLength(1);
    expect(await tx.select({ eventType: providerEvents.eventType, status: providerEvents.status }).from(providerEvents).where(eq(providerEvents.providerEventId, sid))).toEqual([{ eventType: "whatsapp.received", status: "processed" }]);
  }));

  it("queues the reply job eight seconds after the message instead of the alert, while the deployment and the business answer WhatsApp", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const before = Date.now();
    const { messageId } = await shop.receive({ from: vancouverNumber(), body: "Do you have parking?", replies: true });
    const [job, ...others] = await shop.outbox("sms.answer");
    expect(others).toEqual([]);
    expect(job).toMatchObject({ aggregateId: messageId, payload: { messageId, hasMedia: false, to: shop.number } });
    expect(job!.availableAt.getTime() - before).toBeGreaterThanOrEqual(TEXT_REPLY_DELAY_MS);
    expect(await shop.alerts()).toEqual([]);

    // The deployment's switch off, or the business's: the team, as for a text.
    await shop.receive({ from: vancouverNumber(), replies: false });
    expect(await shop.alerts()).toEqual([NEW_MESSAGE]);
    const quiet = await seedWhatsAppShop(tx, { whatsappMode: "off", mode: "always" });
    await quiet.receive({ from: vancouverNumber(), replies: true });
    expect(await quiet.alerts()).toEqual([NEW_MESSAGE]);
    expect(await quiet.outbox("sms.answer")).toEqual([]);
  }));

  it("goes to the receptionist of the number, or to the one a sign's code names", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    await asOwner(tx);
    // The business came with its default receptionist.
    const [sales, listing] = (await tx.insert(receptionistProfiles).values(["Sales", "Listing"].map((name) => ({ businessId: shop.businessId, name, handle: name.toLowerCase(), isDefault: false, greeting: "Hi", tone: "warm", bookingPolicy: "", transferMode: "never" as const }))).returning({ id: receptionistProfiles.id })).map((row) => row.id);
    await tx.update(phoneNumbers).set({ receptionistId: sales }).where(eq(phoneNumbers.businessId, shop.businessId));
    const code = "k7m3qx";
    await tx.insert(entryLinks).values({ businessId: shop.businessId, code, receptionistId: listing! });
    const customer = vancouverNumber();
    await shop.receive({ from: customer });
    expect(await shop.conversations()).toEqual([expect.objectContaining({ receptionistId: sales })]);
    await shop.receive({ from: customer, body: `${code.toUpperCase()} is it still available?` });
    expect(await shop.conversations()).toEqual([expect.objectContaining({ receptionistId: listing })]);
  }));
});

describe.skipIf(!client)("the webhook events of a WhatsApp message", () => {
  it("announces a new contact who comes with a number, and none for one who hides it, as calls do", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    await asOwner(tx);
    await tx.insert(webhookEndpoints).values({ businessId: shop.businessId, url: `https://hooks.example.com/${randomUUID()}`, events: ["contact.created", "text.received"], status: "enabled", encryptedSecret: encryptWebhookSecret(generateWebhookSecret()) });
    const announced = async () => {
      await asOwner(tx);
      return (await tx.select({ type: webhookEvents.type }).from(webhookEvents).where(eq(webhookEvents.businessId, shop.businessId))).map((row) => row.type).sort();
    };
    await shop.receive({ from: whatsappUserId() });
    expect(await announced()).toEqual(["text.received"]);
    await shop.receive({ from: vancouverNumber() });
    expect(await announced()).toEqual(["contact.created", "text.received", "text.received"]);
  }));
});

describe.skipIf(!client)("the alert for a message nobody answers", () => {
  // Half past this hour: a chat may alert again once the hour turns, which it mustn't in the middle of a test.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date().setUTCMinutes(30) }); });

  it("goes out once a chat until someone answers, whatever the customer sends meanwhile", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx, { whatsappMode: "off" });
    const customer = vancouverNumber();
    for (const body of ["Hi", "Do you do crowns?", "Hello??"]) await shop.receive({ from: customer, body, replies: true });
    expect(await shop.alerts()).toEqual([NEW_MESSAGE]);

    // Answered, the customer is waiting again with their next message.
    const [chat] = await shop.conversations();
    await shop.write(chat!.id);
    for (const body of ["Thanks! And Sunday?", "Or Monday?"]) await shop.receive({ from: customer, body, replies: true });
    expect(await shop.alerts()).toEqual([NEW_MESSAGE, NEW_MESSAGE]);

    // Another customer's chat is another alert.
    await shop.receive({ from: vancouverNumber(), replies: true });
    expect(await shop.alerts()).toEqual([NEW_MESSAGE, NEW_MESSAGE, NEW_MESSAGE]);
  }));

  it("goes out once for a customer who keeps writing after a STOP", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    await shop.receive({ from: customer, body: "STOP", replies: true });
    for (let index = 0; index < 5; index += 1) await shop.receive({ from: customer, body: `Message ${index}`, replies: true });
    expect(await shop.alerts()).toEqual([NEW_MESSAGE]);
  }));

  it("goes out again each hour while nobody answers there, as when the team phoned the customer instead", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx, { whatsappMode: "off" });
    const customer = vancouverNumber();
    for (const [at, alerts] of [["2027-01-12T17:05:00Z", 1], ["2027-01-12T17:55:00Z", 1], ["2027-01-12T18:01:00Z", 2], ["2027-01-13T18:01:00Z", 3]] as const) {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(at) });
      await shop.receive({ from: customer });
      expect(await shop.alerts(), at).toHaveLength(alerts);
    }
  }));
});

describe.skipIf(!client)("whose WhatsApp message it is", () => {
  it("names a new contact from the customer's profile, and keeps the name the team gave", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    const userId = whatsappUserId();
    await shop.receive({ from: customer, userId, profileName: "  Sam \n P. " });
    expect(await shop.contacts()).toEqual([expect.objectContaining({ phone: customer, userId, name: "Sam P.", profileName: "Sam P." })]);
    // Until someone names them, they go by what their profile says now.
    await shop.receive({ from: customer, userId, profileName: "Sam Park" });
    await shop.receive({ from: customer, userId });
    expect(await shop.contacts()).toEqual([expect.objectContaining({ name: "Sam Park", profileName: "Sam Park" })]);
    await tx.update(contacts).set({ name: "Samantha Park" }).where(eq(contacts.businessId, shop.businessId));
    await shop.receive({ from: customer, userId, profileName: "Sammy" });
    expect(await shop.contacts()).toEqual([expect.objectContaining({ name: "Samantha Park", profileName: "Sammy" })]);
  }));

  it("takes the name a customer books under over their profile's, and never over one the team gave", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const [service] = await tx.insert(services).values({ businessId: shop.businessId, name: "Cleaning", slug: "cleaning", durationMinutes: 30 }).returning({ id: services.id });
    await tx.insert(staff).values({ businessId: shop.businessId, name: "Dr. Lee", timezone: "America/Vancouver" });
    await tx.insert(businessHours).values(Array.from({ length: 7 }, (_, dayOfWeek) => ({ businessId: shop.businessId, dayOfWeek, openMinutes: 0, closeMinutes: 1439 })));
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    /** The name on the appointment a customer books as Ana Lopez, or under another name. */
    const book = async (contactPhone: string, hour: number, contactName = "Ana Lopez") => {
      await asWorker(tx);
      const { contactId } = await bookAppointment({ db: shop.db }, { businessId: shop.businessId, serviceId: service!.id, startsAt: `${day}T${hour}:00:00Z`, timezone: "America/Vancouver", contactPhone, contactName, sourceChannel: "whatsapp" });
      return (await shop.contacts()).find((row) => row.id === contactId)?.name;
    };
    const [boss, blank, regular] = [vancouverNumber(), vancouverNumber(), vancouverNumber()];
    await shop.receive({ from: boss, profileName: "Big Boss \u{1F60E}" });
    await shop.receive({ from: blank });
    await shop.receive({ from: regular, profileName: "Annie" });
    await tx.update(contacts).set({ name: "Annie Lopez, VIP" }).where(eq(contacts.phone, regular));
    expect(await book(boss, 17)).toBe("Ana Lopez");
    expect(await book(blank, 18)).toBe("Ana Lopez");
    expect(await book(regular, 19)).toBe("Annie Lopez, VIP");
    // Their next message leaves the name they gave.
    await shop.receive({ from: boss, profileName: "Big Boss \u{1F60E}" });
    expect((await shop.contacts()).find((row) => row.phone === boss)).toMatchObject({ name: "Ana Lopez", profileName: "Big Boss \u{1F60E}" });
  }));

  it("keeps a name someone gave when it's the profile's too, and takes a given one over a profile name that has changed since", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const give = async (phone: string, name: string) => {
      await findOrCreateContactByPhone(tx, { businessId: shop.businessId, phone, name });
      return (await shop.contacts()).find((row) => row.phone === phone)?.name;
    };
    // Ana Lopez books under the name her profile shows, then for her daughter.
    const ana = vancouverNumber();
    await shop.receive({ from: ana, profileName: "Ana Lopez" });
    expect(await give(ana, "Ana Lopez")).toBe("Ana Lopez");
    expect(await give(ana, "Sofia Lopez")).toBe("Ana Lopez");
    await shop.receive({ from: ana, profileName: "Ana Lopez" });
    expect(await give(ana, "Sofia Lopez")).toBe("Ana Lopez");
    // The business knew this one before their first WhatsApp message.
    const known = vancouverNumber();
    await give(known, "Ana Lopez");
    await shop.receive({ from: known, profileName: "Ana Lopez" });
    expect(await give(known, "Sofia Lopez")).toBe("Ana Lopez");
    // Nobody gave "mama bear".
    const mama = vancouverNumber();
    await shop.receive({ from: mama, profileName: "mama bear" });
    await shop.receive({ from: mama, profileName: "Ana" });
    expect(await give(mama, "Ana Lopez")).toBe("Ana Lopez");
  }));

  it("takes the name a caller gives on a call over their profile's, and nothing else they say", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const contact = async (phone: string) => (await shop.contacts()).find((row) => row.phone === phone)!;
    /** The contact's name after a call where the caller says this and the model, when it's asked, hears that name. */
    const call = async (phone: string, said: string, heard: string | null) => {
      const { id: contactId } = await contact(phone);
      const [conversation] = await tx.insert(conversations).values({ businessId: shop.businessId, contactId, channel: "voice" }).returning({ id: conversations.id });
      const [row] = await tx.insert(calls).values({ businessId: shop.businessId, conversationId: conversation!.id, contactId, providerCallId: `rtc_${randomUUID()}`, transport: "phone", status: "completed", startedAt: minutesAgo(3), endedAt: minutesAgo(1) }).returning({ id: calls.id });
      await tx.insert(transcripts).values([["assistant", "Hi, how are you today? May I have your name?"], ["caller", said]].map(([speaker, text], sequence) => ({ businessId: shop.businessId, callId: row!.id, sequence, speaker: speaker!, text: text!, final: true })));
      await asWorker(tx);
      const job = { businessId: shop.businessId, callId: row!.id };
      const { needsCallerName } = (await loadCallSummaryInput({ db: shop.db }, job))!;
      await finalizeConversationSession({ db: shop.db }, { ...job, generated: { summary: "Asked about hours.", ...(needsCallerName ? { callerName: heard } : {}) } });
      await asOwner(tx);
      return (await contact(phone)).name;
    };
    for (const [profileName, said, heard, name] of [
      ["Big Boss", "My name is Ana Lopez.", "Ana Lopez", "Ana Lopez"],
      ["Big Boss", "Ana Lopez.", "Ana Lopez", "Ana Lopez"],
      ["Ana Lopez", "I'm good, thanks. Do you take walk-ins?", null, "Ana Lopez"],
      ["Ana Lopez", "Je suis en retard.", null, "Ana Lopez"],
    ] as const) {
      const from = vancouverNumber();
      await shop.receive({ from, profileName });
      expect(await call(from, said, heard), said).toBe(name);
    }
    const annie = vancouverNumber();
    await shop.receive({ from: annie, profileName: "Big Boss" });
    await tx.update(contacts).set({ name: "Annie" }).where(eq(contacts.phone, annie));
    expect(await call(annie, "My name is Ana Lopez.", "Ana Lopez")).toBe("Annie");
  }));

  it("takes a profile name nobody can see as none, so the contact shows by their number", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    // What people set as a blank name: zero-width, Hangul filler and braille blanks, and a joiner with nothing to join. The last is cut before its letter.
    for (const profileName of ["\u200b", "\u3164 \u3164", "\u2800\u2800", "\ufe0f\u200d", `${"\u200b".repeat(130)}A`]) await shop.receive({ from: vancouverNumber(), profileName });
    expect((await shop.contacts()).map((row) => [row.name, row.profileName])).toEqual(Array.from({ length: 5 }, () => [null, null]));
    await shop.receive({ from: vancouverNumber(), profileName: "👩\u200d🍳 José" });
    expect((await shop.contacts()).filter((row) => row.name).map((row) => row.name)).toEqual(["👩\u200d🍳 José"]);
  }));

  it("knows a customer who hides their number by their user ID, and gives the same contact the number once they share it", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const userId = whatsappUserId();
    await shop.receive({ from: userId, userId, profileName: "Lee" });
    await shop.receive({ from: userId });
    expect(await shop.contacts()).toEqual([expect.objectContaining({ phone: null, userId, name: "Lee" })]);
    const customer = vancouverNumber();
    await shop.receive({ from: customer, userId });
    expect(await shop.contacts()).toEqual([expect.objectContaining({ phone: customer, userId, name: "Lee" })]);
    expect(await shop.conversations()).toHaveLength(1);
    // Hidden again, they are still known.
    await shop.receive({ from: userId, userId });
    expect(await shop.contacts()).toHaveLength(1);
    expect(await shop.thread()).toHaveLength(4);
  }));

  it("goes by the number when it and the user ID are two contacts, with the chat, the opt-out and the block", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    const userId = whatsappUserId();
    await shop.receive({ from: userId, userId, profileName: "Lee" });
    await shop.receive({ from: userId, body: "STOP" });
    await asOwner(tx);
    await tx.update(contacts).set({ operatorBlockedAt: new Date() }).where(eq(contacts.whatsappUserId, userId));
    // The same person called before.
    const [caller] = await tx.insert(contacts).values({ businessId: shop.businessId, phone: customer, name: "Lee Wong" }).returning({ id: contacts.id });

    await shop.receive({ from: customer, userId });
    const known = await shop.contacts();
    expect(known.find((row) => row.id === caller!.id)).toMatchObject({ phone: customer, userId, name: "Lee Wong", profileName: "Lee", optedOutAt: expect.any(Date), blockedAt: expect.any(Date) });
    // The one they leave behind can't write or be written to, so it's neither blocked nor opted out any more, and the audit says where both went.
    const left = known.find((row) => row.id !== caller!.id)!;
    expect(left).toMatchObject({ phone: null, userId: null, optedOutAt: null, blockedAt: null });
    expect((await shop.audit()).at(-1)).toEqual({ eventType: "contact.whatsapp_joined", entityId: caller!.id, payload: { fromContactId: left.id, blocked: true, optedOut: true } });
    expect(await shop.conversations()).toEqual([expect.objectContaining({ contactId: caller!.id, channel: "whatsapp" })]);
    expect(await shop.alerts()).toEqual([NEW_MESSAGE]);
  }));

  it("keeps the name the team gave the customer while their number was hidden, over their profile's", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    const userId = whatsappUserId();
    await shop.receive({ from: userId, userId, profileName: "xX_M_Xx" });
    await asOwner(tx);
    await tx.update(contacts).set({ name: "Marie Tremblay" }).where(eq(contacts.whatsappUserId, userId));
    // They called before without giving a name.
    const [caller] = await tx.insert(contacts).values({ businessId: shop.businessId, phone: customer }).returning({ id: contacts.id });
    await shop.receive({ from: customer, userId, profileName: "xX_M_Xx" });
    expect((await shop.contacts()).find((row) => row.id === caller!.id)).toMatchObject({ name: "Marie Tremblay", profileName: "xX_M_Xx" });

    // A name that was only their profile's gives way to the profile as it is now.
    const [other, otherId] = [vancouverNumber(), whatsappUserId()];
    await shop.receive({ from: otherId, userId: otherId, profileName: "Lee" });
    await tx.insert(contacts).values({ businessId: shop.businessId, phone: other });
    await shop.receive({ from: other, userId: otherId, profileName: "Lee W." });
    expect((await shop.contacts()).find((row) => row.phone === other)).toMatchObject({ name: "Lee W." });
  }));

  it("moves a user ID to a number nobody had, from a contact that has another", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const [old, current] = [vancouverNumber(), vancouverNumber()];
    const userId = whatsappUserId();
    await shop.receive({ from: old, userId });
    const [first] = await shop.contacts();
    await tx.insert(conversations).values({ businessId: shop.businessId, contactId: first!.id, channel: "sms" });
    await shop.receive({ from: current, userId });
    const known = await shop.contacts();
    expect(known).toHaveLength(2);
    expect(known.find((row) => row.phone === old)).toMatchObject({ userId: null });
    expect(known.find((row) => row.phone === current)).toMatchObject({ userId });
    // Their WhatsApp chat goes with it. The texts stay with the number that sent them.
    const chats = await shop.conversations();
    expect(chats.map((row) => [row.channel, known.find((contact) => contact.id === row.contactId)?.phone]).sort()).toEqual([["sms", old], ["whatsapp", current]]);
    expect(await shop.audit()).toEqual([{ eventType: "contact.whatsapp_joined", entityId: known.find((row) => row.phone === current)!.id, payload: { fromContactId: known.find((row) => row.phone === old)!.id, blocked: false, optedOut: false } }]);
  }));

  it("leaves a block and an opt-out on a contact whose number still can write, and copies them to the new number", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const [old, current] = [vancouverNumber(), vancouverNumber()];
    const userId = whatsappUserId();
    await shop.receive({ from: old, userId });
    await shop.receive({ from: old, userId, body: "STOP" });
    await asOwner(tx);
    await tx.update(contacts).set({ operatorBlockedAt: new Date() }).where(eq(contacts.phone, old));
    await shop.receive({ from: current, userId });
    for (const row of await shop.contacts()) expect(row).toMatchObject({ optedOutAt: expect.any(Date), blockedAt: expect.any(Date) });
    expect((await shop.audit()).map((row) => row.eventType)).toEqual(["contact.whatsapp_opted_out", "contact.whatsapp_joined"]);
  }));

  it("keeps a block and an opt-out when the customer's new number becomes a contact at that moment", async () => {
    const businessId = randomUUID();
    const number = vancouverNumber();
    const current = vancouverNumber();
    const userId = whatsappUserId();
    try {
      await client!.db.insert(businesses).values({ id: businessId, slug: businessId, name: "A number at once", timezone: "America/Vancouver", businessType: "test", telemetryEnabled: false });
      await client!.db.insert(contacts).values({ businessId, phone: vancouverNumber(), whatsappUserId: userId, operatorBlockedAt: new Date(), whatsappOptedOutAt: new Date() });
      // Their call from the new number is saved but not committed when their WhatsApp message looks for it.
      let message: Promise<unknown> | undefined;
      await client!.db.transaction(async (tx) => {
        await tx.insert(contacts).values({ businessId, phone: current });
        message = receiveInboundWhatsApp({ db: client!.db }, inboundWhatsApp(businessId, number, { from: current, userId }));
        await vi.waitFor(async () => {
          const waiting = await client!.db.execute(sql`select 1 from pg_stat_activity where wait_event_type = 'Lock' and query ilike 'insert into "contacts"%'`);
          expect(waiting.rows.length).toBeGreaterThan(0);
        }, { timeout: 5_000, interval: 50 });
      });
      await message;
      const [known] = await client!.db.select({ userId: contacts.whatsappUserId, optedOutAt: contacts.whatsappOptedOutAt, blockedAt: contacts.operatorBlockedAt }).from(contacts).where(and(eq(contacts.businessId, businessId), eq(contacts.phone, current)));
      expect(known).toEqual({ userId, optedOutAt: expect.any(Date), blockedAt: expect.any(Date) });
    } finally {
      await client!.db.delete(businesses).where(eq(businesses.id, businessId));
    }
  });

  it("opens one contact and one conversation for a new customer's messages that come at once", async () => {
    // Each message in its own connection and transaction, as the webhook takes them.
    const businessId = randomUUID();
    const number = vancouverNumber();
    const customer = vancouverNumber();
    const userId = whatsappUserId();
    try {
      await client!.db.insert(businesses).values({ id: businessId, slug: businessId, name: "Messages at once", timezone: "America/Vancouver", businessType: "test", telemetryEnabled: false });
      const taken = await Promise.all(Array.from({ length: 8 }, async (_, index) => await receiveInboundWhatsApp({ db: client!.db }, inboundWhatsApp(businessId, number, { from: index % 2 ? customer : userId, userId, body: `Message ${index}` }))));
      expect(taken.filter((row) => !row.duplicate && row.messageId)).toHaveLength(8);
      // The number and the ID came in any order: whatever that was, one contact has both, and one chat all the messages.
      const known = await client!.db.select({ phone: contacts.phone, userId: contacts.whatsappUserId }).from(contacts).where(eq(contacts.businessId, businessId));
      expect(known).toEqual([{ phone: customer, userId }]);
      const chats = await client!.db.selectDistinct({ id: messages.conversationId }).from(messages).where(eq(messages.businessId, businessId));
      expect(chats).toHaveLength(1);
      expect(await client!.db.$count(conversations, eq(conversations.businessId, businessId))).toBe(1);
    } finally {
      await client!.db.delete(businesses).where(eq(businesses.id, businessId));
    }
  });
});

describe.skipIf(!client)("opting out of WhatsApp", () => {
  it("stops WhatsApp alone on STOP, confirms once, and leaves the consent to texts as it was", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    await asOwner(tx);
    await tx.insert(contacts).values({ businessId: shop.businessId, phone: customer, smsConsentStatus: "subscribed" });
    await shop.receive({ from: customer, body: "Stop", replies: true });
    const [contact] = await shop.contacts();
    expect(contact).toMatchObject({ smsConsent: "subscribed", optedOutAt: expect.any(Date) });
    const confirmations = async () => (await shop.thread()).filter((row) => row.direction === "outbound");
    expect(await confirmations()).toEqual([expect.objectContaining({ channel: "whatsapp", providerStatus: "compliance_reply", status: "queued", aiGenerated: false, body: expect.stringMatching(/START/) })]);
    expect((await shop.outbox("sms.send")).map((row) => row.aggregateId)).toEqual([(await confirmations())[0]!.id]);
    expect(await shop.outbox("sms.answer")).toEqual([]);
    expect(await shop.alerts()).toEqual([]);
    expect(await shop.audit()).toEqual([{ eventType: "contact.whatsapp_opted_out", entityId: contact!.id, payload: { source: "keyword:STOP" } }]);
  }));

  it("shows each confirmation after the message it answers", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    for (const word of ["STOP", "START"]) {
      await shop.receive({ from: customer, body: word });
      const [chat] = await shop.conversations();
      const thread = await shop.asOperator(async (appTx) => await readConversationThreadInTransaction(appTx, { businessId: shop.businessId, conversationId: chat!.id }));
      const asked = thread.find((row) => row.body === word)!;
      const confirmation = thread.at(-1)!;
      expect(confirmation).toMatchObject({ direction: "outbound", providerStatus: "compliance_reply" });
      expect(confirmation.createdAt.getTime()).toBeGreaterThan(asked.createdAt.getTime());
    }
  }));

  it("holds the team's replies again after a second STOP, without confirming it twice", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    await shop.receive({ from: customer, body: "STOP" });
    // They wrote since, so the team may answer them, until they say STOP again.
    await asOwner(tx);
    await tx.update(contacts).set({ whatsappOptedOutAt: minutesAgo(20) }).where(eq(contacts.businessId, shop.businessId));
    const [chat] = await shop.conversations();
    await shop.insert(chat!.id, { body: "What do I owe you?", direction: "inbound", at: minutesAgo(10) });
    await expect(shop.write(chat!.id)).resolves.toBeTruthy();

    await shop.receive({ from: customer, body: "STOP" });
    await expect(shop.write(chat!.id)).rejects.toMatchObject({ status: 409, code: "sms_opted_out" });
    expect((await shop.thread()).filter((row) => row.providerStatus === "compliance_reply")).toHaveLength(1);
    expect((await shop.audit()).map((row) => row.eventType)).toEqual(["contact.whatsapp_opted_out"]);
    expect(await shop.alerts()).toEqual([]);
  }));

  it("counts every STOP and START, and confirms only the first few of a day", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    for (let round = 0; round < 5; round += 1) {
      await shop.receive({ from: customer, body: "STOP" });
      expect(await shop.contacts()).toEqual([expect.objectContaining({ optedOutAt: expect.any(Date) })]);
      await shop.receive({ from: customer, body: "START" });
      expect(await shop.contacts()).toEqual([expect.objectContaining({ optedOutAt: null })]);
    }
    // Each confirmation is a message the deployment pays for.
    const confirmations = async () => (await shop.thread()).filter((row) => row.providerStatus === "compliance_reply").length;
    expect(await confirmations()).toBe(4);
    expect(await shop.audit()).toHaveLength(10);
    // Another customer's first STOP is confirmed, and this one's the day after.
    await shop.receive({ from: vancouverNumber(), body: "STOP" });
    expect(await confirmations()).toBe(5);
    await tx.update(auditLogs).set({ createdAt: minutesAgo(25 * 60) }).where(eq(auditLogs.businessId, shop.businessId));
    await shop.receive({ from: customer, body: "STOP" });
    expect(await confirmations()).toBe(6);
  }));

  it("confirms arrêt in French", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    await shop.receive({ from: vancouverNumber(), body: "Arrêt" });
    expect((await shop.thread()).filter((row) => row.direction === "outbound").map((row) => row.body)).toEqual([expect.stringMatching(/^Vous ne recevrez plus/)]);
  }));

  it("leaves a customer who opted out and writes again to the team, until START brings the receptionist back", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    await shop.receive({ from: customer, body: "STOP", replies: true });
    await shop.receive({ from: customer, body: "Actually, can I book for Friday?", replies: true });
    expect(await shop.outbox("sms.answer")).toEqual([]);
    expect(await shop.alerts()).toEqual([NEW_MESSAGE]);

    await shop.receive({ from: customer, body: "Start", replies: true });
    expect(await shop.contacts()).toEqual([expect.objectContaining({ optedOutAt: null })]);
    expect((await shop.thread()).filter((row) => row.direction === "outbound")).toHaveLength(2);
    expect((await shop.audit()).map((row) => row.eventType)).toEqual(["contact.whatsapp_opted_out", "contact.whatsapp_opted_in"]);
    expect(await shop.outbox("sms.answer")).toEqual([]);

    // From a customer who never opted out, "start" is a message like any other.
    const { messageId } = await shop.receive({ from: customer, body: "Start", replies: true });
    expect((await shop.outbox("sms.answer")).map((row) => row.aggregateId)).toEqual([messageId]);
  }));

  it("tells Messages that a customer opted out, also once they write again, until START", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    await shop.receive({ from: customer, body: "Are you open Saturday?" });
    const [chat] = await shop.conversations();
    const optedOut = async () => await shop.asOperator(async (appTx) => await whatsappOptedOutInTransaction(appTx, { businessId: shop.businessId, conversationId: chat!.id }));
    expect(await optedOut()).toBe(false);
    await shop.receive({ from: customer, body: "STOP" });
    expect(await optedOut()).toBe(true);
    await shop.receive({ from: customer, body: "Actually, can I book for Friday?" });
    expect(await optedOut()).toBe(true);
    await shop.receive({ from: customer, body: "START" });
    expect(await optedOut()).toBe(false);
  }));

  it("saves a blocked contact's messages and answers none of them", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    await asOwner(tx);
    await tx.insert(contacts).values({ businessId: shop.businessId, phone: customer, operatorBlockedAt: new Date() });
    await shop.receive({ from: customer, replies: true });
    await shop.receive({ from: customer, body: "STOP", replies: true });
    expect((await shop.thread()).map((row) => row.direction)).toEqual(["inbound", "inbound"]);
    expect(await shop.contacts()).toEqual([expect.objectContaining({ optedOutAt: expect.any(Date) })]);
    expect(await shop.alerts()).toEqual([]);
    expect(await shop.outbox("sms.answer")).toEqual([]);
  }));
});
