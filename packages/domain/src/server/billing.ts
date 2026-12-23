import { randomUUID } from "node:crypto";

import { and, desc, eq, gt, gte, inArray, isNull, lt, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";

import { auditLogs, billingAccounts, billingCheckoutRequests, billingCodeRedemptions, billingPackCheckouts, billingTransactions, billingUsageEvents, businesses, enqueueOutbox, providerEvents, users, withBusinessTransaction, type DatabaseTransaction } from "@lobbystack/db";
import { billingErrorCodes, DEFAULT_WEB_CALL_MAX_DURATION_MS, isPaidSubscription, isReplacedSubscription, isUuid, liveSubscriptionStates, MAX_WEB_CALL_MAX_DURATION_MS, planChangeRefusalSentence, type BillingPlanSlug } from "@lobbystack/shared";
import { getPostHogDistinctIdForBusinessSystem } from "@lobbystack/telemetry";
import { logEvent } from "@lobbystack/telemetry/node";

import type { ProviderSubscription } from "@lobbystack/providers/billing/types";

import type { DomainContext } from "./context";
import { recordAffiliateCommissionInTransaction } from "./affiliates";
import { recordProductEventInTransaction } from "./productEvents";
import { enqueueReceptionistAllowanceCheck } from "./receptionists";
import { requireBusinessAdmin } from "../authz";
import { billingCodeCheckout, type BillingCodeRefusal } from "./billingCodes";
import { dateField, numberField, recordObject, stringField } from "./billingFields";
import { applyPackEventInTransaction, applyStripePackRefundInTransaction, packsGiveWayToSubscriptionInTransaction, subscriptionLiveSince, type PackEventInput } from "./billingPackEvents";
import { clearPackNumberReleaseInTransaction } from "./billingPacks";
import { limitsFor, polarProductLinks, readBillingCatalogSnapshot, readBillingPlanLimitBook } from "./billingPlans";
import { readLiveTopUps, topUpBalance } from "./billingTopUps";
import { readBillingDeployment } from "./billingProvider";
import { correctUsageInTransaction, enqueueUsageSyncInTransaction, getUsageStatusInTransaction, loadBillingContext, loadBusinessPlanLimits, readUsageStatusInTransaction, reserveUsageInTransaction, type UsageStatus } from "./usage";

export type BillingCheckoutTarget = "starter" | "pro";
export type BillingInterval = "monthly" | "annual";

export type WebVoiceBillingAllowance = {
  allowed: boolean;
  errorCode: typeof billingErrorCodes.voiceLimitReached | null;
  maxDurationMs: number;
  plan: BillingPlanSlug;
};

export function normalizeWebCallMaxDurationMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return DEFAULT_WEB_CALL_MAX_DURATION_MS;
  return Math.min(Math.floor(value), MAX_WEB_CALL_MAX_DURATION_MS);
}

// A browser call gets the seconds a phone call could still reserve, up to the
// length asked for.
function webVoiceBillingAllowance(status: UsageStatus, maxDurationMs: number | undefined): WebVoiceBillingAllowance {
  const requested = normalizeWebCallMaxDurationMs(maxDurationMs);
  const remaining = Math.min(requested / 1_000, status.voiceSecondsLeft ?? Number.POSITIVE_INFINITY) * 1_000;
  return {
    allowed: remaining >= 1,
    errorCode: remaining < 1 ? billingErrorCodes.voiceLimitReached : null,
    maxDurationMs: Math.min(requested, Math.floor(remaining)),
    plan: status.plan,
  };
}

export async function getWebVoiceBillingAllowance(
  context: DomainContext,
  input: { businessId: string; maxDurationMs?: number },
): Promise<WebVoiceBillingAllowance> {
  // Decides whether to offer a call without writing; the call's reservation counts again.
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => webVoiceBillingAllowance(await readUsageStatusInTransaction(tx, { businessId: input.businessId }), input.maxDurationMs));
}

export async function reserveWebVoiceUsageInTransaction(
  tx: DatabaseTransaction,
  input: { businessId: string; callId: string; maxDurationMs?: number },
): Promise<WebVoiceBillingAllowance> {
  const allowance = webVoiceBillingAllowance(await getUsageStatusInTransaction(tx, { businessId: input.businessId }), input.maxDurationMs);
  if (!allowance.allowed) return allowance;
  if (allowance.plan === "self_host") return allowance;
  const reservation = await reserveUsageInTransaction(tx, { businessId: input.businessId, usageKind: "voice_seconds", sourceKey: `voice:${input.callId}`, quantity: allowance.maxDurationMs / 1_000 });
  if (!reservation.allowed) {
    return { allowed: false, errorCode: billingErrorCodes.voiceLimitReached, maxDurationMs: 0, plan: allowance.plan };
  }
  return allowance;
}

export async function finalizeWebVoiceUsageInTransaction(
  tx: DatabaseTransaction,
  input: { businessId: string; callId: string; durationSeconds: number },
): Promise<void> {
  const existing = (await tx.select({ id: billingUsageEvents.id }).from(billingUsageEvents).where(and(eq(billingUsageEvents.businessId, input.businessId), eq(billingUsageEvents.sourceKey, `voice:${input.callId}`))).limit(1))[0];
  if (!existing) return;
  const usageEventId = await correctUsageInTransaction(tx, { businessId: input.businessId, sourceKey: `voice:${input.callId}`, usageKind: "voice_seconds", quantity: input.durationSeconds });
  await enqueueUsageSyncInTransaction(tx, { businessId: input.businessId, usageEventId });
}

export type WidgetChatBillingAllowance = {
  allowed: boolean;
  errorCode: typeof billingErrorCodes.chatAiLimitReached | typeof billingErrorCodes.chatDailyLimitReached | null;
  plan: BillingPlanSlug;
  /** The day's limit that a chat_daily_limit_reached refusal met. */
  dailyLimit?: number;
};

/** The fewest new website chats the daily limit allows in a day, so the owner of a small plan testing the chat never meets it. */
export const WIDGET_CHAT_DAILY_MINIMUM = 10;

/**
 * How many website chats the receptionist may start in one UTC day
 * (AUDIT-004): `percent` of the chats the business has for the month, or of
 * its packs' chats on a pack, with its live top-ups' chats either way,
 * rounded up and never under ten. A script that
 * gets past the other limits then spends at most that much of the allowance a
 * day, and the team hears about it the first day. Null without a number of
 * chats to take a share of, as on an unlimited plan, or without a percent,
 * when the deployment turned the limit off.
 */
export function widgetChatDailyLimit(allowance: number | null | undefined, percent: number | null | undefined): number | null {
  if (allowance === null || allowance === undefined || !Number.isFinite(allowance) || percent === null || percent === undefined || percent >= 100) return null;
  return Math.max(WIDGET_CHAT_DAILY_MINIMUM, Math.ceil((allowance * percent) / 100));
}

/**
 * The day's limit when this chat would start past it, else null. A chat that
 * already has its reservation keeps going: the limit only stops new ones. The
 * lock, held to the end of the transaction, makes two chats that start at once
 * count one after the other, so the day never goes past its limit.
 */
async function widgetChatDailyLimitReachedInTransaction(
  tx: DatabaseTransaction,
  input: { businessId: string; sourceKey: string; plan: BillingPlanSlug; included: number | null; percent: number | null },
): Promise<number | null> {
  if (input.percent === null) return null;
  const started = (await tx.select({ id: billingUsageEvents.id }).from(billingUsageEvents).where(and(eq(billingUsageEvents.businessId, input.businessId), eq(billingUsageEvents.sourceKey, input.sourceKey), gt(billingUsageEvents.quantity, 0))).limit(1))[0];
  if (started) return null;
  const own = input.plan === "prepaid" ? (await readUsageStatusInTransaction(tx, { businessId: input.businessId })).pack?.chatAiUnits.total ?? null : input.included;
  // A top-up's chats count toward the day's share as the plan's do, so a large one isn't spent ten a day.
  const topUpChats = own === null ? 0 : topUpBalance(await readLiveTopUps(tx, input.businessId))?.allowances.chat_ai_tokens.total ?? 0;
  const limit = widgetChatDailyLimit(own === null ? null : own + topUpChats, input.percent);
  if (limit === null) return null;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`widget-chat-day:${input.businessId}`}, 0))`);
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const startedToday = (await tx.select({ count: sql<number>`count(*)::int` }).from(billingUsageEvents).where(and(eq(billingUsageEvents.businessId, input.businessId), eq(billingUsageEvents.usageKind, "chat_ai_tokens"), gt(billingUsageEvents.quantity, 0), gte(billingUsageEvents.createdAt, dayStart))))[0]?.count ?? 0;
  return startedToday >= limit ? limit : null;
}

export async function getWidgetChatAllowance(
  context: DomainContext,
  input: { businessId: string },
): Promise<WidgetChatBillingAllowance> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    // Decides whether to offer the chat without writing; each chat's reservation counts again.
    const status = await readUsageStatusInTransaction(tx, { businessId: input.businessId });
    // On a pack, chats draw on the packs' chats for their whole length, which blocked says are used up.
    if (status.plan === "prepaid") {
      return status.chatAiBlocked ? { allowed: false, errorCode: billingErrorCodes.chatAiLimitReached, plan: status.plan } : { allowed: true, errorCode: null, plan: status.plan };
    }
    if (status.chatAiTokensIncluded === null || status.overagesBillable) {
      return { allowed: true, errorCode: null, plan: status.plan };
    }
    // A top-up's chats carry on once the month's are used up.
    if (status.chatAiBlocked || Math.max(0, status.chatAiTokensIncluded - status.chatAiTokensUsed) + (status.topUp?.chatAiUnits.left ?? 0) < 1) {
      return { allowed: false, errorCode: billingErrorCodes.chatAiLimitReached, plan: status.plan };
    }
    return { allowed: true, errorCode: null, plan: status.plan };
  });
}

/**
 * Reserves a website chat's one unit of the allowance before the receptionist
 * answers it. `dailyPercent` caps the chats it starts in a UTC day at that
 * share of the allowance (widgetChatDailyLimit); null leaves the day uncapped.
 */
export async function reserveWidgetChatUsageInTransaction(
  tx: DatabaseTransaction,
  input: { businessId: string; conversationId: string; dailyPercent?: number | null },
): Promise<WidgetChatBillingAllowance> {
  const { plan, limits } = await loadBusinessPlanLimits(tx, input.businessId);
  // A pack has no monthly chats: each chat draws one of its chats, for its whole length.
  if (plan === "prepaid" || limits.chatAiTokensIncluded !== null) {
    const sourceKey = `chat:${input.conversationId}`;
    const dailyLimit = await widgetChatDailyLimitReachedInTransaction(tx, { businessId: input.businessId, sourceKey, plan, included: limits.chatAiTokensIncluded, percent: input.dailyPercent ?? null });
    if (dailyLimit !== null) return { allowed: false, errorCode: billingErrorCodes.chatDailyLimitReached, plan, dailyLimit };
    const reservation = await reserveUsageInTransaction(tx, { businessId: input.businessId, usageKind: "chat_ai_tokens", sourceKey, quantity: 1 });
    if (!reservation.allowed) return { allowed: false, errorCode: billingErrorCodes.chatAiLimitReached, plan };
  }
  return { allowed: true, errorCode: null, plan };
}

/** What the dashboard tells someone whose promo code can't be used: every reason the code itself fails reads the same. */
const billingCodeRefusalErrors: Record<BillingCodeRefusal, { status: number; code: string; message: string }> = {
  invalid: { status: 400, code: "promo_invalid", message: "This code isn't valid." },
  current: { status: 409, code: "promo_current", message: "This business is already on that plan." },
  interval: { status: 409, code: "promo_interval", message: "That plan isn't sold with this billing interval." },
};

export function billingCodeRefusalError(refusal: BillingCodeRefusal): Error {
  const { message, ...rest } = billingCodeRefusalErrors[refusal];
  return Object.assign(new Error(message), rest);
}

/**
 * Queues a checkout from the dashboard. With a promo code it sells the plan
 * the code unlocks, at that plan's tier, instead of the target. checkPromoCode
 * runs once the person is known to manage the business, before the code is
 * looked up, so only its own admins spend the business's tries. checkLimit
 * runs only when a new request is made.
 */
export async function createBillingCheckoutRequest(
  context: DomainContext,
  input: { userId: string; businessId: string; target: BillingCheckoutTarget; billingInterval: BillingInterval; promoCode?: string | undefined; billingEmail?: string | undefined; checkPromoCode?: (() => Promise<void>) | undefined; checkLimit?: BillingCheckoutLimit | undefined },
): Promise<string> {
  const { checkPromoCode, ...request } = input;
  return await withBusinessTransaction(context.db, { ...request, actorType: "operator" }, async (tx) => {
    await requireBusinessAdmin(tx, request);
    if (request.promoCode === undefined) return (await createBillingCheckoutRequestInTransaction(tx, request)).id;
    await checkPromoCode?.();
    const sale = await billingCodeCheckout(tx, { businessId: request.businessId, code: request.promoCode, billingInterval: request.billingInterval });
    if ("refusal" in sale) throw billingCodeRefusalError(sale.refusal);
    return (await createBillingCheckoutRequestInTransaction(tx, { ...request, target: sale.offer.tier, promo: { planCode: sale.offer.plan, codeId: sale.offer.codeId } })).id;
  });
}

/** The plan other than the target's standard one that a checkout sells, and the promo code that unlocked it. */
export type BillingCheckoutPromo = { planCode: string; codeId: string };

/** A caller's limit on the checkouts it makes, by business and by the person a checkout is made out to; it throws to refuse. */
export type BillingCheckoutLimit = (subject: { businessId: string; userId: string }) => Promise<void>;

/**
 * Queues a Polar checkout for a plan in the name of the person asking. A
 * business without a Polar customer gets one owned by the billing email they
 * gave, else by their own. A business on a managed plan is refused, because the
 * operator bills it and a Polar subscription would bill it twice, and so is a
 * standard plan the business can't buy (standardCheckoutAllowed). Callers
 * authorize first, and check a promo code with billingCodeCheckout.
 *
 * The person's request for the same plan, interval and billing email that is
 * still pending or processing comes back instead of a new one, so a second
 * click or a retry asks Polar for nothing; created says which. A business that
 * pays through Polar changes plan one request at a time, so two admins at once
 * can't both change its subscription: another open request is a 409
 * plan_change_pending. So is a pack checkout still being made, for any
 * business (openPackCheckout). checkLimit runs only before a new request is
 * made.
 */
export async function createBillingCheckoutRequestInTransaction(
  tx: DatabaseTransaction,
  input: { userId: string; businessId: string; target: BillingCheckoutTarget; billingInterval: BillingInterval; promo?: BillingCheckoutPromo | undefined; billingEmail?: string | undefined; checkLimit?: BillingCheckoutLimit | undefined },
  env: Record<string, string | undefined> = process.env,
): Promise<{ id: string; created: boolean }> {
  // The lock a managed plan takes, so a checkout and a managed plan can't both start at once.
  await lockBillingAccount(tx, input.businessId);
  const [account] = await tx.select({ source: billingAccounts.source, subscriptionState: billingAccounts.subscriptionState, subscriptionId: billingAccounts.subscriptionId, replacedSubscriptionId: billingAccounts.replacedSubscriptionId, plan: billingAccounts.plan }).from(billingAccounts).where(eq(billingAccounts.businessId, input.businessId)).limit(1);
  if (isManagedBillingAccount(account)) throw Object.assign(new Error("This business is on a managed plan, billed directly by the operator."), { status: 409 });
  if (!input.promo && !standardCheckoutAllowed((await loadBillingContext(tx, input.businessId)).plan, input.target)) throw Object.assign(new Error(PAID_PLAN_CHECKOUT_REFUSAL), { status: 409 });
  // Under the lock, so two clicks at once make one request. One older than its 15 minutes fails rather than runs.
  const [open] = await tx.select({ id: billingCheckoutRequests.id }).from(billingCheckoutRequests).where(and(
    eq(billingCheckoutRequests.businessId, input.businessId),
    eq(billingCheckoutRequests.requestedByUserId, input.userId),
    inArray(billingCheckoutRequests.status, ["pending", "processing"]),
    gte(billingCheckoutRequests.createdAt, new Date(Date.now() - BILLING_CHECKOUT_EXPIRES_MS)),
    eq(billingCheckoutRequests.target, input.target),
    eq(billingCheckoutRequests.billingInterval, input.billingInterval),
    input.promo ? and(eq(billingCheckoutRequests.planCode, input.promo.planCode), eq(billingCheckoutRequests.codeId, input.promo.codeId)) : isNull(billingCheckoutRequests.planCode),
    input.billingEmail ? eq(billingCheckoutRequests.billingEmail, input.billingEmail) : isNull(billingCheckoutRequests.billingEmail),
  )).orderBy(desc(billingCheckoutRequests.createdAt)).limit(1);
  if (open) return { id: open.id, created: false };
  // A plan change, as the checkout job reads it: Polar has no check for a change to the product it is already on.
  if (paysThroughPolar(account)) {
    const [other] = await tx.select({ id: billingCheckoutRequests.id }).from(billingCheckoutRequests).where(and(
      eq(billingCheckoutRequests.businessId, input.businessId),
      inArray(billingCheckoutRequests.status, ["pending", "processing"]),
      gte(billingCheckoutRequests.createdAt, new Date(Date.now() - BILLING_CHECKOUT_EXPIRES_MS)),
    )).limit(1);
    if (other) throw Object.assign(new Error("Another plan change for this business is in progress. Try again in a minute."), { status: 409, code: "plan_change_pending" });
  }
  // One purchase at a time across plans and packs: a pack checkout still being made holds the business too.
  if (await openPackCheckout(tx, input.businessId)) throw Object.assign(new Error(OPEN_PURCHASE_REFUSAL), { status: 409, code: "plan_change_pending" });
  await input.checkLimit?.({ businessId: input.businessId, userId: input.userId });
  // The account the subscription will land on, billed through the deployment's provider.
  await tx.insert(billingAccounts).values({ businessId: input.businessId, billingKey: `business:${input.businessId}`, source: readBillingDeployment(env, { withSecret: false }).provider }).onConflictDoNothing({ target: billingAccounts.businessId });
  const [request] = await tx.insert(billingCheckoutRequests).values({
    businessId: input.businessId,
    requestedByUserId: input.userId,
    target: input.target,
    billingInterval: input.billingInterval,
    status: "pending",
    ...(input.promo ? { planCode: input.promo.planCode, codeId: input.promo.codeId } : {}),
    ...(input.billingEmail ? { billingEmail: input.billingEmail } : {}),
  }).returning({ id: billingCheckoutRequests.id });
  if (!request) throw new Error("Billing checkout request could not be created.");
  await enqueueOutbox(tx, {
    topic: "billing.createCheckout",
    businessId: input.businessId,
    aggregateType: "billing_checkout_request",
    aggregateId: request.id,
    dedupeKey: `billing-checkout:${request.id}`,
    payload: { requestId: request.id },
  });
  return { id: request.id, created: true };
}

/**
 * Whether a business can buy a plan without a promo code: any plan while it is
 * free or on a prepaid pack, which the subscription then replaces, and Pro
 * from Starter, as the plan screens offer. Other changes to a paid plan
 * happen in Polar's billing portal.
 */
export function standardCheckoutAllowed(current: BillingPlanSlug, target: BillingCheckoutTarget): boolean {
  return current === "free_cloud" || current === "prepaid" || (current === "starter" && target === "pro");
}

export const PAID_PLAN_CHECKOUT_REFUSAL = "This business already pays for a plan. Change it in the billing portal.";

/**
 * A billing account whose plan the LobbyStack operator runs outside Polar and
 * bills directly. Polar events don't change it unless the business starts a
 * live Polar subscription, which then takes over.
 */
export const MANAGED_BILLING_SOURCE = "managed";

export function isLiveSubscriptionState(state: string | null | undefined): boolean {
  return (liveSubscriptionStates as readonly string[]).includes(state ?? "");
}

/**
 * Whether a business pays for Starter or Pro with a live Polar subscription,
 * which a checkout request then changes instead of starting another. One a
 * prepaid pack replaced counts as ended while the provider confirms it.
 */
function paysThroughPolar(account: { source: string | null; subscriptionState: string | null; subscriptionId: string | null; replacedSubscriptionId: string | null; plan: string | null } | undefined): account is { source: string | null; subscriptionState: string; subscriptionId: string; replacedSubscriptionId: string | null; plan: "starter" | "pro" } {
  return Boolean(account?.subscriptionId) && account?.source !== MANAGED_BILLING_SOURCE && isLiveSubscriptionState(account?.subscriptionState) && !isReplacedSubscription(account) && (account?.plan === "starter" || account?.plan === "pro");
}

// Whether the account's subscription is the one a prepaid pack replaced: in @lobbystack/shared, so the pack modules this one imports use it too.
export { isReplacedSubscription };

/** Whether a billing account is on a managed plan now. An ended managed plan keeps its source, for the finance export, but isn't live. */
export function isManagedBillingAccount(account: { source?: string | null; subscriptionState: string | null } | null | undefined): boolean {
  return account?.source === MANAGED_BILLING_SOURCE && isLiveSubscriptionState(account.subscriptionState);
}

/** Billing account changes take this lock, the same one Polar reconciliation takes, so the two can't interleave. */
export async function lockBillingAccount(tx: DatabaseTransaction, businessId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`billing-reconcile:${businessId}`}, 0))`);
}

/**
 * Puts a business on the enterprise plan outside Polar, which unlocks what a
 * paid plan unlocks while the operator bills the business directly. A business
 * with a live subscription through the billing provider, for any product, is refused, so no one pays
 * twice. A spending cap left from an earlier Starter or Pro plan is cleared,
 * because on enterprise a cap leaves calls nothing to reserve. Callers check
 * that an operator asked.
 */
export async function setManagedPlanInTransaction(tx: DatabaseTransaction, input: { businessId: string }): Promise<"set" | "unchanged" | "paid_through_provider"> {
  await lockBillingAccount(tx, input.businessId);
  const [account] = await tx.select({ source: billingAccounts.source, plan: billingAccounts.plan, subscriptionState: billingAccounts.subscriptionState, overageSpendingCapCents: billingAccounts.overageSpendingCapCents }).from(billingAccounts).where(eq(billingAccounts.businessId, input.businessId)).limit(1);
  if (isManagedBillingAccount(account) && account?.plan === "enterprise" && account.overageSpendingCapCents === null) return "unchanged";
  if (account && account.source !== MANAGED_BILLING_SOURCE && isLiveSubscriptionState(account.subscriptionState)) return "paid_through_provider";
  const now = new Date();
  // A promo plan from an earlier subscription ends with it.
  const managed = { source: MANAGED_BILLING_SOURCE, plan: "enterprise", planCode: null, planEnds: null, codeId: null, subscriptionState: "active", billingInterval: null, subscriptionId: null, currentPeriodStart: now, currentPeriodEnd: null, overageSpendingCapCents: null };
  await tx.insert(billingAccounts).values({ businessId: input.businessId, billingKey: `business:${input.businessId}`, ...managed }).onConflictDoUpdate({ target: billingAccounts.businessId, set: { ...managed, updatedAt: now } });
  // Checkouts Polar hasn't made a page for yet, a pack's too, would sell what the operator now bills, so they stop here.
  await tx.update(billingCheckoutRequests).set({ status: "canceled", error: "The business moved to a managed plan.", updatedAt: now }).where(and(eq(billingCheckoutRequests.businessId, input.businessId), inArray(billingCheckoutRequests.status, ["pending", "processing", "error"])));
  await tx.update(billingPackCheckouts).set({ status: "failed", error: "The business moved to a managed plan.", updatedAt: now }).where(and(eq(billingPackCheckouts.businessId, input.businessId), inArray(billingPackCheckouts.status, ["pending", "processing"])));
  // Enterprise includes numbers, so a number set to go back to Twilio because the last prepaid pack ended stays, and answers again.
  await clearPackNumberReleaseInTransaction(tx, input.businessId);
  await enqueueReceptionistAllowanceCheck(tx, input.businessId, "managed_plan_set");
  await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "billing_account", aggregateId: input.businessId, dedupeKey: `billing:${input.businessId}:managed:${now.getTime()}`, payload: { type: "billing.updated", entityId: input.businessId } });
  return "set";
}

/**
 * Ends a business's managed plan, which puts it on the free plan. The account
 * keeps its managed source and enterprise plan, now canceled, so the finance
 * export still shows the managed period and when it ended. False when the
 * business has no managed plan. Callers check that an operator asked.
 */
export async function endManagedPlanInTransaction(tx: DatabaseTransaction, input: { businessId: string }): Promise<boolean> {
  await lockBillingAccount(tx, input.businessId);
  const now = new Date();
  const ended = await tx.update(billingAccounts)
    .set({ subscriptionState: "canceled", currentPeriodEnd: now, updatedAt: now })
    .where(and(eq(billingAccounts.businessId, input.businessId), eq(billingAccounts.source, MANAGED_BILLING_SOURCE), inArray(billingAccounts.subscriptionState, [...liveSubscriptionStates])))
    .returning({ id: billingAccounts.id });
  if (!ended.length) return false;
  // Free includes one receptionist: the newest others pause.
  await enqueueReceptionistAllowanceCheck(tx, input.businessId, "managed_plan_ended");
  await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "billing_account", aggregateId: input.businessId, dedupeKey: `billing:${input.businessId}:managed-ended:${now.getTime()}`, payload: { type: "billing.updated", entityId: input.businessId } });
  return true;
}

export async function loadBillingCheckoutRequest(
  context: DomainContext,
  input: { businessId: string; requestId: string },
): Promise<{
  id: string;
  businessId: string;
  target: BillingCheckoutTarget;
  billingInterval: BillingInterval;
  status: string;
  checkoutId: string | null;
  checkoutUrl: string | null;
  error: string | null;
  /** The email of the person who asked, which owns the business's new Polar customer unless they gave a billing email. */
  customerEmail: string;
  /** The email the person gave for this business's billing, when Polar refused their own. */
  billingEmail: string | null;
  /** The account's billing key: the external ID of the business's Polar customer. */
  externalCustomerId: string;
  /** The account's customer at the provider, once it has one: Stripe's checkout reuses it, Polar finds its own by the billing key. */
  customerId: string | null;
  businessName: string;
  onboardingStage: string;
  /** The plan other than the target's standard one it sells, such as a promo plan; null for the standard plan. */
  planCode: string | null;
  /** The live Polar subscription the business already pays with, which a plan change moves instead of starting a second one. planCode is the plan it is on when that isn't a standard one. */
  subscription: { id: string; plan: "starter" | "pro"; billingInterval: BillingInterval | null; planCode: string | null } | null;
} | null> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const row = (await tx.select({
      id: billingCheckoutRequests.id,
      businessId: billingCheckoutRequests.businessId,
      target: billingCheckoutRequests.target,
      billingInterval: billingCheckoutRequests.billingInterval,
      status: billingCheckoutRequests.status,
      checkoutId: billingCheckoutRequests.checkoutId,
      checkoutUrl: billingCheckoutRequests.checkoutUrl,
      error: billingCheckoutRequests.error,
      planCode: billingCheckoutRequests.planCode,
      customerEmail: users.email,
      billingEmail: billingCheckoutRequests.billingEmail,
      billingKey: billingAccounts.billingKey,
      customerId: billingAccounts.customerId,
      subscriptionId: billingAccounts.subscriptionId,
      plan: billingAccounts.plan,
      currentPlanCode: billingAccounts.planCode,
      currentInterval: billingAccounts.billingInterval,
      subscriptionState: billingAccounts.subscriptionState,
      replacedSubscriptionId: billingAccounts.replacedSubscriptionId,
      source: billingAccounts.source,
      businessName: businesses.name,
      onboardingStage: businesses.onboardingStage,
    }).from(billingCheckoutRequests)
      .innerJoin(users, eq(users.id, billingCheckoutRequests.requestedByUserId))
      .leftJoin(billingAccounts, eq(billingAccounts.businessId, billingCheckoutRequests.businessId))
      .innerJoin(businesses, eq(businesses.id, billingCheckoutRequests.businessId))
      .where(and(eq(billingCheckoutRequests.id, input.requestId), eq(billingCheckoutRequests.businessId, input.businessId)))
      .limit(1))[0];
    if (!row || !isBillingCheckoutTarget(row.target) || !isBillingInterval(row.billingInterval)) return null;
    const { billingKey, subscriptionId, plan, currentPlanCode, currentInterval, subscriptionState, replacedSubscriptionId, source, ...request } = row;
    const account = { subscriptionId, plan, subscriptionState, replacedSubscriptionId, source };
    return {
      ...request,
      target: row.target,
      billingInterval: row.billingInterval,
      externalCustomerId: billingKey ?? `business:${input.businessId}`,
      subscription: paysThroughPolar(account) ? { id: account.subscriptionId, plan: account.plan, billingInterval: currentInterval && isBillingInterval(currentInterval) ? currentInterval : null, planCode: currentPlanCode } : null,
    };
  });
}

/**
 * How long a checkout request stays processing before another run of its job
 * may take it over. A job asks Polar at most a few times, each within 15
 * seconds, so only a job whose worker died holds a request this long.
 */
export const BILLING_CHECKOUT_CLAIM_STALE_MS = 5 * 60_000;

/**
 * How long a checkout request can wait for its job. By then nobody waits on
 * its page, and a plan change would surprise whoever asked for it, so the
 * request fails instead, and they can ask again.
 */
export const BILLING_CHECKOUT_EXPIRES_MS = 15 * 60_000;

/** A business's purchases go one at a time, across plan checkouts, subscription changes and pack checkouts. */
export const OPEN_PURCHASE_REFUSAL = "Another purchase or plan change for this business is in progress. Try again in a minute.";

/**
 * Whether the business has a pack checkout still pending or processing, and
 * younger than BILLING_CHECKOUT_EXPIRES_MS, which holds its plan checkouts
 * and subscription changes (billingPackCheckout.ts makes them). A page
 * already made doesn't count, so one left unpaid holds nothing. A business
 * that never bought a pack has none.
 */
export async function openPackCheckout(tx: DatabaseTransaction, businessId: string): Promise<boolean> {
  const [open] = await tx.select({ id: billingPackCheckouts.id }).from(billingPackCheckouts).where(and(
    eq(billingPackCheckouts.businessId, businessId),
    inArray(billingPackCheckouts.status, ["pending", "processing"]),
    gte(billingPackCheckouts.createdAt, new Date(Date.now() - BILLING_CHECKOUT_EXPIRES_MS)),
  )).limit(1);
  return Boolean(open);
}

/**
 * A claimed request, or one this run can't work on: retryAt says when the
 * claim of the run that holds it goes stale, and is null when the request is
 * done; expired says this claim failed it for waiting too long.
 */
export type BillingCheckoutClaim = { claimed: true } | { claimed: false; retryAt: Date | null; expired?: true };

/** A request no run works on: still pending, or left processing by a run whose worker died. */
function unclaimedCheckoutRequest(input: { businessId: string; requestId: string }, now: Date): SQL | undefined {
  return and(
    eq(billingCheckoutRequests.id, input.requestId),
    eq(billingCheckoutRequests.businessId, input.businessId),
    or(eq(billingCheckoutRequests.status, "pending"), and(eq(billingCheckoutRequests.status, "processing"), lt(billingCheckoutRequests.updatedAt, new Date(now.getTime() - BILLING_CHECKOUT_CLAIM_STALE_MS)))),
  );
}

/**
 * Claims a request for the job about to work on it, when no run works on it
 * and it is younger than BILLING_CHECKOUT_EXPIRES_MS; an older one fails. A
 * request that failed stays failed: the person asks again, rather than have a
 * plan change the page said failed go through later.
 */
export async function claimBillingCheckoutRequest(
  context: DomainContext,
  input: { businessId: string; requestId: string },
): Promise<BillingCheckoutClaim> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const now = new Date();
    const rows = await tx.update(billingCheckoutRequests).set({ status: "processing", updatedAt: now, error: null }).where(and(
      unclaimedCheckoutRequest(input, now),
      gte(billingCheckoutRequests.createdAt, new Date(now.getTime() - BILLING_CHECKOUT_EXPIRES_MS)),
    )).returning({ id: billingCheckoutRequests.id });
    if (rows.length > 0) return { claimed: true };
    if (await expireBillingCheckoutRequest(tx, { ...input, now })) return { claimed: false, retryAt: null, expired: true };
    const [held] = await tx.select({ status: billingCheckoutRequests.status, updatedAt: billingCheckoutRequests.updatedAt }).from(billingCheckoutRequests).where(and(eq(billingCheckoutRequests.id, input.requestId), eq(billingCheckoutRequests.businessId, input.businessId))).limit(1);
    if (held?.status !== "processing") return { claimed: false, retryAt: null };
    // Never sooner than a few seconds, so a worker whose clock runs behind doesn't spin.
    return { claimed: false, retryAt: new Date(Math.max(held.updatedAt.getTime() + BILLING_CHECKOUT_CLAIM_STALE_MS, now.getTime() + 5_000)) };
  });
}

/**
 * Fails a request older than BILLING_CHECKOUT_EXPIRES_MS that no run works
 * on, and tells its page. The checkout job and the billing sweep both use it.
 */
export async function expireBillingCheckoutRequest(
  tx: DatabaseTransaction,
  input: { businessId: string; requestId: string; now: Date },
): Promise<boolean> {
  const rows = await tx.update(billingCheckoutRequests).set({ status: "error", error: "This request waited too long to run.", updatedAt: input.now }).where(and(
    unclaimedCheckoutRequest(input, input.now),
    lt(billingCheckoutRequests.createdAt, new Date(input.now.getTime() - BILLING_CHECKOUT_EXPIRES_MS)),
  )).returning({ id: billingCheckoutRequests.id });
  if (rows.length > 0) {
    await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "billing_checkout_request", aggregateId: input.requestId, dedupeKey: `billing-checkout:${input.requestId}:error`, payload: { type: "billing.updated", entityId: input.requestId } });
  }
  return rows.length > 0;
}

/**
 * Hands a claimed request back when its job will try again, so the page keeps
 * waiting instead of showing a failure that the next attempt may undo.
 */
export async function releaseBillingCheckoutRequest(
  context: DomainContext,
  input: { businessId: string; requestId: string },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const rows = await tx.update(billingCheckoutRequests).set({ status: "pending", updatedAt: new Date() }).where(and(eq(billingCheckoutRequests.id, input.requestId), eq(billingCheckoutRequests.businessId, input.businessId), eq(billingCheckoutRequests.status, "processing"))).returning({ id: billingCheckoutRequests.id });
    return rows.length > 0;
  });
}

/**
 * How long one change to a business's Polar subscription can hold it: a read
 * and a change of 15 seconds each, and the database work around them.
 */
export const BILLING_SUBSCRIPTION_CLAIM_MS = 2 * 60_000;

/**
 * Claims a business's Polar subscription for one change: a plan change, a
 * promo plan's ending or a discount's removal. Each reads the subscription
 * from Polar and then changes it, so two at once would each change it from
 * what the other replaced. Returns the claim, or when to look again while
 * another change holds it. A claim its run never hands back runs out after
 * BILLING_SUBSCRIPTION_CLAIM_MS.
 */
export async function claimBillingSubscription(context: DomainContext, input: { businessId: string }): Promise<{ claimId: string } | { retryAt: Date }> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const claimId = randomUUID();
    const now = new Date();
    const rows = await tx.update(billingAccounts).set({ subscriptionClaim: claimId, subscriptionClaimedUntil: new Date(now.getTime() + BILLING_SUBSCRIPTION_CLAIM_MS) })
      .where(and(eq(billingAccounts.businessId, input.businessId), or(isNull(billingAccounts.subscriptionClaimedUntil), lt(billingAccounts.subscriptionClaimedUntil, now))))
      .returning({ businessId: billingAccounts.businessId });
    if (rows.length > 0) return { claimId };
    const [held] = await tx.select({ until: billingAccounts.subscriptionClaimedUntil }).from(billingAccounts).where(eq(billingAccounts.businessId, input.businessId)).limit(1);
    // A business with no account has no subscription for another change to hold.
    if (!held?.until) return { claimId };
    // A change takes seconds, so look again soon, and never later than the claim runs out.
    return { retryAt: new Date(Math.max(now.getTime() + 1_000, Math.min(held.until.getTime(), now.getTime() + 15_000))) };
  });
}

/** Hands the subscription back once the change is done, if the claim is still this run's. */
export async function releaseBillingSubscription(context: DomainContext, input: { businessId: string; claimId: string }): Promise<void> {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    await tx.update(billingAccounts).set({ subscriptionClaim: null, subscriptionClaimedUntil: null }).where(and(eq(billingAccounts.businessId, input.businessId), eq(billingAccounts.subscriptionClaim, input.claimId)));
  });
}

export async function markBillingCheckoutCreated(
  context: DomainContext,
  input: { businessId: string; requestId: string; checkoutId: string; checkoutUrl: string },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const rows = await tx.update(billingCheckoutRequests).set({ status: "ready", checkoutId: input.checkoutId, checkoutUrl: input.checkoutUrl, error: null, updatedAt: new Date() }).where(and(eq(billingCheckoutRequests.id, input.requestId), eq(billingCheckoutRequests.businessId, input.businessId), eq(billingCheckoutRequests.status, "processing"))).returning({ id: billingCheckoutRequests.id });
    if (rows.length > 0) {
      await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "billing_checkout_request", aggregateId: input.requestId, dedupeKey: `billing-checkout:${input.requestId}:ready`, payload: { type: "billing.updated", entityId: input.requestId } });
    }
    return rows.length > 0;
  });
}

/**
 * A request a paying business made, done by moving its Polar subscription to
 * the plan instead of opening a checkout. The plan itself changes when Polar's
 * webhook arrives.
 */
export async function markBillingPlanChanged(
  context: DomainContext,
  input: { businessId: string; requestId: string },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const rows = await tx.update(billingCheckoutRequests).set({ status: "changed", error: null, updatedAt: new Date() }).where(and(eq(billingCheckoutRequests.id, input.requestId), eq(billingCheckoutRequests.businessId, input.businessId), eq(billingCheckoutRequests.status, "processing"))).returning({ id: billingCheckoutRequests.id });
    if (rows.length > 0) {
      await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "billing_checkout_request", aggregateId: input.requestId, dedupeKey: `billing-checkout:${input.requestId}:changed`, payload: { type: "billing.updated", entityId: input.requestId } });
    }
    return rows.length > 0;
  });
}

export async function markBillingCheckoutFailed(
  context: DomainContext,
  input: { businessId: string; requestId: string; error: string },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const rows = await tx.update(billingCheckoutRequests).set({ status: "error", error: input.error, updatedAt: new Date() }).where(and(eq(billingCheckoutRequests.id, input.requestId), eq(billingCheckoutRequests.businessId, input.businessId), eq(billingCheckoutRequests.status, "processing"))).returning({ id: billingCheckoutRequests.id });
    if (rows.length > 0) {
      await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "billing_checkout_request", aggregateId: input.requestId, dedupeKey: `billing-checkout:${input.requestId}:error`, payload: { type: "billing.updated", entityId: input.requestId } });
    }
    return rows.length > 0;
  });
}

function isBillingCheckoutTarget(value: string): value is BillingCheckoutTarget {
  return value === "starter" || value === "pro";
}

function isBillingInterval(value: string): value is BillingInterval {
  return value === "monthly" || value === "annual";
}

export async function getBillingUsageStatus(
  context: DomainContext,
  input: { businessId: string; periodKey?: string },
) {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => await getUsageStatusInTransaction(tx, input));
}

export async function setOverageSpendingCap(
  context: DomainContext,
  input: { userId: string; businessId: string; capCents: number | null },
): Promise<{ overageSpendingCapCents: number | null; overageSpendCents: number; overageSpendingCapReached: boolean }> {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessAdmin(tx, input);
    return await setOverageSpendingCapInTransaction(tx, input);
  });
}

/** Sets or clears the cap on a Starter or Pro plan's overage spend this month. Callers authorize first. */
export async function setOverageSpendingCapInTransaction(
  tx: DatabaseTransaction,
  input: { businessId: string; capCents: number | null },
): Promise<{ overageSpendingCapCents: number | null; overageSpendCents: number; overageSpendingCapReached: boolean }> {
  if (input.capCents !== null && (!Number.isSafeInteger(input.capCents) || input.capCents < 0)) {
    throw new Error("Overage spending cap must be a non-negative whole number of cents.");
  }
  const current = await getUsageStatusInTransaction(tx, { businessId: input.businessId });
  if (current.plan !== "starter" && current.plan !== "pro") {
    throw new Error("Overage spending caps are available on Starter and Pro plans.");
  }
  const rows = await tx.update(billingAccounts)
    .set({ overageSpendingCapCents: input.capCents, updatedAt: new Date() })
    .where(eq(billingAccounts.businessId, input.businessId))
    .returning({ id: billingAccounts.id });
  if (!rows[0]) throw new Error("A billing account is required to set an overage spending cap.");
  const status = await getUsageStatusInTransaction(tx, { businessId: input.businessId });
  return { overageSpendingCapCents: input.capCents, overageSpendCents: status.overageSpendCents, overageSpendingCapReached: status.overageSpendingCapReached };
}

export async function reserveAlertSmsUsage(
  context: DomainContext,
  input: { businessId: string; sourceKey: string; estimatedSegments: number; recordedAt?: Date },
): Promise<Awaited<ReturnType<typeof reserveUsageInTransaction>>> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => await reserveUsageInTransaction(tx, { businessId: input.businessId, usageKind: "alert_sms_segments", sourceKey: input.sourceKey, quantity: Math.max(1, Math.trunc(input.estimatedSegments)), recordedAt: input.recordedAt }));
}

export async function correctAlertSmsUsage(
  context: DomainContext,
  input: { businessId: string; sourceKey: string; segments: number; recordedAt?: Date },
): Promise<string> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => await correctUsageInTransaction(tx, { businessId: input.businessId, sourceKey: input.sourceKey, usageKind: "alert_sms_segments", quantity: Math.max(0, Math.trunc(input.segments)), recordedAt: input.recordedAt }));
}

export async function reserveOutboundCallAttempt(
  context: DomainContext,
  input: { businessId: string; sourceKey: string; recordedAt?: Date },
): Promise<Awaited<ReturnType<typeof reserveUsageInTransaction>>> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const reservation = await reserveUsageInTransaction(tx, { businessId: input.businessId, usageKind: "outbound_call_attempts", sourceKey: input.sourceKey, quantity: 1, recordedAt: input.recordedAt });
    if (reservation.allowed && reservation.usageEventId) await enqueueUsageSyncInTransaction(tx, { businessId: input.businessId, usageEventId: reservation.usageEventId });
    return reservation;
  });
}

export async function enqueueBillingUsageSync(context: DomainContext, input: { businessId: string; usageEventId: string }): Promise<void> {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => await enqueueUsageSyncInTransaction(tx, input));
}

export async function loadBillingUsageEvent(
  context: DomainContext,
  input: { businessId: string; usageEventId: string },
): Promise<{
  id: string;
  sourceKey: string;
  isFinal: boolean;
  plan: string | null;
  businessId: string;
  usageKind: string;
  quantity: number;
  billableQuantity: number | null;
  billingIntervalAtRecordTime: string | null;
  createdAt: Date;
  syncStatus: string;
  billingKey: string;
  customerId: string | null;
  /** The account's plan period, which times usage when overage bills on the plan subscription. */
  periodStart: Date | null;
  periodEnd: Date | null;
} | null> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const row = (await tx.select({
      id: billingUsageEvents.id,
      sourceKey: billingUsageEvents.sourceKey,
      isFinal: billingUsageEvents.isFinal,
      plan: sql<string | null>`coalesce(${billingUsageEvents.planAtRecordTime}, ${billingAccounts.plan})`,
      businessId: billingUsageEvents.businessId,
      usageKind: billingUsageEvents.usageKind,
      quantity: billingUsageEvents.quantity,
      billableQuantity: billingUsageEvents.billableQuantity,
      billingIntervalAtRecordTime: billingUsageEvents.billingIntervalAtRecordTime,
      createdAt: billingUsageEvents.createdAt,
      syncStatus: billingUsageEvents.syncStatus,
      billingKey: billingAccounts.billingKey,
      customerId: billingAccounts.customerId,
      periodStart: billingAccounts.currentPeriodStart,
      periodEnd: billingAccounts.currentPeriodEnd,
    })
      .from(billingUsageEvents)
      .innerJoin(billingAccounts, eq(billingAccounts.businessId, billingUsageEvents.businessId))
      .where(and(
        eq(billingUsageEvents.id, input.usageEventId),
        eq(billingUsageEvents.businessId, input.businessId),
      ))
      .limit(1))[0];
    return row ?? null;
  });
}

/** A difference this small is rounding, not usage. */
const SAME_QUANTITY = 1e-9;

/** The Polar event a usage row sends next: its first under the source key, as before migration 0116, and each later one numbered. */
export function billingUsageEventExternalId(sourceKey: string, seq: number): string {
  return seq === 0 ? sourceKey : `${sourceKey}:${seq}`;
}

/** A usage row's next event to the billing provider, as claimBillingUsageSync hands it out. */
export type BillingUsageSend = {
  externalId: string;
  quantity: number;
  seq: number;
  /** The rate the row was priced at on its first claim, from the plan it counted under; null without one. */
  rateCents: number | null;
  /** When this event first went out. */
  sentAt: Date;
  /** It went out longer ago than resendWithinMs: the provider may no longer know its identifier, so it isn't sent again. */
  expired: boolean;
};

/**
 * Claims the next event for a pending usage row: its billable quantity the
 * first time, and after a correction the difference from what the provider
 * has, as it keeps one event per ID and drops a second under the same one. A
 * claimed event the worker never confirmed goes out again as it was, which
 * the provider keeps once; with resendWithinMs, as for Stripe's 24 hours of
 * identifiers, one older than that comes back expired instead. The row's
 * rate is fixed at its first claim, so a later price change never reprices
 * it. Null when nothing is left to send, as when a correction came back to
 * what the provider has, which the row then records as synced.
 */
export async function claimBillingUsageSync(
  context: DomainContext,
  input: { businessId: string; usageEventId: string; resendWithinMs?: number; now?: Date },
): Promise<BillingUsageSend | null> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const now = input.now ?? new Date();
    const where = and(eq(billingUsageEvents.id, input.usageEventId), eq(billingUsageEvents.businessId, input.businessId));
    const [row] = await tx.select({ sourceKey: billingUsageEvents.sourceKey, syncStatus: billingUsageEvents.syncStatus, usageKind: billingUsageEvents.usageKind, quantity: billingUsageEvents.quantity, billableQuantity: billingUsageEvents.billableQuantity, syncedQuantity: billingUsageEvents.syncedQuantity, syncSeq: billingUsageEvents.syncSeq, sendingQuantity: billingUsageEvents.sendingQuantity, rateCents: billingUsageEvents.rateCents, syncSentAt: billingUsageEvents.syncSentAt, plan: billingUsageEvents.planAtRecordTime, planCode: billingUsageEvents.planCodeAtRecordTime })
      .from(billingUsageEvents).where(where).limit(1).for("update");
    if (!row || row.syncStatus !== "pending") return null;
    const externalId = billingUsageEventExternalId(row.sourceKey, row.syncSeq);
    if (row.sendingQuantity !== null) {
      const sentAt = row.syncSentAt ?? now;
      const expired = input.resendWithinMs !== undefined && now.getTime() - sentAt.getTime() > input.resendWithinMs;
      return { externalId, quantity: row.sendingQuantity, seq: row.syncSeq, rateCents: row.rateCents, sentAt, expired };
    }
    const quantity = (row.billableQuantity ?? row.quantity) - (row.syncedQuantity ?? 0);
    if (row.syncSeq > 0 && Math.abs(quantity) < SAME_QUANTITY) {
      await tx.update(billingUsageEvents).set({ syncStatus: "synced", updatedAt: new Date() }).where(where);
      return null;
    }
    const rateCents = row.rateCents ?? await usageRateCents(tx, row);
    await tx.update(billingUsageEvents).set({ sendingQuantity: quantity, syncSentAt: now, ...(row.rateCents === null && rateCents !== null ? { rateCents } : {}) }).where(where);
    return { externalId, quantity, seq: row.syncSeq, rateCents, sentAt: now, expired: false };
  });
}

/** A usage row's overage rate in cents, from the plan it counted under: its promo plan's own, else its tier's. Null without a rate. */
async function usageRateCents(tx: DatabaseTransaction, row: { usageKind: string; plan: string | null; planCode: string | null }): Promise<number | null> {
  if (row.plan !== "starter" && row.plan !== "pro") return null;
  const limits = limitsFor(await readBillingPlanLimitBook(tx), row.plan, row.planCode);
  if (row.usageKind === "voice_seconds") return limits.voiceOverageRatePerMinuteCents;
  if (row.usageKind === "alert_sms_segments") return limits.alertSmsOverageRatePerSegmentCents;
  if (row.usageKind === "outbound_call_attempts") return limits.outboundCallAttemptOverageRateCents;
  return null;
}

/**
 * Records that Polar took a claimed event: Polar has its quantity on top of
 * what it had, and the next event takes the next number. A row that a
 * correction changed meanwhile stays pending, with its next sync queued.
 * False when another run confirmed the event first.
 */
export async function confirmBillingUsageSync(
  context: DomainContext,
  input: { businessId: string; usageEventId: string; seq: number },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const where = and(eq(billingUsageEvents.id, input.usageEventId), eq(billingUsageEvents.businessId, input.businessId));
    const [row] = await tx.select({ syncStatus: billingUsageEvents.syncStatus, quantity: billingUsageEvents.quantity, billableQuantity: billingUsageEvents.billableQuantity, syncedQuantity: billingUsageEvents.syncedQuantity, syncSeq: billingUsageEvents.syncSeq, sendingQuantity: billingUsageEvents.sendingQuantity })
      .from(billingUsageEvents).where(where).limit(1).for("update");
    if (!row || row.syncSeq !== input.seq || row.sendingQuantity === null) return false;
    const syncedQuantity = (row.syncedQuantity ?? 0) + row.sendingQuantity;
    const done = Math.abs((row.billableQuantity ?? row.quantity) - syncedQuantity) < SAME_QUANTITY;
    await tx.update(billingUsageEvents).set({ syncedQuantity, syncSeq: input.seq + 1, sendingQuantity: null, ...(done && row.syncStatus === "pending" ? { syncStatus: "synced", updatedAt: new Date() } : {}) }).where(where);
    if (!done) await enqueueUsageSyncInTransaction(tx, input);
    return true;
  });
}

/**
 * A subscription event's coming end and waiting change as account columns:
 * set from the event, cleared when it says there's none, and untouched by an
 * event that says nothing about them, such as one stored before step 8 of the
 * Stripe plan. The waiting change takes its three columns together.
 */
function subscriptionScheduleFields(payload: Record<string, unknown>): { cancelAt?: Date | null; nextPlanCode?: string | null; nextInterval?: string | null; nextChangeAt?: Date | null } {
  const time = (value: unknown) => {
    const at = typeof value === "string" ? new Date(value) : null;
    return at && !Number.isNaN(at.valueOf()) ? at : null;
  };
  const fields: { cancelAt?: Date | null; nextPlanCode?: string | null; nextInterval?: string | null; nextChangeAt?: Date | null } = {};
  if (Object.hasOwn(payload, "cancelAt")) fields.cancelAt = time(payload.cancelAt);
  if (Object.hasOwn(payload, "nextChange")) {
    const next = recordObject(payload.nextChange);
    const at = time(next.at);
    const complete = typeof next.planCode === "string" && (next.billingInterval === "monthly" || next.billingInterval === "annual") && at !== null;
    Object.assign(fields, complete ? { nextPlanCode: next.planCode, nextInterval: next.billingInterval, nextChangeAt: at } : { nextPlanCode: null, nextInterval: null, nextChangeAt: null });
  }
  return fields;
}

/**
 * What Polar refunded on an order. The order total includes tax, and Polar
 * reports refunded tax apart from the refunded amount.
 */
export function orderRefundedCents(order: Record<string, unknown>, payload: Record<string, unknown>): number {
  return (numberField(order, "refundedAmount", "refunded_amount") ?? numberField(payload, "refundedAmount", "refunded_amount") ?? 0)
    + (numberField(order, "refundedTaxAmount", "refunded_tax_amount") ?? numberField(payload, "refundedTaxAmount", "refunded_tax_amount") ?? 0);
}

/**
 * How far an order has gone: draft, pending, paid, then partly and fully
 * refunded. Polar moves an order only forward, but for a void one, which it
 * can put back to pending, so it ranks with pending, and so does a Stripe
 * invoice marked uncollectible, which can still be paid. A status not listed
 * has no rank.
 */
function orderStatusRank(status: SQLWrapper): SQL {
  return sql`array_position(array['draft', 'pending', 'paid', 'partially_refunded', 'refunded']::text[], (case when ${status} in ('void', 'uncollectible') then 'pending' else ${status} end)::text)`;
}

export type SubscriptionStart = { plan: string; billingInterval: string | null; previousPlan: string | null };

/**
 * A subscription starts on the edge into a paid, live plan. Later webhooks for
 * the same subscription describe an account that was already paying, so they
 * must not report a second start.
 */
export function detectSubscriptionStart(
  previous: { plan: string | null; subscriptionState: string | null } | undefined,
  next: { plan: string | null; subscriptionState: string | null; billingInterval: string | null },
): SubscriptionStart | null {
  if (!isPaidSubscription(next.plan, next.subscriptionState)) return null;
  if (isPaidSubscription(previous?.plan ?? null, previous?.subscriptionState ?? null)) return null;
  return { plan: next.plan!, billingInterval: next.billingInterval, previousPlan: previous?.plan ?? null };
}

/** The same day so many months on, or the month's last day when it is shorter, as Polar counts: January 31 and a month is February 28. */
function addMonths(date: Date, months: number): Date {
  const next = new Date(date);
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return next;
}

/**
 * The account's promo columns once Polar names the product a business pays
 * for. A product of a plan other than its tier's standard one, such as a
 * promo plan, names that plan once its subscription is live; the code is the
 * one the paid checkout or plan change carried, else the one the business's
 * newest checkout for that plan carried. Moving onto the plan, from another
 * plan or with a new subscription, fixes the plan's terms and starts a
 * time-limited plan's months, and the first time the business uses that
 * code, counts the use and records it in the audit log; a plan whose ending
 * is keep never ends. A live standard product clears the promo columns, and
 * moving onto one from a promo plan records how the plan ended. A
 * subscription that ends leaves them as they are: nothing reads them once it
 * isn't live.
 */
async function promoPlanFields(
  tx: DatabaseTransaction,
  input: {
    businessId: string;
    plan: string;
    planCode: string | undefined;
    existing: { planCode: string | null; subscriptionId: string | null; subscriptionState: string | null; currentPeriodStart: Date | null; endSetAt: Date | null } | undefined;
    live: boolean;
    subscriptionId: string | null | undefined;
    periodStart: Date | undefined;
    periodEnd: Date | undefined;
    /** The checkout request the subscription's lobbystack_checkout metadata names. */
    checkoutRequestId: string | undefined;
  },
): Promise<{ planCode?: string | null; codeId?: string | null; planEnds?: Date | null; endWith?: string | null; endNoticeAt?: Date | null; endSetAt?: Date | null }> {
  const noEnding = { endWith: null, endNoticeAt: null, endSetAt: null };
  // Only a live subscription moves the account, so a late event about an older one changes nothing here.
  if (!input.planCode || input.planCode === input.plan) {
    if (!input.live) return {};
    const left = input.existing?.planCode;
    if (left && isLiveSubscriptionState(input.existing?.subscriptionState)) {
      // The renewal that ends the plan, or the business switching before it, such as in Polar's billing portal.
      await tx.insert(auditLogs).values({ businessId: input.businessId, eventType: "billing.promo_ended", entityType: "billing_account", entityId: input.businessId, payload: { plan: left, to: input.plan, reason: input.existing?.endSetAt ? "ended" : "switched" } });
    }
    return { planCode: null, codeId: null, planEnds: null, ...noEnding };
  }
  const planCode = input.planCode;
  const sameSubscription = input.existing?.subscriptionId !== null && input.existing?.subscriptionId !== undefined && input.existing.subscriptionId === input.subscriptionId;
  // Retries, the several events of one checkout, and a paused or unpaid subscription that comes back find the account on the plan already.
  const entering = input.live && (input.existing?.planCode !== planCode || !sameSubscription);
  if (!entering) return {};
  const newestRequest = (only?: SQL) => tx.select({ codeId: billingCheckoutRequests.codeId }).from(billingCheckoutRequests)
    .where(and(eq(billingCheckoutRequests.businessId, input.businessId), eq(billingCheckoutRequests.planCode, planCode), sql`${billingCheckoutRequests.codeId} is not null`, only))
    .orderBy(sql`${billingCheckoutRequests.createdAt} desc`).limit(1);
  const [paid] = input.checkoutRequestId && isUuid(input.checkoutRequestId) ? await newestRequest(eq(billingCheckoutRequests.id, input.checkoutRequestId)) : [];
  const [request] = paid ? [paid] : await newestRequest();
  const codeId = request?.codeId ?? null;
  // A business uses a code once (migration 0113): moving onto its plan again, with a new subscription or by an older checkout's code, counts nothing.
  const [redeemed] = codeId === null ? [] : await tx.insert(billingCodeRedemptions).values({ codeId, businessId: input.businessId }).onConflictDoNothing().returning({ codeId: billingCodeRedemptions.codeId });
  if (redeemed) {
    await tx.execute(sql`update public.billing_codes set uses = uses + 1, updated_at = now() where id = ${redeemed.codeId}::uuid`);
    await tx.insert(auditLogs).values({ businessId: input.businessId, eventType: "billing.promo_code_redeemed", entityType: "billing_code", entityId: redeemed.codeId, payload: { plan: planCode } });
  }
  // Its first subscriber fixes a plan's terms, which the next apply then refuses to change. The
  // apply's lock, shared, keeps an apply that read the plan unfrozen from writing new terms after.
  await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext('lobbystack.billing_catalog'))`);
  const [row] = (await tx.execute<{ months: number | null; ends: string | null }>(sql`update public.billing_plans set frozen_at = coalesce(frozen_at, now()), updated_at = now() where code = ${planCode} returning months, ends`)).rows;
  const months = row?.months === null || row?.months === undefined || row.ends === "keep" ? null : Number(row.months);
  // A live subscription moved onto the plan within its period keeps that period, and Polar applies the plan's discount from the next one, so the months start at the renewal.
  const midPeriod = sameSubscription && isLiveSubscriptionState(input.existing?.subscriptionState) && input.periodStart !== undefined && input.existing?.currentPeriodStart?.getTime() === input.periodStart.getTime();
  const start = (midPeriod ? input.periodEnd : undefined) ?? input.periodStart ?? new Date();
  return { planCode, codeId, planEnds: months === null ? null : addMonths(start, months), ...noEnding };
}

/**
 * Whether a discount is a promo plan's own. Polar's billing portal keeps a
 * subscription's discount when the customer switches it to another product,
 * so a standard product can carry one, and the worker then removes it.
 */
async function isPromoPlanDiscount(tx: DatabaseTransaction, discountId: string): Promise<boolean> {
  const rows = (await tx.execute(sql`select 1 from public.billing_plans where provider_disc = ${discountId} and code <> tier limit 1`)).rows;
  return rows.length > 0;
}

/**
 * What applying a stored Polar event did. processed: it applied, or had
 * already. ignored: it names no customer. missing: there is no such event.
 * held: a live subscription to a product no plan maps to, such as one made by
 * hand in Polar, which waits until the catalog links the product.
 */
export type BillingReconcileResult = "processed" | "ignored" | "missing" | "held";

/** What an event stored without a kind is about, from its name, as Polar names its events. */
function billingEventKindOf(eventType: string): string {
  if (eventType.startsWith("subscription.")) return "subscription";
  if (eventType.startsWith("order.")) return "payment";
  if (eventType.startsWith("refund.")) return "refund";
  if (eventType.startsWith("checkout.")) return "checkout";
  return "other";
}

/** How long an upgrade waits for its payment: Stripe drops a pending update within 23 hours. */
const PLAN_CHANGE_PAYMENT_MS = 24 * 60 * 60_000;

/**
 * The requests whose upgrade waited for the customer's payment, which name
 * the subscription: changed once the change applied, and failed as
 * payment_failed once it expired unpaid, which ops.billing.plan_change_expired logs.
 */
async function settlePlanChangePayment(tx: DatabaseTransaction, input: { businessId: string; subscriptionId: string; applied: boolean }): Promise<void> {
  const status = input.applied ? "changed" : "error";
  const settled = await tx.update(billingCheckoutRequests)
    .set({ status, error: input.applied ? null : planChangeRefusalSentence("stripe", "payment_failed"), updatedAt: new Date() })
    .where(and(eq(billingCheckoutRequests.businessId, input.businessId), eq(billingCheckoutRequests.status, "ready"), eq(billingCheckoutRequests.checkoutId, input.subscriptionId)))
    .returning({ id: billingCheckoutRequests.id });
  for (const request of settled) {
    await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "billing_checkout_request", aggregateId: request.id, dedupeKey: `billing-checkout:${request.id}:${status}`, payload: { type: "billing.updated", entityId: request.id } });
    if (!input.applied) logEvent("warn", "ops.billing.plan_change_expired", { businessId: input.businessId, requestId: request.id, subscriptionId: input.subscriptionId });
  }
}

/** The page that pays an upgrade waiting for the customer, as Settings > Plan and GET /billing show it; null when none waits. */
export async function loadPlanChangePayment(tx: DatabaseTransaction, input: { businessId: string; subscriptionId: string | null }): Promise<string | null> {
  if (!input.subscriptionId) return null;
  const [waiting] = await tx.select({ url: billingCheckoutRequests.checkoutUrl }).from(billingCheckoutRequests)
    .where(and(eq(billingCheckoutRequests.businessId, input.businessId), eq(billingCheckoutRequests.status, "ready"), eq(billingCheckoutRequests.checkoutId, input.subscriptionId), gte(billingCheckoutRequests.createdAt, new Date(Date.now() - PLAN_CHANGE_PAYMENT_MS))))
    .orderBy(desc(billingCheckoutRequests.createdAt)).limit(1);
  return waiting?.url ?? null;
}

/** What billing.ensureOverage reads: the account's plan subscription, its overage subscription, and the catalog's currency. */
export type OverageWork = {
  source: string | null;
  customerId: string | null;
  subscriptionId: string | null;
  subscriptionState: string | null;
  cancelAt: Date | null;
  overageSubscriptionId: string | null;
  periodStart: Date | null;
  /** The live prices' currency, which the overage prices share. */
  currency: string | null;
};

export async function loadOverageWork(context: DomainContext, input: { businessId: string }): Promise<OverageWork | null> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const [row] = await tx.select({ source: billingAccounts.source, customerId: billingAccounts.customerId, subscriptionId: billingAccounts.subscriptionId, subscriptionState: billingAccounts.subscriptionState, cancelAt: billingAccounts.cancelAt, overageSubscriptionId: billingAccounts.overageSubscriptionId, periodStart: billingAccounts.currentPeriodStart, replacedSubscriptionId: billingAccounts.replacedSubscriptionId })
      .from(billingAccounts).where(eq(billingAccounts.businessId, input.businessId)).limit(1);
    if (!row) return null;
    const { replacedSubscriptionId, ...account } = row;
    const catalog = await readBillingCatalogSnapshot(tx);
    // A subscription a prepaid pack replaced counts as ended (decision 6): it gets no new overage, and its own ends with its month.
    const replaced = isReplacedSubscription({ subscriptionId: account.subscriptionId, replacedSubscriptionId });
    return { ...account, ...(replaced ? { subscriptionState: "canceled" } : {}), currency: catalog.prices.find((price) => !price.retired)?.currency ?? null };
  }, { accessMode: "read only" });
}

/** Stores the overage subscription, while the account still pays with the plan subscription it was made for. */
export async function recordOverageSubscription(context: DomainContext, input: { businessId: string; planSubscriptionId: string; overageSubscriptionId: string }): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const rows = await tx.update(billingAccounts).set({ overageSubscriptionId: input.overageSubscriptionId, updatedAt: new Date() })
      .where(and(eq(billingAccounts.businessId, input.businessId), eq(billingAccounts.subscriptionId, input.planSubscriptionId)))
      .returning({ businessId: billingAccounts.businessId });
    return rows.length > 0;
  });
}

/** What a stored event is about, which the worker reads back before reconcile opens its transaction. Null once it's processed. */
export type BillingEventSubject = { provider: string; kind: string; subscriptionId: string | null; paymentRef: string | null };

export async function loadBillingEventSubject(context: DomainContext, input: { businessId: string; providerEventId: string }): Promise<BillingEventSubject | null> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const [event] = await tx.select({ provider: providerEvents.provider, eventType: providerEvents.eventType, status: providerEvents.status, payload: providerEvents.payload })
      .from(providerEvents)
      .where(and(eq(providerEvents.id, input.providerEventId), eq(providerEvents.businessId, input.businessId)))
      .limit(1);
    if (!event || event.status === "processed") return null;
    const payload = recordObject(event.payload);
    return { provider: event.provider, kind: stringField(payload, "kind") ?? billingEventKindOf(event.eventType), subscriptionId: stringField(payload, "subscriptionId") ?? null, paymentRef: stringField(payload, "paymentRef") ?? null };
  }, { accessMode: "read only" });
}

/**
 * A subscription read back from the provider, in the stored payload's names:
 * what it is now, whatever the event said, with the read time ordering it.
 * A price no plan maps to names no plan, so a live one waits as held.
 */
async function freshPayload(tx: DatabaseTransaction, fresh: ProviderSubscription, env: Record<string, string | undefined>): Promise<Record<string, unknown>> {
  const links = polarProductLinks(await readBillingCatalogSnapshot(tx), env);
  const match = links.planFor(fresh.priceRef);
  const next = fresh.next ? links.planFor(fresh.next.priceRef) : null;
  return {
    subscriptionState: fresh.state,
    ...(fresh.customerId ? { customerId: fresh.customerId } : {}),
    priceRef: fresh.priceRef ?? undefined,
    plan: match?.plan,
    planCode: match?.code,
    billingInterval: match?.interval ?? fresh.interval ?? undefined,
    currentPeriodStart: fresh.periodStart?.toISOString(),
    currentPeriodEnd: fresh.periodEnd?.toISOString(),
    discountId: fresh.discountRef ?? undefined,
    cancelAt: fresh.cancelAt?.toISOString() ?? null,
    nextChange: fresh.next && next ? { planCode: next.code, billingInterval: next.interval, at: fresh.next.at.toISOString() } : null,
    subscriptionModifiedAt: fresh.readAt.toISOString(),
  };
}

/**
 * Applies a stored provider event to the business's account. fresh is the
 * event's subscription as a provider that reads back (Stripe) read it just
 * before, and wins over the event; refundInvoice the invoice a refunded
 * payment paid.
 */
export async function reconcileBillingProviderEvent(
  context: DomainContext,
  input: { businessId: string; providerEventId: string; fresh?: ProviderSubscription | null; refundInvoice?: string | null },
  env: Record<string, string | undefined> = process.env,
): Promise<BillingReconcileResult> {
  const outcome = await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx): Promise<{ result: BillingReconcileResult; started: SubscriptionStart | null }> => {
    let startedSubscription: SubscriptionStart | null = null;
    // The provider can deliver several live events for one checkout at once
    // (subscription.active beside order.paid). Without this lock both workers
    // read the same pre-paid account and each reports a subscription start, so
    // the event would count webhook races instead of subscriptions.
    await lockBillingAccount(tx, input.businessId);
    const event = (await tx.select({ id: providerEvents.id, provider: providerEvents.provider, providerEventId: providerEvents.providerEventId, eventType: providerEvents.eventType, status: providerEvents.status, payload: providerEvents.payload, createdAt: providerEvents.createdAt })
      .from(providerEvents)
      .where(and(eq(providerEvents.id, input.providerEventId), eq(providerEvents.businessId, input.businessId)))
      .limit(1))[0];
    if (!event) return { result: "missing", started: null };
    if (event.status === "processed") return { result: "processed", started: null };

    const stored = recordObject(event.payload);
    // A read-back of the event's own subscription replaces what the event said about it.
    const fresh = input.fresh && input.fresh.id === stringField(stored, "subscriptionId") ? input.fresh : undefined;
    const freshFields = fresh ? await freshPayload(tx, fresh, env) : {};
    const payload = { ...stored, ...freshFields };
    // What the event is about: the kind the webhook stored, or for an event stored before it, the event's name.
    const kind = stringField(payload, "kind") ?? billingEventKindOf(event.eventType);
    const transactionPayload = recordObject(payload.order ?? payload);
    const customer = recordObject(payload.customer);
    const subscription = recordObject(payload.subscription);
    const existing = (await tx.select({
      billingKey: billingAccounts.billingKey,
      customerId: billingAccounts.customerId,
      subscriptionId: billingAccounts.subscriptionId,
      plan: billingAccounts.plan,
      subscriptionState: billingAccounts.subscriptionState,
      billingInterval: billingAccounts.billingInterval,
      source: billingAccounts.source,
      planCode: billingAccounts.planCode,
      currentPeriodStart: billingAccounts.currentPeriodStart,
      endSetAt: billingAccounts.endSetAt,
      overageSubscriptionId: billingAccounts.overageSubscriptionId,
      replacedSubscriptionId: billingAccounts.replacedSubscriptionId,
    }).from(billingAccounts).where(eq(billingAccounts.businessId, input.businessId)).limit(1))[0];
    // The billing key is the external ID that usage and the billing portal name the business's Polar
    // customer by, and the checkout makes that customer with it, so an event never changes it. Polar
    // can put a subscription on a customer it matched by email, whose external ID names another
    // business, and Polar's own customer ID is no external ID at all, so usage sent with either
    // would never be billed to this business.
    const customerReference = stringField(transactionPayload, "billingKey", "externalCustomerId", "customerId") ?? stringField(payload, "billingKey", "externalCustomerId", "customerId") ?? stringField(customer, "id", "externalId");
    const billingKey = existing?.billingKey ?? (customerReference ? `business:${input.businessId}` : undefined);
    if (billingKey) {
      const customerId = stringField(transactionPayload, "customerId", "externalCustomerId") ?? stringField(payload, "customerId", "externalCustomerId") ?? stringField(customer, "id", "externalId") ?? existing?.customerId;
      // The subscription the event is about; an order may name none.
      const eventSubscriptionId = stringField(transactionPayload, "subscriptionId", "subscription_id") ?? stringField(payload, "subscriptionId", "subscription_id") ?? stringField(subscription, "id");
      const subscriptionId = eventSubscriptionId ?? existing?.subscriptionId;
      // Decision 6: the subscription a prepaid pack replaced, which the provider may still be ending. An event
      // about it never starts a plan or queues work for it. Null for every business that never switched.
      const replaced = existing?.replacedSubscriptionId ?? null;
      const aboutReplaced = replaced !== null && subscriptionId === replaced;
      // The webhook names the plan of a product the catalog linked when the event arrived, a retired
      // price's product too. One linked while the event waited names its plan now.
      // The price or Polar product the subscription sells: priceRef since the provider seam, productId before.
      const productId = stringField(payload, "priceRef") ?? stringField(payload, "productId") ?? stringField(subscription, "product_id") ?? stringField(payload, "product_id");
      const named = stringField(transactionPayload, "plan") ?? stringField(payload, "plan");
      const linked = named || !productId ? null : polarProductLinks(await readBillingCatalogSnapshot(tx), env).planFor(productId);
      const plan = named ?? linked?.plan;
      // The exact plan the product sells, which differs from plan for a promo plan.
      const planCode = stringField(transactionPayload, "planCode") ?? stringField(payload, "planCode") ?? linked?.code;
      const billingInterval = stringField(transactionPayload, "billingInterval", "billing_interval", "interval") ?? stringField(payload, "billingInterval", "billing_interval", "interval") ?? stringField(subscription, "billingInterval", "billing_interval", "interval") ?? linked?.interval;
      // Only a subscription's own status is a subscription state. An order's status
      // (paid, refunded) is not, and an order without a nested subscription has none.
      const subscriptionState = stringField(transactionPayload, "subscriptionState") ?? stringField(payload, "subscriptionState") ?? (kind === "subscription" ? stringField(payload, "status") ?? event.eventType.slice(event.eventType.indexOf(".") + 1) : undefined);
      const currentPeriodStart = dateField(transactionPayload, "currentPeriodStart", "current_period_start") ?? dateField(payload, "currentPeriodStart", "current_period_start") ?? dateField(subscription, "currentPeriodStart", "current_period_start");
      const currentPeriodEnd = dateField(transactionPayload, "currentPeriodEnd", "current_period_end") ?? dateField(payload, "currentPeriodEnd", "current_period_end") ?? dateField(subscription, "currentPeriodEnd", "current_period_end");
      // The worker names its checkout request in a promo sale's metadata, which Polar keeps on the subscription.
      const checkoutRequestId = stringField(recordObject(subscription.metadata), "lobbystack_checkout") ?? stringField(recordObject(payload.metadata), "lobbystack_checkout");
      // A Polar retry or replay can arrive after a newer snapshot of the subscription was applied.
      // Both sides are normalized ISO strings (polar-event.ts), so text order is time order.
      const modifiedAt = stringField(payload, "subscriptionModifiedAt");
      const newerSnapshot = async (of: string | undefined, than: string) => (await tx.select({ id: providerEvents.id }).from(providerEvents)
        .where(and(eq(providerEvents.businessId, input.businessId), eq(providerEvents.status, "processed"), of === undefined ? undefined : sql`${providerEvents.payload}->>'subscriptionId' = ${of}`, sql`${providerEvents.payload}->>'subscriptionModifiedAt' > ${than}`))
        .limit(1)).length > 0;
      // An event about another subscription than the account's, such as one that ended before the
      // business subscribed again, never ends a live one, and applies only when no snapshot of the
      // account's is newer: a late event about the old subscription never undoes the new.
      const current = existing?.subscriptionId ?? undefined;
      const stale = eventSubscriptionId !== undefined && current !== undefined && eventSubscriptionId !== current
        ? (isLiveSubscriptionState(existing?.subscriptionState) && !isLiveSubscriptionState(subscriptionState)) || (modifiedAt !== undefined && await newerSnapshot(current, modifiedAt))
        : modifiedAt !== undefined && await newerSnapshot(eventSubscriptionId, modifiedAt);
      // An account whose plan the operator managed, now or before, changes only when the business
      // starts a live Starter or Pro subscription in Polar, which then takes over. Every other event,
      // such as a late cancellation of an older subscription or a product this deployment doesn't
      // map to a plan, leaves the account as the operator set it: a live managed plan stays live,
      // and an ended one keeps its enterprise plan from turning live again without a price.
      const managedSource = existing?.source === MANAGED_BILLING_SOURCE;
      const takesOver = managedSource && (plan === "starter" || plan === "pro") && isLiveSubscriptionState(subscriptionState);
      const keepsManagedPlan = managedSource && !takesOver;
      // A live subscription to a product no plan maps to would leave the business on the plan it had,
      // such as Pro after a switch in Polar's billing portal to a product made by hand. Its event stays
      // received, with the account as it was, until the catalog links the product: the sweep runs it
      // again each hour, and the worker reports it.
      if (!plan && productId && isLiveSubscriptionState(subscriptionState) && !stale && !keepsManagedPlan && !aboutReplaced) return { result: "held", started: null };
      const polarFields = stale || keepsManagedPlan ? {} : {
        ...(takesOver ? { source: event.provider } : {}),
        ...(subscriptionId ? { subscriptionId } : {}),
        ...(plan ? { plan } : {}),
        ...(billingInterval ? { billingInterval } : {}),
        ...(subscriptionState ? { subscriptionState } : {}),
        ...(currentPeriodStart ? { currentPeriodStart } : {}),
        ...(currentPeriodEnd ? { currentPeriodEnd } : {}),
        ...subscriptionScheduleFields(payload),
      };
      const live = isLiveSubscriptionState(subscriptionState ?? existing?.subscriptionState);
      const subscriptionFields = {
        ...polarFields,
        ...(plan && !stale && !keepsManagedPlan ? await promoPlanFields(tx, { businessId: input.businessId, plan, planCode, existing, live, subscriptionId, periodStart: currentPeriodStart, periodEnd: currentPeriodEnd, checkoutRequestId }) : {}),
      };
      // A standard product that kept a promo plan's discount, as a switch in Polar's billing portal leaves it, loses it.
      const discountId = stringField(payload, "discountId");
      if (plan && (!planCode || planCode === plan) && !stale && !keepsManagedPlan && !aboutReplaced && live && subscriptionId && discountId && await isPromoPlanDiscount(tx, discountId)) {
        await enqueueOutbox(tx, { topic: "billing.endPromoPlan", businessId: input.businessId, aggregateType: "billing_account", aggregateId: input.businessId, dedupeKey: `promo-discount-drop:${subscriptionId}:${discountId}`, payload: { dropDiscount: discountId, subscriptionId } });
      }
      // A takeover starts a Polar subscription even though the managed plan already counted as paid, and so does a
      // new subscription while the one a pack replaced is still being ended, which counts as ended already.
      const replacedStillOn = replaced !== null && existing?.subscriptionId === replaced && !aboutReplaced;
      startedSubscription = stale || keepsManagedPlan || aboutReplaced ? null : detectSubscriptionStart(takesOver || replacedStillOn ? { plan: existing?.plan ?? null, subscriptionState: null } : existing, {
        plan: plan ?? existing?.plan ?? null,
        subscriptionState: subscriptionState ?? existing?.subscriptionState ?? null,
        billingInterval: billingInterval ?? existing?.billingInterval ?? null,
      });
      await tx.insert(billingAccounts).values({
        businessId: input.businessId,
        billingKey,
        // A new account pays through the provider whose event made it.
        ...(existing ? {} : { source: event.provider }),
        ...(customerId ? { customerId } : {}),
        ...subscriptionFields,
      }).onConflictDoUpdate({
        target: billingAccounts.businessId,
        set: {
          ...(customerId ? { customerId } : {}),
          ...subscriptionFields,
          updatedAt: new Date(),
        },
      });
      // A plan with fewer receptionists pauses the newest ones past its number, in a job of its
      // own so nothing about receptionists can hold up the payment.
      if (polarFields.plan || polarFields.subscriptionState) await enqueueReceptionistAllowanceCheck(tx, input.businessId, "billing_reconcile");
      // Decision 6, pack to subscription: a subscription that starts ends the live prepaid packs in this transaction,
      // and a pack paid after it went live is reported for a refund, whichever event came first. When it went live is
      // read from the event as stored, since a read-back's time is only when LobbyStack looked.
      if (startedSubscription) {
        const subscription = subscriptionId ? { id: subscriptionId, liveSince: subscriptionLiveSince(stored, { eventCreatedAt: event.createdAt, readAt: fresh?.readAt, newToAccount: subscriptionId !== existing?.subscriptionId }) } : undefined;
        await packsGiveWayToSubscriptionInTransaction(tx, { businessId: input.businessId, at: new Date(), ...(subscription ? { subscription } : {}) });
      }
      // On Stripe, overage is a subscription of its own (the Stripe plan's step 13). billing.ensureOverage gives a
      // live plan without one its overage subscription, takes back an end set while the plan wasn't live, and ends
      // it with its month once the plan has ended. Each plan event that finds one of those to do queues it once.
      const planEvent = kind === "subscription" || fresh !== undefined;
      if (event.provider === "stripe" && planEvent && subscriptionId && !stale && !keepsManagedPlan && !(live && aboutReplaced)) {
        const overageWork = live ? !existing?.overageSubscriptionId || !isLiveSubscriptionState(existing.subscriptionState) : Boolean(existing?.overageSubscriptionId);
        if (overageWork) await enqueueOutbox(tx, { topic: "billing.ensureOverage", businessId: input.businessId, aggregateType: "billing_account", aggregateId: input.businessId, dedupeKey: `ensure-overage:${event.id}`, payload: { subscriptionId } });
      }
      // An upgrade that waited for the customer's payment (the Stripe plan's step 14) was applied, or expired unpaid.
      if (event.provider === "stripe" && subscriptionId && (event.eventType === "customer.subscription.pending_update_applied" || event.eventType === "customer.subscription.pending_update_expired")) {
        await settlePlanChangePayment(tx, { businessId: input.businessId, subscriptionId, applied: event.eventType === "customer.subscription.pending_update_applied" });
      }
    }

    // The overage subscription ending leaves the account without overage: usage stops at the allowance. Stripe
    // ending it after failed payments or a dispute, or leaving it unpaid, while the plan pays on is reported: the
    // open invoice is the operator's to collect or forgive, and billing.ensureOverage makes no other until then.
    // An overage invoice's event names its subscription too, with the invoice's status, which is never one of these.
    const overageSubscriptionId = stringField(payload, "overageSubscriptionId");
    const overageStatus = stringField(payload, "status") ?? "";
    if (event.provider === "stripe" && overageSubscriptionId && ["canceled", "unpaid", "incomplete_expired"].includes(overageStatus)) {
      const [cleared] = await tx.update(billingAccounts).set({ overageSubscriptionId: null, updatedAt: new Date() })
        .where(and(eq(billingAccounts.businessId, input.businessId), eq(billingAccounts.overageSubscriptionId, overageSubscriptionId)))
        .returning({ subscriptionState: billingAccounts.subscriptionState });
      const reason = stringField(recordObject(payload.cancellation_details), "reason");
      const unpaid = overageStatus === "unpaid" || reason === "payment_failed" || reason === "payment_disputed";
      if (cleared && unpaid && isLiveSubscriptionState(cleared.subscriptionState)) {
        logEvent("warn", "ops.billing.overage_unpaid", { businessId: input.businessId, overageSubscriptionId, status: overageStatus, ...(reason ? { reason } : {}) });
        await recordProductEventInTransaction(tx, {
          name: "ops.billing.overage_unpaid",
          distinctId: getPostHogDistinctIdForBusinessSystem(input.businessId),
          businessId: input.businessId,
          actorType: "worker",
          properties: { provider: "stripe", overageSubscriptionId },
        });
      }
    } else if (event.provider === "stripe" && overageSubscriptionId && existing?.source === "stripe" && existing.subscriptionId && !existing.overageSubscriptionId && isLiveSubscriptionState(existing.subscriptionState) && !isReplacedSubscription(existing)) {
      // An overage subscription live again once its invoice is paid, or the invoice of one Stripe ended paid, voided
      // or marked uncollectible, while the plan pays on without one: billing.ensureOverage records the live one, or
      // makes a new one, so overage is billed again without waiting for the plan's next event, a year off for some.
      await enqueueOutbox(tx, { topic: "billing.ensureOverage", businessId: input.businessId, aggregateType: "billing_account", aggregateId: input.businessId, dedupeKey: `ensure-overage:${event.id}`, payload: { subscriptionId: existing.subscriptionId } });
    }

    // A Stripe refund of a prepaid pack's payment shrinks or ends the pack, matched on the PaymentIntent it names.
    // Stripe as merchant of record makes no invoice for a pack, so that payment keys the pack's order row too.
    // A refund that ends a pack ends it when its event arrived: the event's occurredAt is the charge's own time,
    // which is the payment's, and the number's release is counted from the pack's end.
    const refundPayment = kind === "refund" && event.provider === "stripe" ? stringField(payload, "paymentRef") : undefined;
    const packRefund = refundPayment ? await applyStripePackRefundInTransaction(tx, { businessId: input.businessId, paymentRef: refundPayment, refundedCents: numberField(payload, "refundedAmount") ?? 0, at: event.createdAt }) : null;
    const refundSource = input.refundInvoice ?? (packRefund ? refundPayment : undefined);
    // A Stripe refund names its payment, and the worker read back the invoice it paid: the invoice's order row
    // gets the refund, which only adds up, made first when the refund came before the payment.
    if (kind === "refund" && refundSource) {
      const refunded = numberField(payload, "refundedAmount") ?? 0;
      const chargeCents = numberField(payload, "amount") ?? refunded;
      const refundCurrency = (stringField(payload, "currency") ?? "").toLowerCase();
      const refundedAt = dateField(payload, "occurredAt") ?? event.createdAt;
      const providerCustomerId = stringField(payload, "customerId");
      const [order] = await tx.insert(billingTransactions).values({
        businessId: input.businessId,
        kind: "order",
        sourceId: refundSource,
        orderId: refundSource,
        status: refunded >= chargeCents ? "refunded" : "partially_refunded",
        amountCents: chargeCents,
        refundedAmountCents: refunded,
        currency: refundCurrency,
        ...(providerCustomerId ? { providerCustomerId } : {}),
        occurredAt: refundedAt,
        lastSyncedAt: new Date(),
      }).onConflictDoUpdate({
        target: [billingTransactions.kind, billingTransactions.sourceId],
        set: {
          refundedAmountCents: sql`greatest(${billingTransactions.refundedAmountCents}, excluded.refunded_amount_cents)`,
          status: sql`case when greatest(${billingTransactions.refundedAmountCents}, excluded.refunded_amount_cents) >= ${billingTransactions.amountCents} then 'refunded' else 'partially_refunded' end`,
          lastSyncedAt: new Date(),
          updatedAt: new Date(),
        },
      }).returning({ id: billingTransactions.id, status: billingTransactions.status, amountCents: billingTransactions.amountCents, refundedAmountCents: billingTransactions.refundedAmountCents, currency: billingTransactions.currency, occurredAt: billingTransactions.occurredAt });
      if (!order) throw new Error("Billing transaction could not be persisted.");
      await recordAffiliateCommissionInTransaction(tx, { businessId: input.businessId, billingTransactionId: order.id, kind: "order", sourceId: refundSource, status: order.status, amountCents: order.amountCents - order.refundedAmountCents, currency: order.currency, occurredAt: order.occurredAt });
    }

    // Polar's refunds arrive as order.refunded (refund.* payloads name no business, so the webhook route drops them).
    const transactionKind = kind === "payment" ? "order" : undefined;
    // The order a Polar pack's events name, which the pack step reads.
    let packOrder: PackEventInput["order"];
    const sourceId = stringField(transactionPayload, "id", "orderId") ?? stringField(payload, "id", "orderId") ?? event.providerEventId;
    const amountCents = numberField(transactionPayload, "totalAmount", "total_amount", "amountCents", "amount") ?? numberField(payload, "totalAmount", "total_amount", "amountCents", "amount");
    const currency = stringField(transactionPayload, "currency") ?? stringField(payload, "currency");
    if (transactionKind && sourceId && amountCents !== undefined && currency) {
      const status = stringField(transactionPayload, "status") ?? stringField(payload, "status") ?? event.eventType.split(".").at(-1) ?? "received";
      const occurredAt = dateField(transactionPayload, "createdAt", "created_at", "occurredAt", "occurred_at") ?? dateField(payload, "createdAt", "created_at", "occurredAt", "occurred_at") ?? event.createdAt;
      const orderId = stringField(transactionPayload, "orderId", "order_id") ?? stringField(payload, "orderId", "order_id") ?? sourceId;
      const refundedCents = orderRefundedCents(transactionPayload, payload);
      const subscriptionId = stringField(transactionPayload, "subscriptionId", "subscription_id") ?? stringField(payload, "subscriptionId", "subscription_id");
      const providerCustomerId = stringField(transactionPayload, "customerId", "customer_id") ?? stringField(payload, "customerId", "customer_id");
      const description = stringField(transactionPayload, "description", "reason") ?? stringField(payload, "description", "reason");
      const invoiceUrl = stringField(transactionPayload, "invoiceUrl", "invoice_url") ?? stringField(payload, "invoiceUrl", "invoice_url");
      const [transaction] = await tx.insert(billingTransactions).values({
        businessId: input.businessId,
        kind: transactionKind,
        sourceId,
        status,
        amountCents,
        refundedAmountCents: refundedCents,
        currency: currency.toLowerCase(),
        ...(description ? { description } : {}),
        ...(invoiceUrl ? { invoiceUrl } : {}),
        ...(orderId ? { orderId } : {}),
        ...(subscriptionId ? { subscriptionId } : {}),
        ...(providerCustomerId ? { providerCustomerId } : {}),
        occurredAt,
        lastSyncedAt: new Date(),
      }).onConflictDoUpdate({
        target: [billingTransactions.kind, billingTransactions.sourceId],
        set: {
          businessId: input.businessId,
          // A late event, such as a paid one retried after the refund, never moves the order back.
          status: sql`case when ${orderStatusRank(billingTransactions.status)} > ${orderStatusRank(sql.raw("excluded.status"))} then ${billingTransactions.status} else excluded.status end`,
          amountCents,
          // Refunds only add up, so a paid event retried after a refund cannot erase it.
          refundedAmountCents: sql`greatest(${billingTransactions.refundedAmountCents}, excluded.refunded_amount_cents)`,
          currency: currency.toLowerCase(),
          ...(description ? { description } : {}),
          ...(invoiceUrl ? { invoiceUrl } : {}),
          ...(orderId ? { orderId } : {}),
          ...(subscriptionId ? { subscriptionId } : {}),
          ...(providerCustomerId ? { providerCustomerId } : {}),
          occurredAt,
          lastSyncedAt: new Date(),
          updatedAt: new Date(),
        },
      }).returning({ id: billingTransactions.id });
      if (!transaction) throw new Error("Billing transaction could not be persisted.");
      await recordAffiliateCommissionInTransaction(tx, {
        businessId: input.businessId,
        billingTransactionId: transaction.id,
        kind: transactionKind,
        sourceId,
        status,
        amountCents: amountCents - refundedCents,
        currency,
        occurredAt,
      });
      packOrder = {
        transactionId: transaction.id,
        orderId: sourceId,
        status,
        amountCents,
        refundedCents,
        currency: currency.toLowerCase(),
        occurredAt,
        productId: stringField(transactionPayload, "priceRef", "productId", "product_id") ?? stringField(payload, "priceRef", "productId", "product_id"),
        metadata: recordObject(transactionPayload.metadata ?? payload.metadata),
        checkoutId: stringField(transactionPayload, "checkoutId", "checkout_id") ?? stringField(payload, "checkoutId", "checkout_id"),
      };
    }

    // Prepaid packs: a pack's payment, a dispute of one, or a pack checkout's outcome. Nothing for any other event.
    if (billingKey) {
      await applyPackEventInTransaction(tx, {
        businessId: input.businessId,
        provider: event.provider,
        kind,
        eventId: event.id,
        eventCreatedAt: event.createdAt,
        payload,
        account: existing ? {
          subscriptionId: existing.subscriptionId,
          plan: existing.plan,
          subscriptionState: existing.subscriptionState,
          billingInterval: existing.billingInterval,
          managed: isManagedBillingAccount(existing),
          replacedSubscriptionId: existing.replacedSubscriptionId ?? null,
        } : undefined,
        order: packOrder,
      });
    }

    // The event commits with the reconciliation that produced it. Marking the
    // provider event processed after reporting it separately would lose the
    // start for good, because no later pass detects the same transition twice.
    if (startedSubscription) {
      await recordProductEventInTransaction(tx, {
        name: "billing.subscription_started",
        distinctId: getPostHogDistinctIdForBusinessSystem(input.businessId),
        businessId: input.businessId,
        actorType: "worker",
        // The taxonomy requires both, and null reads as missing: in a non-cloud
        // deployment that throws, which on this transaction would block the
        // payment itself. A first subscription has no previous plan to name.
        properties: {
          plan: startedSubscription.plan,
          billingInterval: startedSubscription.billingInterval ?? "unknown",
          previousPlan: startedSubscription.previousPlan ?? "none",
        },
      });
    }

    // A read-back's time joins the stored event, so a later reconcile of the subscription orders by it.
    await tx.update(providerEvents).set({
      status: billingKey ? "processed" : "ignored",
      ...(fresh ? { payload: sql`${providerEvents.payload} || ${JSON.stringify({ subscriptionModifiedAt: fresh.readAt.toISOString() })}::jsonb` } : {}),
      updatedAt: new Date(),
    }).where(eq(providerEvents.id, event.id));
    return { result: billingKey ? "processed" : "ignored", started: startedSubscription };
  });

  return outcome.result;
}
