import { eq } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { contacts, conversations, messages, operatorNotificationDeliveries, whatsappSenders, type DatabaseTransaction } from "@lobbystack/db";

import { loadSmsReachInTransaction, markSmsFailed, markSmsSent, updateSmsDeliveryStatus } from "../sms";
import { asOwner, asWorker, minutesAgo, rollbackTest, seedWhatsAppShop, vancouverNumber, whatsappTestClient, whatsappUserId } from "./fixtures.testing";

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

      await shop.write(chat.conversationId);
      expect(await state(chat.conversationId)).toBe("human_handoff");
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

  it("is read once the customer opens it, which counts as sent to the webhooks once", async () => {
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
