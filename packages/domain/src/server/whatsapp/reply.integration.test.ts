import { randomInt } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { billingAccounts, billingUsageEvents, contacts, conversations, messages, operatorNotificationDeliveries, receptionistProfiles, smsConsentEvents, textReplyRuns, textReplySettings, whatsappSenders, withBusinessTransaction, type DatabaseTransaction } from "@lobbystack/db";
import type { TextReplyQuietReason } from "@lobbystack/shared";

import { setAutomationState } from "../conversations";
import { listHandoffConversations } from "../operatorActivity";
import { recordSmsProviderPricing } from "../sms";
import { decideTextReply, type TextReplyAlert } from "../textReplies/decide";
import { loadTextReplyWork, recordAssistantOptOut, recordQuietTextReply, saveTextReply, startTextReplyWriting, type TextReplyWork } from "../textReplies/job";
import { prepareTextReplyInTransaction } from "../textReplies/prepare";
import { saveTextReplyReceptionistInTransaction, textRepliesRanOutInTransaction } from "../textReplies/receptionists";
import { loadTextReplyModeInTransaction, saveTextReplyModeInTransaction } from "../textReplies/settings";
import { holdTextReplyUsage, textReplyUsageKey } from "../textReplies/usage";
import { asApp, asOwner, asWorker, minutesAgo, rollbackTest, seedWhatsAppShop, vancouverNumber, whatsappTestClient, whatsappUserId, type WhatsAppShop } from "./fixtures.testing";
import { whatsappStopReply } from "./keywords";

// The texts' reply job in a WhatsApp chat (docs/features/whatsapp.md): the
// same steps, by WhatsApp's own setting, numbers, keywords and opt-out.

const client = whatsappTestClient();
afterAll(async () => { await client?.pool.end(); });
afterEach(() => { vi.unstubAllEnvs(); });

const run = (test: (tx: DatabaseTransaction) => Promise<void>) => rollbackTest(client!, test);

async function loadWork(tx: DatabaseTransaction, shop: WhatsAppShop, messageId: string): Promise<TextReplyWork> {
  await asWorker(tx);
  const work = await loadTextReplyWork({ db: shop.db }, { businessId: shop.businessId, messageId, hasMedia: false });
  if (!work || "interrupted" in work) throw new Error("The message has no work to do.");
  return work;
}
/** What the job decides for a message, with the deployment's switch on and a model to answer. */
const decide = (work: TextReplyWork) => decideTextReply({ ...work.decision, enabled: true, deploymentDayCap: 2_000, modelConfigured: true, picturesEnabled: false }, new Date());

describe.skipIf(!client)("reading a WhatsApp message to answer", () => {
  it("goes by Answer WhatsApp and the WhatsApp number, with Answer texts off, and reads the chat alone", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ body: "How much is a cleaning?" });
      await shop.insert(chat.conversationId, { body: "Hello!", direction: "inbound", at: minutesAgo(9) });
      await shop.insert(chat.conversationId, { body: "Hi! How can I help?", direction: "outbound", at: minutesAgo(8), aiGenerated: true });
      const work = await loadWork(tx, shop, chat.messageId);
      expect(work).toMatchObject({ channel: "whatsapp", conversationId: chat.conversationId, texterPhone: chat.from, firstReply: false, inFlight: false });
      expect(work.decision).toMatchObject({ channel: "whatsapp", mode: "always", receptionistAnswers: true, businessNumber: shop.number, reachable: true, newerText: false });
      expect(work.history).toEqual([
        { role: "user", content: "Hello!" },
        { role: "assistant", content: "Hi! How can I help?" },
        { role: "user", content: "How much is a cleaning?" },
      ]);
      expect(decide(work)).toEqual({ answer: true });
      // Answer texts alone answers no WhatsApp message.
      await asOwner(tx);
      await tx.update(textReplySettings).set({ mode: "always", whatsappMode: "off" }).where(eq(textReplySettings.businessId, shop.businessId));
      expect(decide(await loadWork(tx, shop, chat.messageId))).toEqual({ answer: false, reason: "mode_off", alert: "today" });
    });
  });

  it("answers a customer in the US, and leaves to the team one abroad, a toll-free number, one who hides their number and the business's own", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const decided = async (from: string) => decide(await loadWork(tx, shop, (await shop.chat({ from })).messageId));
      expect(await decided(`+1212${randomInt(2, 10)}${String(randomInt(0, 1_000_000)).padStart(6, "0")}`)).toEqual({ answer: true });
      for (const from of ["+447911123456", "+18445550123", whatsappUserId(), shop.number]) {
        expect(await decided(from), from).toEqual({ answer: false, reason: "texter_number", alert: "today" });
      }
    });
  });

  it("answers at a WhatsApp number from any country, which the carriers' rules for texts don't reach", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx, { sender: "none" });
      const abroad = `+4420${randomInt(70_000_000, 79_999_999)}`;
      await asOwner(tx);
      await tx.insert(whatsappSenders).values({ businessId: shop.businessId, e164: abroad });
      const { messageId } = await shop.receive({ from: vancouverNumber(), to: abroad, replies: true });
      expect((await shop.outbox("sms.answer")).map((job) => job.aggregateId)).toEqual([messageId]);
      expect(decide(await loadWork(tx, shop, messageId!))).toEqual({ answer: true });
    });
  });

  it("leaves a file sent alone to the team, and answers once the customer asks something about it", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const from = vancouverNumber();
      const { messageId } = await shop.receive({ from, body: "Estimate.pdf", media: [{ sid: `ME${"1".repeat(32)}`, contentType: "application/pdf" }], replies: true });
      expect(decide(await loadWork(tx, shop, messageId!))).toEqual({ answer: false, reason: "media_only", alert: "today" });
      await tx.update(messages).set({ createdAt: minutesAgo(1) }).where(eq(messages.id, messageId!));
      const question = await shop.receive({ from, body: "Is this price right?", replies: true });
      const work = await loadWork(tx, shop, question.messageId!);
      expect(decide(work)).toEqual({ answer: true });
      expect(work.history).toEqual([{ role: "user", content: "Estimate.pdf [file]" }, { role: "user", content: "Is this price right?" }]);
    });
  });

  it("answers nobody without a WhatsApp number that's online, though the business can text", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx, { sender: "offline" });
      expect(decide(await loadWork(tx, shop, (await shop.chat()).messageId))).toEqual({ answer: false, reason: "business_number", alert: "today" });
    });
  });

  it("answers the words that are only a text's keywords, and reads a STOP as no message", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ body: "Hi there", at: minutesAgo(3) });
      await shop.insert(chat.conversationId, { body: "STOP", direction: "inbound", at: minutesAgo(2) });
      expect((await loadWork(tx, shop, chat.messageId)).decision.newerText).toBe(false);
      const cancel = await shop.insert(chat.conversationId, { body: "Cancel", direction: "inbound", at: minutesAgo(1) });
      expect((await loadWork(tx, shop, chat.messageId)).decision.newerText).toBe(true);
      expect((await loadWork(tx, shop, cancel)).history).toEqual([{ role: "user", content: "Hi there" }, { role: "user", content: "Cancel" }]);
    });
  });

  it("still answers a question the customer sent just before opting out and in again", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ body: "How much is a cleaning?", at: minutesAgo(4) });
      await shop.insert(chat.conversationId, { body: "STOP", direction: "inbound", at: minutesAgo(3) });
      await shop.insert(chat.conversationId, { body: "Start", direction: "inbound", at: minutesAgo(2) });
      expect((await loadWork(tx, shop, chat.messageId)).decision.newerText).toBe(false);
      expect(await saveTextReply({ db: shop.db }, { ...chat.keys, body: "A cleaning is $120.", segments: 1 })).toMatchObject({ saved: true });
      // From a customer who never opted out it's an ordinary message, which gets its own answer.
      const other = await shop.chat({ body: "How much is a cleaning?", at: minutesAgo(4) });
      await shop.insert(other.conversationId, { body: "Start", direction: "inbound", at: minutesAgo(3) });
      expect((await loadWork(tx, shop, other.messageId)).decision.newerText).toBe(true);
    });
  });

  it("answers the last of two messages that came in the same millisecond, and only that one", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const at = minutesAgo(1);
      const first = await shop.chat({ body: "How much is a cleaning?", at });
      const last = await shop.insert(first.conversationId, { body: "And are you open Saturday?", direction: "inbound", at });
      // The database keeps the microseconds a Date drops.
      await tx.update(messages).set({ createdAt: sql`${messages.createdAt} + interval '1 microsecond'` }).where(eq(messages.id, last));
      expect((await loadWork(tx, shop, first.messageId)).decision.newerText).toBe(true);
      expect(await loadWork(tx, shop, last)).toMatchObject({ decision: { newerText: false }, history: [{ role: "user", content: "How much is a cleaning?" }, { role: "user", content: "And are you open Saturday?" }] });
      expect(await saveTextReply({ db: shop.db }, { ...first.keys, body: "A cleaning is $120.", segments: 1 })).toEqual({ saved: false, reason: "newer_text" });
      expect(await saveTextReply({ db: shop.db }, { ...first.keys, messageId: last, body: "It's $120, and we open at 9 on Saturday.", segments: 1 })).toMatchObject({ saved: true });
    });
  });
});

describe.skipIf(!client)("saving a reply on WhatsApp", () => {
  it("sends it on WhatsApp, takes one unit of the replies' allowance and keeps it there whatever Twilio counts", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat();
      await tx.insert(billingAccounts).values({ businessId: shop.businessId, billingKey: `business:${shop.businessId}`, plan: "starter", billingInterval: "monthly", subscriptionState: "active" });
      const held = async () => {
        await asOwner(tx);
        return (await tx.select({ quantity: billingUsageEvents.quantity }).from(billingUsageEvents).where(eq(billingUsageEvents.sourceKey, textReplyUsageKey(chat.messageId))))[0]?.quantity;
      };
      await asWorker(tx);
      expect(await holdTextReplyUsage({ db: shop.db }, { businessId: shop.businessId, messageId: chat.messageId })).toMatchObject({ allowed: true });
      expect(await startTextReplyWriting({ db: shop.db }, chat.keys)).toBe(true);
      const saved = await saveTextReply({ db: shop.db }, { ...chat.keys, body: "A cleaning is $120.", segments: 1 });
      expect(saved).toEqual({ saved: true, replyMessageId: expect.any(String) });
      const replyMessageId = (saved as { replyMessageId: string }).replyMessageId;
      expect((await shop.thread()).at(-1)).toMatchObject({ id: replyMessageId, channel: "whatsapp", aiGenerated: true, status: "queued" });
      expect((await shop.outbox("sms.send")).map((job) => job.payload)).toEqual([{ messageId: replyMessageId }]);
      expect(await shop.alerts()).toEqual(["New WhatsApp conversation"]);
      expect(await held()).toBe(1);

      expect(await shop.send(replyMessageId)).toMatchObject({ ok: true, to: `whatsapp:${chat.from}`, from: `whatsapp:${shop.number}` });
      await asOwner(tx);
      await tx.execute(`update public.messages set provider_message_id = 'SMpriced' where id = '${replyMessageId}'`);
      await asWorker(tx);
      expect(await recordSmsProviderPricing({ db: shop.db }, { businessId: shop.businessId, providerMessageId: "SMpriced", providerPrice: -0.005, providerPriceUnit: "USD", providerCostUsd: 0.005, providerNumSegments: 1 })).toBe(true);
      expect(await held()).toBe(1);
    });
  });

  it("goes quiet when the customer wrote again, or opted out of WhatsApp, meanwhile", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const again = await shop.chat({ at: minutesAgo(2) });
      await shop.insert(again.conversationId, { body: "Cancel", direction: "inbound", at: minutesAgo(1) });
      await asWorker(tx);
      expect(await saveTextReply({ db: shop.db }, { ...again.keys, body: "Yes, we are.", segments: 1 })).toEqual({ saved: false, reason: "newer_text" });
      const left = await shop.chat({ at: minutesAgo(2) });
      await tx.update(contacts).set({ whatsappOptedOutAt: minutesAgo(1) }).where(eq(contacts.id, left.contactId));
      await asWorker(tx);
      expect(await saveTextReply({ db: shop.db }, { ...left.keys, body: "Yes, we are.", segments: 1 })).toEqual({ saved: false, reason: "unreachable" });
    });
  });

  it("hands the chat to the team when the customer asks for a person, and says it was on WhatsApp", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ body: "Can I talk to someone?" });
      await asWorker(tx);
      expect(await saveTextReply({ db: shop.db }, { ...chat.keys, body: "Someone from the team will write back here.", segments: 1, passToTeam: { reason: "A crown" } })).toMatchObject({ saved: true });
      expect((await shop.conversations())[0]).toMatchObject({ state: "human_handoff", teamRequestedAt: expect.any(Date) });
      const [alert] = await tx.select({ subject: operatorNotificationDeliveries.subject, body: operatorNotificationDeliveries.body }).from(operatorNotificationDeliveries).where(eq(operatorNotificationDeliveries.businessId, shop.businessId));
      expect(alert).toMatchObject({ subject: "A customer is asking for a person", body: expect.stringContaining("Someone writing to the business on WhatsApp") });
      // The team may read it on Monday, when WhatsApp takes no answer any more.
      expect(alert?.body).toContain("Reply from Messages: the receptionist won't answer this conversation until someone does. WhatsApp lets you reply only within 24 hours of their last message.");
      expect(alert?.body).toContain("What they need: A crown");
      expect(alert?.body).not.toMatch(/\btext/i);
    });
  });

  it("counts a business's replies on both channels toward its cap", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const [first, second] = [await shop.chat(), await shop.chat()];
      const [texts] = await tx.insert(conversations).values({ businessId: shop.businessId, contactId: first.contactId, channel: "sms" }).returning({ id: conversations.id });
      const text = await shop.insert(texts!.id, { body: "Are you open?", direction: "inbound", at: minutesAgo(3), channel: "sms" });
      await tx.insert(textReplyRuns).values({ businessId: shop.businessId, conversationId: texts!.id, inboundMessageId: text, outcome: "answered", segments: 1 });
      await asWorker(tx);
      await saveTextReply({ db: shop.db }, { ...first.keys, body: "Yes, we are.", segments: 1 });
      expect((await loadWork(tx, shop, second.messageId)).decision.answered).toMatchObject({ conversationDay: 0, businessDay: 2 });
    });
  });

  it("alerts the team once a chat about messages the receptionist leaves to them, until someone answers", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ from: "+447911123456", at: minutesAgo(9) });
      // A chat may alert again once the hour turns, which it mustn't in the middle of this.
      const now = new Date("2027-01-12T17:05:00Z");
      const quiet = async (messageId: string) => {
        await asWorker(tx);
        expect(await recordQuietTextReply({ db: shop.db }, { ...chat.keys, messageId, outcome: "quiet", reason: "texter_number", alert: "today", now })).toBe(true);
      };
      await quiet(chat.messageId);
      for (const minutes of [8, 7]) await quiet(await shop.insert(chat.conversationId, { body: "Hello?", direction: "inbound", at: minutesAgo(minutes) }));
      expect(await shop.alerts()).toEqual(["New message needs a reply"]);
      const [alert] = await tx.select({ body: operatorNotificationDeliveries.body }).from(operatorNotificationDeliveries).where(eq(operatorNotificationDeliveries.businessId, shop.businessId));
      expect(alert?.body).toBe("A customer sent a message. Open the inbox to respond. WhatsApp lets you reply only within 24 hours of their last message.");
      // One whose reply failed says so each time, and the chat still alerts once.
      const failed = await shop.insert(chat.conversationId, { body: "Anyone?", direction: "inbound", at: minutesAgo(6) });
      await asWorker(tx);
      await recordQuietTextReply({ db: shop.db }, { ...chat.keys, messageId: failed, outcome: "failed", reason: "generation_failed", now });
      expect((await shop.alerts()).filter((subject) => subject === "New message needs a reply")).toHaveLength(1);

      await shop.insert(chat.conversationId, { body: "Hi, how can we help?", direction: "outbound", at: minutesAgo(5), sentByUserId: shop.owner });
      await quiet(await shop.insert(chat.conversationId, { body: "A crown", direction: "inbound", at: minutesAgo(4) }));
      expect((await shop.alerts()).filter((subject) => subject === "New message needs a reply")).toHaveLength(2);
      // The receptionist's answer counts as the team's does.
      await shop.insert(chat.conversationId, { body: "A crown takes two visits.", direction: "outbound", at: minutesAgo(3), aiGenerated: true });
      for (const minutes of [2, 1]) await quiet(await shop.insert(chat.conversationId, { body: "", direction: "inbound", at: minutesAgo(minutes) }));
      expect((await shop.alerts()).filter((subject) => subject === "New message needs a reply")).toHaveLength(3);
    });
  });

  it("tells the team of a customer's next message though the alert about the one before came after their answer", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ body: "Can I come at 2 today?", at: minutesAgo(3) });
      const teamHasIt = async (messageId: string) => {
        await asWorker(tx);
        await recordQuietTextReply({ db: shop.db }, { ...chat.keys, messageId, outcome: "quiet", reason: "team_has_it", alert: "today" });
      };
      await shop.insert(chat.conversationId, { body: "Yes, 2 pm works.", direction: "outbound", at: minutesAgo(2), sentByUserId: shop.owner });
      await teamHasIt(chat.messageId);
      expect(await shop.alerts()).toHaveLength(1);
      await teamHasIt(await shop.insert(chat.conversationId, { body: "Sorry, I can't make it. Could you do 5?", direction: "inbound", at: minutesAgo(1) }));
      expect(await shop.alerts()).toHaveLength(2);
    });
  });

  it("tells the team of a picture sent while the receptionist answered the message before it, though the chat alerted that hour", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ body: "", at: minutesAgo(5) });
      const now = new Date("2027-01-12T17:05:00Z");
      const file = async (messageId: string) => {
        await asWorker(tx);
        await recordQuietTextReply({ db: shop.db }, { ...chat.keys, messageId, outcome: "quiet", reason: "media_only", alert: "today", now });
        return (await shop.alerts()).filter((subject) => subject === "New message needs a reply");
      };
      expect(await file(chat.messageId)).toHaveLength(1);
      const question = await shop.insert(chat.conversationId, { body: "Can I book tomorrow at 3?", direction: "inbound", at: minutesAgo(4) });
      const picture = await shop.insert(chat.conversationId, { body: "", direction: "inbound", at: minutesAgo(3) });
      await asWorker(tx);
      expect(await saveTextReply({ db: shop.db }, { ...chat.keys, messageId: question, body: "You're booked for tomorrow at 3.", segments: 1, acted: true, tools: ["bookAppointment"] })).toMatchObject({ saved: true });
      expect(await file(picture)).toHaveLength(2);
    });
  });

  it("leaves the team alone about a message it comes to late, once they have answered the customer", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ at: minutesAgo(30) });
      expect(decide(await loadWork(tx, shop, chat.messageId))).toEqual({ answer: false, reason: "stale", alert: "today" });
      await shop.insert(chat.conversationId, { body: "Yes, from 9 to 1.", direction: "outbound", at: minutesAgo(20), sentByUserId: shop.owner });
      expect(decide(await loadWork(tx, shop, chat.messageId))).toEqual({ answer: false, reason: "replied_since", alert: "none" });
    });
  });

  it("counts the receptionist as out of replies from the allowance or a cap on until it answers again, and refreshes Messages", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ at: minutesAgo(9) });
      const ranOut = async () => await shop.asOperator(async (appTx) => await textRepliesRanOutInTransaction(appTx, { businessId: shop.businessId, conversationId: chat.conversationId }));
      const quiet = async (messageId: string, minutes: number, reason: TextReplyQuietReason, alert: TextReplyAlert) => {
        await asWorker(tx);
        await recordQuietTextReply({ db: shop.db }, { ...chat.keys, messageId, outcome: "quiet", reason, alert });
        // Everything a test's transaction saves is otherwise from the same moment.
        await asOwner(tx);
        await tx.update(textReplyRuns).set({ createdAt: minutesAgo(minutes) }).where(eq(textReplyRuns.inboundMessageId, messageId));
      };
      const message = async (minutes: number) => await shop.insert(chat.conversationId, { body: "And on Sunday?", direction: "inbound", at: minutesAgo(minutes) });
      expect(await ranOut()).toBe(false);
      await quiet(chat.messageId, 9, "allowance_used", "allowance");
      expect(await ranOut()).toBe(true);
      expect((await shop.outbox("realtime.publish")).map((row) => row.payload)).toContainEqual({ type: "conversation.updated", entityId: chat.conversationId });
      // Of several messages in a row, the last one's job decides.
      await quiet(await message(8), 8, "newer_text", "none");
      expect(await ranOut()).toBe(true);
      await tx.insert(textReplyRuns).values({ businessId: shop.businessId, conversationId: chat.conversationId, inboundMessageId: await message(7), outcome: "answered", segments: 1, createdAt: minutesAgo(7) });
      expect(await ranOut()).toBe(false);
      await quiet(await message(6), 6, "cap_conversation_hour", "cap");
      expect(await ranOut()).toBe(true);
      // A file it leaves to the team stops nothing: it answers the next message.
      await quiet(await message(5), 5, "media_only", "today");
      expect(await ranOut()).toBe(false);
    });
  });

  it("counts it as out of replies only while a cap lasts, an hour or a day", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat();
      await tx.insert(textReplyRuns).values({ businessId: shop.businessId, conversationId: chat.conversationId, inboundMessageId: chat.messageId, outcome: "quiet" });
      const ranOut = async (reason: TextReplyQuietReason, minutes: number) => {
        await asOwner(tx);
        await tx.update(textReplyRuns).set({ reason, createdAt: minutesAgo(minutes) }).where(eq(textReplyRuns.inboundMessageId, chat.messageId));
        return await shop.asOperator(async (appTx) => await textRepliesRanOutInTransaction(appTx, { businessId: shop.businessId, conversationId: chat.conversationId }));
      };
      expect([await ranOut("cap_conversation_hour", 55), await ranOut("cap_conversation_hour", 65)]).toEqual([true, false]);
      for (const reason of ["cap_conversation_day", "cap_business_day", "cap_deployment_day"] as const) {
        expect([await ranOut(reason, 23 * 60), await ranOut(reason, 25 * 60)], reason).toEqual([true, false]);
      }
      // What a plan includes doesn't come back with the day.
      expect(await ranOut("allowance_used", 25 * 60)).toBe(true);
    });
  });

  it("says that texts and WhatsApp both wait for the team once the replies they share run out, whichever took the last one", async () => {
    await run(async (tx) => {
      vi.stubEnv("AI_WHATSAPP_REPLIES_ENABLED", "true");
      const shop = await seedWhatsAppShop(tx, { mode: "always" });
      const alerts = async () => { await asOwner(tx); return await tx.select({ subject: operatorNotificationDeliveries.subject, body: operatorNotificationDeliveries.body }).from(operatorNotificationDeliveries).where(eq(operatorNotificationDeliveries.businessId, shop.businessId)); };
      const [text, chat] = [await shop.chat(), await shop.chat()];
      await asWorker(tx);
      await recordQuietTextReply({ db: shop.db }, { ...text.keys, channel: "sms", outcome: "quiet", reason: "allowance_used", alert: "allowance" });
      await recordQuietTextReply({ db: shop.db }, { ...chat.keys, outcome: "quiet", reason: "cap_deployment_day", alert: "deployment" });
      expect(await alerts()).toEqual(expect.arrayContaining([
        { subject: "Text and WhatsApp replies paused for the business", body: "The receptionist has used all the replies to texts and WhatsApp messages that the business's plan or pack includes, so new texts and WhatsApp messages wait for the team until more are included: next month, or on another plan or a pack. Open the inbox to reply." },
        { subject: "Text and WhatsApp replies paused for now", body: "The receptionist can't answer texts and WhatsApp messages right now, so new texts and WhatsApp messages wait for the team until it can again. Open the inbox to reply." },
      ]));
    });
  });

  it("says that texts wait, and nothing of WhatsApp, to a business without a number there, whoever else on the deployment has one", async () => {
    await run(async (tx) => {
      vi.stubEnv("AI_WHATSAPP_REPLIES_ENABLED", "true");
      const shop = await seedWhatsAppShop(tx, { mode: "always", sender: "none" });
      const [first, second] = [await shop.chat(), await shop.chat()];
      await asWorker(tx);
      await recordQuietTextReply({ db: shop.db }, { ...first.keys, channel: "sms", outcome: "quiet", reason: "allowance_used", alert: "allowance" });
      await recordQuietTextReply({ db: shop.db }, { ...second.keys, channel: "sms", outcome: "quiet", reason: "cap_deployment_day", alert: "deployment" });
      const alerts = await tx.select({ subject: operatorNotificationDeliveries.subject, body: operatorNotificationDeliveries.body }).from(operatorNotificationDeliveries).where(eq(operatorNotificationDeliveries.businessId, shop.businessId));
      expect(alerts.map((alert) => alert.subject)).toEqual(expect.arrayContaining(["Text replies paused for the business", "Text replies paused for now"]));
      expect(JSON.stringify(alerts)).not.toContain("WhatsApp");
    });
  });

  it("tells the team about a reply that failed in WhatsApp's words", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat();
      await asWorker(tx);
      expect(await recordQuietTextReply({ db: shop.db }, { ...chat.keys, outcome: "failed", reason: "generation_timeout", acted: true, tools: ["bookAppointment"] })).toBe(true);
      const rows = await tx.select({ kind: operatorNotificationDeliveries.eventKind, subject: operatorNotificationDeliveries.subject, body: operatorNotificationDeliveries.body }).from(operatorNotificationDeliveries).where(eq(operatorNotificationDeliveries.businessId, shop.businessId));
      expect(rows.find((row) => row.kind === "aiReplyFailed")).toMatchObject({ subject: "The receptionist couldn't answer a WhatsApp message", body: expect.stringContaining("a customer's WhatsApp message, after it had already booked an appointment") });
    });
  });
});

describe.skipIf(!client)("opting out of WhatsApp in the customer's own words", () => {
  it("stops WhatsApp messages with one confirmation, and leaves the consent to texts as it was", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ body: "Please stop messaging me" });
      await tx.update(contacts).set({ smsConsentStatus: "subscribed" }).where(eq(contacts.id, chat.contactId));
      await asWorker(tx);
      expect(await recordAssistantOptOut({ db: shop.db }, { ...chat.keys, language: "fr" })).toBe(true);
      expect(await shop.contacts()).toEqual([expect.objectContaining({ optedOutAt: expect.any(Date), smsConsent: "subscribed" })]);
      expect(await tx.select().from(smsConsentEvents).where(eq(smsConsentEvents.businessId, shop.businessId))).toEqual([]);
      const confirmation = (await shop.thread()).at(-1)!;
      expect(confirmation).toMatchObject({ channel: "whatsapp", direction: "outbound", body: whatsappStopReply("fr"), providerStatus: "compliance_reply", aiGenerated: false });
      expect(await shop.send(confirmation.id)).toMatchObject({ ok: true });
      expect(await shop.audit()).toEqual([expect.objectContaining({ eventType: "contact.whatsapp_opted_out", payload: { source: "assistant:opt_out_request" } })]);
      expect(await shop.alerts()).toEqual([]);
      // Another try of the job says nothing more.
      await asWorker(tx);
      expect(await recordAssistantOptOut({ db: shop.db }, { ...chat.keys, language: "fr" })).toBe(false);
      expect((await shop.thread()).filter((row) => row.direction === "outbound")).toHaveLength(1);
    });
  });
});

describe.skipIf(!client)("Answer WhatsApp and the team", () => {
  it("is saved apart from Answer texts, and leaves the chats the team wrote in today with the team", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx, { whatsappMode: "off", mode: "always" });
      const [theirs, free] = [await shop.chat({ at: minutesAgo(60) }), await shop.chat({ at: minutesAgo(60) })];
      await shop.insert(theirs.conversationId, { body: "We'll call you.", direction: "outbound", at: minutesAgo(30), sentByUserId: shop.owner });
      const [texts] = await tx.insert(conversations).values({ businessId: shop.businessId, contactId: free.contactId, channel: "sms" }).returning({ id: conversations.id });
      await shop.insert(texts!.id, { body: "On our way.", direction: "outbound", at: minutesAgo(30), sentByUserId: shop.owner, channel: "sms" });

      const save = async (mode: "off" | "always") => await shop.asOperator(async (app) => await saveTextReplyModeInTransaction(app, { businessId: shop.businessId, mode, channel: "whatsapp", audit: { actorUserId: shop.owner } }));
      const mode = async (channel: "sms" | "whatsapp") => await shop.asOperator(async (app) => await loadTextReplyModeInTransaction(app, { businessId: shop.businessId, channel }));
      expect(await save("always")).toEqual({ mode: "always", keptWithTeam: 1 });
      expect(await mode("whatsapp")).toBe("always");
      const states = Object.fromEntries((await shop.conversations()).map((row) => [row.id, row.state]));
      expect(states).toEqual({ [theirs.conversationId]: "human_handoff", [free.conversationId]: "ai_active", [texts!.id]: "ai_active" });
      expect(await shop.audit()).toEqual([expect.objectContaining({ eventType: "text_reply_settings.updated", payload: { channel: "whatsapp", mode: "always", previous: "off", keptWithTeam: 1 } })]);

      // Turning it off leaves Answer texts on.
      await save("off");
      expect([await mode("whatsapp"), await mode("sms")]).toEqual(["off", "always"]);
    });
  });

  it("follows each receptionist's own switch, whose return keeps the team's chats too", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ at: minutesAgo(60) });
      await shop.insert(chat.conversationId, { body: "We'll call you.", direction: "outbound", at: minutesAgo(30), sentByUserId: shop.owner });
      const [receptionist] = await tx.select({ id: receptionistProfiles.id }).from(receptionistProfiles).where(eq(receptionistProfiles.businessId, shop.businessId));
      const answers = async (value: boolean) => await shop.asOperator(async (app) => await saveTextReplyReceptionistInTransaction(app, { businessId: shop.businessId, receptionistId: receptionist!.id, answers: value, audit: { actorUserId: shop.owner } }));
      await answers(false);
      expect(decide(await loadWork(tx, shop, chat.messageId))).toMatchObject({ answer: false, reason: "receptionist_off" });
      expect(await answers(true)).toEqual({ ok: true, answers: true, keptWithTeam: 1 });
      expect((await shop.conversations())[0]?.state).toBe("human_handoff");
    });
  });

  it("leaves each of a customer's chats to whoever has it: the team's texts don't take their WhatsApp chat, nor its messages there their texts", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx, { mode: "always" });
      const { contactId, conversationId: chat } = await shop.chat();
      const [texts] = (await tx.insert(conversations).values({ businessId: shop.businessId, contactId, channel: "sms" }).returning({ id: conversations.id })).map((row) => row.id);
      const prepare = async (conversationId: string, channel: "sms" | "whatsapp") => {
        const messageId = await shop.insert(conversationId, { body: "Hi", direction: "inbound", at: new Date(), channel });
        await asWorker(tx);
        return await withBusinessTransaction(shop.db, { businessId: shop.businessId, actorType: "worker" }, async (worker) => await prepareTextReplyInTransaction(worker, { businessId: shop.businessId, conversationId, messageId, to: shop.number, hasMedia: false, channel }));
      };
      const state = async (conversationId: string) => (await shop.conversations()).find((row) => row.id === conversationId)!.state;
      await shop.insert(texts!, { body: "On our way.", direction: "outbound", at: minutesAgo(30), sentByUserId: shop.owner, channel: "sms" });
      expect(await prepare(chat, "whatsapp")).toBe(true);
      expect(await state(chat)).toBe("ai_active");

      // A reply in the chat takes it over, and Resume AI gives it back for good.
      vi.stubEnv("AI_WHATSAPP_REPLIES_ENABLED", "true");
      await shop.write(chat, "It's $180.");
      expect(await prepare(chat, "whatsapp")).toBe(false);
      expect(await state(chat)).toBe("human_handoff");
      expect(await prepare(texts!, "sms")).toBe(true);
      await asApp(tx);
      await setAutomationState({ db: shop.db }, { businessId: shop.businessId, userId: shop.owner, conversationId: chat, state: "ai_active" });
      expect(await prepare(chat, "whatsapp")).toBe(true);
      expect(await prepare(chat, "whatsapp")).toBe(true);
      expect(await state(chat)).toBe("ai_active");
    });
  });

  it("sends the receptionist's answer though the team wrote to the customer on the other channel meanwhile", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx, { mode: "always" });
      const chat = await shop.chat();
      const [texts] = await tx.insert(conversations).values({ businessId: shop.businessId, contactId: chat.contactId, channel: "sms" }).returning({ id: conversations.id });
      await shop.insert(texts!.id, { body: "You're welcome!", direction: "outbound", at: minutesAgo(0.5), sentByUserId: shop.owner, channel: "sms" });
      await asWorker(tx);
      expect(await saveTextReply({ db: shop.db }, { ...chat.keys, body: "A crown is $1,400.", segments: 1 })).toMatchObject({ saved: true });
      expect((await shop.thread()).at(-1)).toMatchObject({ channel: "whatsapp", body: "A crown is $1,400.", aiGenerated: true });
    });
  });

  it("lists the chats the team has on Home only while the receptionist answers WhatsApp, or the customer waits", async () => {
    await run(async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const [taken, waiting] = [await shop.chat(), await shop.chat()];
      await tx.update(conversations).set({ automationState: "human_handoff" }).where(eq(conversations.businessId, shop.businessId));
      await tx.update(conversations).set({ teamRequestedAt: new Date() }).where(eq(conversations.id, waiting.conversationId));
      const listed = async () => (await shop.asOperator(async (app) => await listHandoffConversations(app, shop.businessId))).map((row) => row.id).sort();
      vi.stubEnv("AI_TEXT_REPLIES_ENABLED", "true");
      expect(await listed()).toEqual([waiting.conversationId]);
      vi.stubEnv("AI_WHATSAPP_REPLIES_ENABLED", "true");
      expect(await listed()).toEqual([taken.conversationId, waiting.conversationId].sort());
    });
  });
});
