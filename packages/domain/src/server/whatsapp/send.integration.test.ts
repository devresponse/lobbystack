import { randomInt } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { contacts, conversations, messages, operatorNotificationDeliveries, operatorNotificationPreferences, whatsappSenders, type DatabaseTransaction } from "@lobbystack/db";

import { defaultOperatorNotificationEventPreferences, loadNotificationPreferencesInTransaction, queueDailyOperatorSummaries } from "../notifications";
import { loadSmsReachInTransaction, markSmsFailed, markSmsSent, updateSmsDeliveryStatus } from "../sms";
import { asOwner, asWorker, minutesAgo, rollbackTest, seedWhatsAppShop, vancouverNumber, whatsappTestClient, whatsappUserId, type WhatsAppShop } from "./fixtures.testing";

// Sending on WhatsApp (docs/features/whatsapp.md): the texts' own send, from
// the business's WhatsApp number, inside the 24 hours a customer's message
// opens and whatever they said about texts.

const client = whatsappTestClient();
afterAll(async () => { await client?.pool.end(); });
afterEach(() => { vi.unstubAllEnvs(); });

const run = (test: (tx: DatabaseTransaction) => Promise<void>) => rollbackTest(client!, test);
const HOUR = 60;

describe.skipIf(!client)("a team member's reply in a WhatsApp chat", () => {
  it("goes out on WhatsApp, from the business's number there to the customer's, though the page posts it as a text", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat();
      const messageId = await shop.write(chat.conversationId, "Yes, from 9 to 1.");
      expect((await shop.thread()).at(-1)).toMatchObject({ id: messageId, direction: "outbound", channel: "whatsapp", status: "queued", body: "Yes, from 9 to 1." });
      expect((await shop.outbox("sms.send")).map((job) => job.payload)).toEqual([{ messageId }]);
      expect(await shop.send(messageId)).toEqual({ ok: true, to: `whatsapp:${chat.from}`, from: `whatsapp:${shop.number}`, body: "Yes, from 9 to 1." });
    });
  });

  it("reaches a customer who hides their number by their WhatsApp ID", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ from: whatsappUserId() });
      expect(await shop.send(await shop.write(chat.conversationId))).toMatchObject({ ok: true, to: `whatsapp:${chat.from}` });
    });
  });

  it("is refused once the customer's last message is 24 hours old, and held when the day ends before it's sent", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ at: minutesAgo(24 * HOUR - 2) });
      const messageId = await shop.write(chat.conversationId);
      await asOwner(tx);
      await tx.update(messages).set({ createdAt: minutesAgo(24 * HOUR + 1) }).where(eq(messages.id, chat.messageId));
      expect(await shop.send(messageId)).toEqual({ ok: false, reason: "window_closed" });
      await expect(shop.write(chat.conversationId)).rejects.toMatchObject({ status: 409, code: "sms_window_closed" });
      // A new message opens it again.
      await shop.insert(chat.conversationId, { body: "Still there?", direction: "inbound", at: minutesAgo(1) });
      await expect(shop.write(chat.conversationId)).resolves.toBeTruthy();
    });
  });

  it("is refused after an opt-out until the customer writes again, whatever they said about texts", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ at: minutesAgo(30) });
      await tx.update(contacts).set({ smsConsentStatus: "opted_out" }).where(eq(contacts.id, chat.contactId));
      await expect(shop.write(chat.conversationId)).resolves.toBeTruthy();

      await asOwner(tx);
      await tx.update(contacts).set({ smsConsentStatus: "subscribed", whatsappOptedOutAt: minutesAgo(20) }).where(eq(contacts.id, chat.contactId));
      await expect(shop.write(chat.conversationId)).rejects.toMatchObject({ status: 409, code: "sms_opted_out", message: expect.stringContaining("WhatsApp") });
      // Its confirmation still goes.
      await asWorker(tx);
      expect(await loadSmsReachInTransaction(tx, { businessId: shop.businessId, conversationId: chat.conversationId, complianceReply: true })).toMatchObject({ ok: true });

      await shop.insert(chat.conversationId, { body: "One more question", direction: "inbound", at: minutesAgo(10) });
      await expect(shop.write(chat.conversationId)).resolves.toBeTruthy();
    });
  });

  it("is refused for a blocked contact, and without a WhatsApp number that's online, though the business can text", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat();
      await tx.update(whatsappSenders).set({ status: "offline" }).where(eq(whatsappSenders.businessId, shop.businessId));
      await expect(shop.write(chat.conversationId)).rejects.toMatchObject({ status: 409, code: "sms_no_sender", message: expect.stringContaining("WhatsApp") });
      await asOwner(tx);
      await tx.update(contacts).set({ operatorBlockedAt: new Date() }).where(eq(contacts.id, chat.contactId));
      await expect(shop.write(chat.conversationId)).rejects.toMatchObject({ status: 409, code: "sms_blocked" });
    });
  });

  it("is refused when another number has replaced the one the customer wrote to, until they write to the new one", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const from = vancouverNumber();
      const { messageId } = await shop.receive({ from });
      const [chat] = await shop.conversations();
      await tx.update(messages).set({ createdAt: minutesAgo(HOUR) }).where(eq(messages.id, messageId!));
      const replacement = vancouverNumber();
      await tx.update(whatsappSenders).set({ e164: replacement }).where(eq(whatsappSenders.businessId, shop.businessId));
      // WhatsApp counts its 24 hours for the number they wrote to, and would refuse the new one's message.
      await expect(shop.write(chat!.id)).rejects.toMatchObject({ status: 409, code: "sms_no_sender" });
      await shop.receive({ from, to: replacement, body: "Is this the new number?" });
      expect(await shop.send(await shop.write(chat!.id))).toMatchObject({ ok: true, to: `whatsapp:${from}`, from: `whatsapp:${replacement}` });
    });
  });

  it("says the number isn't connected, not that the 24 hours are over, when both are so", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx, { sender: "offline" });
      const chat = await shop.chat({ at: minutesAgo(25 * HOUR) });
      await expect(shop.write(chat.conversationId)).rejects.toMatchObject({ status: 409, code: "sms_no_sender" });
    });
  });

  it("leaves texts as they were: a customer who left WhatsApp can still be texted, from the business's phone number", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx, { sender: "none" });
      const chat = await shop.chat();
      await tx.update(contacts).set({ whatsappOptedOutAt: new Date() }).where(eq(contacts.id, chat.contactId));
      const [texts] = await tx.insert(conversations).values({ businessId: shop.businessId, contactId: chat.contactId, channel: "sms" }).returning({ id: conversations.id });
      await shop.insert(texts!.id, { body: "Are you open?", direction: "inbound", at: minutesAgo(48 * HOUR), channel: "sms" });
      expect(await shop.send(await shop.write(texts!.id))).toMatchObject({ ok: true, to: chat.from, from: shop.number });
      expect((await shop.thread()).at(-1)).toMatchObject({ channel: "sms" });
    });
  });

  it("takes the chat over from the receptionist only while it answers WhatsApp there", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat();
      const state = async (id: string) => (await shop.conversations()).find((row) => row.id === id)?.state;
      vi.stubEnv("AI_TEXT_REPLIES_ENABLED", "true");
      await shop.write(chat.conversationId);
      expect(await state(chat.conversationId)).toBe("ai_active");

      vi.stubEnv("AI_WHATSAPP_REPLIES_ENABLED", "true");
      // The receptionist doesn't answer a customer it has no Canadian or US number of.
      const hidden = await shop.chat({ from: whatsappUserId() });
      await shop.write(hidden.conversationId);
      expect(await state(hidden.conversationId)).toBe("ai_active");

      for (const { conversationId } of [chat, await shop.chat({ from: `+1212${randomInt(2, 10)}${String(randomInt(0, 1_000_000)).padStart(6, "0")}` })]) {
        await shop.write(conversationId);
        expect(await state(conversationId)).toBe("human_handoff");
      }
    });
  });
});

describe.skipIf(!client)("what becomes of a WhatsApp message", () => {
  const sent = async (tx: DatabaseTransaction, shop: Awaited<ReturnType<typeof seedWhatsAppShop>>, sid: string) => {
    const chat = await shop.chat();
    const messageId = await shop.write(chat.conversationId);
    await shop.send(messageId);
    await markSmsSent({ db: shop.db }, { businessId: shop.businessId, messageId, providerMessageId: sid });
    const report = async (providerStatus: string, providerErrorCode?: string) => await updateSmsDeliveryStatus({ db: shop.db }, { businessId: shop.businessId, providerMessageId: sid, messageId, providerStatus, ...(providerErrorCode ? { providerErrorCode } : {}) });
    const message = async () => (await shop.thread()).find((row) => row.id === messageId);
    return { messageId, report, message };
  };

  it("is read once the customer opens it, which a late delivery report doesn't undo", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const reply = await sent(tx, shop, "SMread");
      expect(await reply.report("delivered")).toBe(true);
      expect(await reply.report("read")).toBe(true);
      expect(await reply.message()).toMatchObject({ status: "read", providerStatus: "read" });
      await asWorker(tx);
      // A late delivery report takes nothing back.
      expect(await reply.report("delivered")).toBe(false);
      expect(await reply.message()).toMatchObject({ status: "read" });
    });
  });

  it("fails for the team when WhatsApp says the 24 hours are over, and says so for WhatsApp", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const reply = await sent(tx, shop, "SMlate");
      expect(await reply.report("failed", "63016")).toBe(true);
      expect(await reply.message()).toMatchObject({ status: "failed", providerStatus: "failed:63016" });
      expect(await shop.alerts()).toEqual(["WhatsApp delivery failed"]);
      const [alert] = await tx.select({ kind: operatorNotificationDeliveries.eventKind }).from(operatorNotificationDeliveries).where(eq(operatorNotificationDeliveries.businessId, shop.businessId));
      expect(alert).toEqual({ kind: "smsFailed" });
    });
  });

  it("counts in the next day's summary by what it's about, a customer's message or one that failed, not as an SMS", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx, { whatsappMode: "off" });
      await asOwner(tx);
      await tx.insert(operatorNotificationPreferences).values({ businessId: shop.businessId, userId: shop.owner, eventPreferences: defaultOperatorNotificationEventPreferences(), dailySummaryEnabled: true, dailySummarySendTime: "00:00" });
      await shop.receive({ from: vancouverNumber() });
      await (await sent(tx, shop, "SMnot")).report("failed", "63016");
      // The next day at the business, by the clock that dated the alerts.
      const clock = await tx.execute(sql`select now() as now`);
      const tomorrow = DateTime.fromJSDate(new Date((clock.rows[0] as { now: string | Date }).now)).setZone("America/Vancouver").plus({ days: 1 }).toJSDate();
      await asWorker(tx);
      expect(await queueDailyOperatorSummaries({ db: shop.db }, { businessId: shop.businessId, now: tomorrow })).toEqual({ eligible: 1, queued: 1 });
      await asOwner(tx);
      const [summary] = await tx.select({ body: operatorNotificationDeliveries.body }).from(operatorNotificationDeliveries).where(and(eq(operatorNotificationDeliveries.businessId, shop.businessId), eq(operatorNotificationDeliveries.eventKind, "dailyDigest")));
      expect(summary!.body).toMatch(/had 2 alerts:\n\nAlerts about customers' messages: 1\nMessages that failed to send: 1$/);
    });
  });

  it("is named in a person's alert settings at a business with a number there alone", async () => {
    await run(async (tx) => {
      const whatsapp = async (shop: WhatsAppShop) => (await shop.asOperator(async (appTx) => await loadNotificationPreferencesInTransaction(appTx, { userId: shop.owner, businessId: shop.businessId }))).whatsapp;
      expect(await whatsapp(await seedWhatsAppShop(tx, { sender: "offline" }))).toBe(true);
      expect(await whatsapp(await seedWhatsAppShop(tx, { sender: "none" }))).toBe(false);
    });
  });

  it("tells the operator Twilio's reason for one that didn't get there, which only they can act on, as when Meta locked the number", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const lines: string[] = [];
      const warn = vi.spyOn(console, "warn").mockImplementation((line) => { lines.push(String(line)); });
      const [locked, read] = [await sent(tx, shop, "SMlocked"), await sent(tx, shop, "SMfine")];
      expect(await read.report("read")).toBe(true);
      expect(await locked.report("failed", "63051")).toBe(true);
      // The same report again changes nothing, so it says nothing.
      expect(await locked.report("failed", "63051")).toBe(false);
      warn.mockRestore();
      expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([{ level: "warn", message: "ops.twilio.whatsapp_undelivered", businessId: shop.businessId, messageId: locked.messageId, providerStatus: "failed:63051" }]);
    });
  });

  it("fails with the reason it's held", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ from: vancouverNumber() });
      const messageId = await shop.write(chat.conversationId);
      await asOwner(tx);
      await tx.delete(whatsappSenders).where(eq(whatsappSenders.businessId, shop.businessId));
      expect(await shop.send(messageId)).toEqual({ ok: false, reason: "no_sender" });
      await markSmsFailed({ db: shop.db }, { businessId: shop.businessId, messageId, failure: { held: "no_sender" } });
      expect((await shop.thread()).find((row) => row.id === messageId)).toMatchObject({ status: "failed", providerStatus: "held:no_sender" });
    });
  });
});
