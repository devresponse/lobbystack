import { eq } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { businesses, conversations, inboxItems, infoPackageDeliveries, messages, operatorNotificationDeliveries, withBusinessTransaction, type DatabaseTransaction } from "@lobbystack/db";

import { listAiTraceResources, loadAiTraceResource, recordAiTrace } from "../aiTraces";
import { shareInfoPackageLinkForConversation } from "../infoPackages/chatLinks";
import { activePackage, seedBusiness, textConversation, worker } from "../infoPackages/fixtures.testing";
import { takeMessageForStaff } from "../receptionistActions";
import { loadTextMediaInTransaction, queueExpiredTextMediaDeletionInTransaction, textsWithMediaInTransaction } from "../textMedia";
import { asOwner, asWorker, minutesAgo, rollbackTest, seedWhatsAppShop, whatsappTestClient } from "./fixtures.testing";

// What the rest of the server does with a WhatsApp chat, as with a text
// conversation (docs/features/whatsapp.md): its files, the messages the
// receptionist takes for the team, a package's link and a reply's trace.

const client = whatsappTestClient();
afterAll(async () => { await client?.pool.end(); });
afterEach(() => { vi.unstubAllEnvs(); });

const run = (test: (tx: DatabaseTransaction) => Promise<void>) => rollbackTest(client!, test);

describe.skipIf(!client)("a WhatsApp chat's records", () => {
  it("shows the team a picture, and has Twilio delete its copy once the message expires", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat();
      const [messageSid, mediaSid] = [`MM${"1".repeat(32)}`, `ME${"2".repeat(32)}`];
      const media = [{ sid: mediaSid, contentType: "image/jpeg" }];
      const messageId = await shop.insert(chat.conversationId, { body: "", direction: "inbound", at: minutesAgo(1), providerMessageId: messageSid, media });
      const now = new Date();
      await shop.asOperator(async (app) => {
        expect(await loadTextMediaInTransaction(app, { businessId: shop.businessId, messageId, index: 0 })).toEqual({ messageSid, mediaSid, contentType: "image/jpeg" });
        expect(await textsWithMediaInTransaction(app, { businessId: shop.businessId })).toEqual([{ id: messageId, messageSid, media }]);
      });
      await asOwner(tx);
      await tx.update(messages).set({ contentExpiresAt: minutesAgo(1) }).where(eq(messages.id, messageId));
      await asWorker(tx);
      expect(await withBusinessTransaction(shop.db, { businessId: shop.businessId, actorType: "worker" }, async (job) => await queueExpiredTextMediaDeletionInTransaction(job, { businessId: shop.businessId, now }))).toBe(1);
      expect(await shop.outbox("sms.deleteMedia")).toHaveLength(1);
    });
  });

  it("saves a message for the team as from WhatsApp, and never shows it in the chat", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat();
      await asWorker(tx);
      await takeMessageForStaff({ db: shop.db }, { businessId: shop.businessId, channel: "whatsapp", conversationId: chat.conversationId, callerName: "Jane Roy", callbackPhone: chat.from, message: "Please call about a crown." });
      await asOwner(tx);
      expect(await tx.select({ title: inboxItems.title }).from(inboxItems).where(eq(inboxItems.businessId, shop.businessId))).toEqual([{ title: "WhatsApp message from Jane Roy" }]);
      expect(await tx.select({ subject: operatorNotificationDeliveries.subject, body: operatorNotificationDeliveries.body }).from(operatorNotificationDeliveries).where(eq(operatorNotificationDeliveries.businessId, shop.businessId)))
        .toEqual([{ subject: "New message from a WhatsApp conversation", body: expect.stringContaining("Someone writing to the business on WhatsApp left a message for the team.") }]);
      expect(await shop.thread()).toHaveLength(1);
    });
  });

  it("shares a package's link in the chat, as in a text conversation", async () => {
    vi.stubEnv("PACKAGES_ENABLED", "true");
    await run(async (tx) => {
      const maple = await seedBusiness(tx);
      const packageId = await activePackage(tx, maple);
      const chat = await textConversation(tx, maple);
      await tx.update(conversations).set({ channel: "whatsapp" }).where(eq(conversations.id, chat.conversationId));
      expect(await worker(tx, async (context) => await shareInfoPackageLinkForConversation(context, { businessId: maple.businessId, packageId, conversationId: chat.conversationId, request: "asked", evidence: "Can I see it?", locale: "en" }))).toMatchObject({ status: "shared", packageName: "Move-in package" });
      expect(await tx.select({ channel: infoPackageDeliveries.channel }).from(infoPackageDeliveries).where(eq(infoPackageDeliveries.businessId, maple.businessId))).toEqual([{ channel: "text" }]);
    });
  });

  it("shows a reply's trace, which holds the customer's messages, only to a key that reads texts", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat();
      await tx.update(businesses).set({ aiTracesEnabled: true }).where(eq(businesses.id, shop.businessId));
      await asWorker(tx);
      const traceId = await recordAiTrace({ db: shop.db }, { businessId: shop.businessId, kind: "chat_reply", channel: "whatsapp", conversationId: chat.conversationId, input: "Customer: Are you open Saturday?", output: "Yes." });
      const seen = async (includeTexts: boolean) => await shop.asOperator(async (app) => [(await listAiTraceResources(app, shop.businessId, { limit: 10, includeTexts })).data.map((trace) => trace.id), (await loadAiTraceResource(app, shop.businessId, traceId!, { includeTexts }))?.channel]);
      expect(await seen(true)).toEqual([[traceId], "whatsapp"]);
      expect(await seen(false)).toEqual([[], undefined]);
    });
  });
});
