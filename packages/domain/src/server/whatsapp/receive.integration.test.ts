import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { businesses, contacts, conversations, conversationSessions, entryLinks, messages, phoneNumbers, providerEvents, receptionistProfiles, type DatabaseTransaction } from "@lobbystack/db";
import { TEXT_REPLY_DELAY_MS } from "@lobbystack/shared";

import { asOwner, inboundWhatsApp, rollbackTest, seedWhatsAppShop, vancouverNumber, whatsappTestClient, whatsappUserId } from "./fixtures.testing";
import { receiveInboundWhatsApp } from "./receive";

// A customer's WhatsApp message as the webhook hands it over, against
// PostgreSQL with the worker's role: whose it is, where it lands, who hears
// of it, and opting out.

const client = whatsappTestClient();
afterAll(async () => { await client?.pool.end(); });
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

describe.skipIf(!client)("whose WhatsApp message it is", () => {
  it("names a new contact from the customer's profile, and keeps the name the team gave", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const customer = vancouverNumber();
    const userId = whatsappUserId();
    await shop.receive({ from: customer, userId, profileName: "  Sam \n P. " });
    expect(await shop.contacts()).toEqual([expect.objectContaining({ phone: customer, userId, name: "Sam P.", profileName: "Sam P." })]);
    await tx.update(contacts).set({ name: "Samantha Park" }).where(eq(contacts.businessId, shop.businessId));
    await shop.receive({ from: customer, userId, profileName: "Sammy" });
    expect(await shop.contacts()).toEqual([expect.objectContaining({ name: "Samantha Park", profileName: "Sammy" })]);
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
    expect(known.find((row) => row.id !== caller!.id)).toMatchObject({ phone: null, userId: null });
    expect(await shop.conversations()).toEqual([expect.objectContaining({ contactId: caller!.id, channel: "whatsapp" })]);
    expect(await shop.alerts()).toEqual([NEW_MESSAGE]);
  }));

  it("moves a user ID to a number nobody had, from a contact that has another", test(async (tx) => {
    const shop = await seedWhatsAppShop(tx);
    const [old, current] = [vancouverNumber(), vancouverNumber()];
    const userId = whatsappUserId();
    await shop.receive({ from: old, userId });
    await shop.receive({ from: current, userId });
    const known = await shop.contacts();
    expect(known).toHaveLength(2);
    expect(known.find((row) => row.phone === old)).toMatchObject({ userId: null });
    expect(known.find((row) => row.phone === current)).toMatchObject({ userId });
  }));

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

    await shop.receive({ from: customer, body: "STOP" });
    expect(await confirmations()).toHaveLength(1);
    expect((await shop.contacts())[0]!.optedOutAt).toEqual(contact!.optedOutAt);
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
