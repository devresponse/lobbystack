import { randomUUID } from "node:crypto";

import { and, eq, like, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { appointments, auditLogs, businessHours, businessInvitations, businessMemberships, businessPublicProfiles, businesses, calendarConnections, contacts, createDatabaseClient, deploymentBranding, notifications, operatorNotificationDeliveries, outboxMessages, productEvents, schedulerBookings, schedulerConnections, schedulerServiceLinks, services, staff, users, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { SchedulerError, type SchedulerBooking, type SchedulerClient, type SchedulerEventType } from "@lobbystack/providers/schedulers/types";

import { createAppointmentChangeVerification } from "../appointmentChanges";
import { bookAppointment, cancelAppointment, checkAvailability } from "../booking";
import { forgetCachedDeploymentAppName } from "../branding";
import { queueUnsyncedAppointmentSyncs } from "../calendar";
import { assignStaffToService, replaceServiceStaffInTransaction } from "../catalog";
import type { DomainContext } from "../context";
import { runIdempotent } from "../publicApi/idempotency";
import { createAppointmentForApi, getAvailabilityForApi, rescheduleAppointmentForApi } from "../publicApi/operations";
import { cachedNextOpening, clearNextOpeningCache, getPublicBusinessProfile } from "../publicProfiles";
import { bookForCaller, findOpenings, rescheduleForCaller } from "../receptionistActions";
import { acceptInvitation } from "../tenancy";
import { clearSchedulerOpenTimesCache } from "./booking";
import { connectScheduler, disconnectScheduler, listSchedulerConnections, saveSchedulerLinks, schedulerLinkOptions } from "./connections";
import { rescheduleSchedulerCopy } from "./reschedule";
import { receiveSchedulerWebhook, repairSchedulerConnections, syncSchedulerAppointment } from "./sync";

// Explicit opt-in only; never fall back to DATABASE_URL or load an env file.
const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) {
    throw new Error("Scheduler integration tests require a dedicated local test database.");
  }
}
const client = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
afterAll(async () => { await client?.pool.end(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); clearSchedulerOpenTimesCache(); clearNextOpeningCache(); forgetCachedDeploymentAppName(); });

async function rollbackTest(run: (tx: DatabaseTransaction) => Promise<void>) {
  const rollback = new Error("rollback test fixture");
  try {
    await client!.db.transaction(async (tx) => {
      await run(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

/**
 * The test's transaction as one runtime role sees it: each transaction the
 * domain opens runs as that role, as the dashboard (app) and the worker do,
 * so row security and the actor types apply as in production.
 */
function asRole(tx: DatabaseTransaction, role: "lobbystack_app" | "lobbystack_worker"): Database {
  return new Proxy(tx, {
    get(target, property, receiver) {
      if (property !== "transaction") return Reflect.get(target, property, receiver);
      return async (callback: (inner: DatabaseTransaction) => Promise<unknown>) => await target.transaction(async (inner) => {
        await inner.execute(sql.raw(`set local session authorization ${role}`));
        const result = await callback(inner);
        await inner.execute(sql`reset session authorization`);
        return result;
      });
    },
  }) as unknown as Database;
}

/**
 * The database as `db` sees it, refusing every row written to `table` in the
 * transactions the domain opens, as when a write fails on its way.
 */
function refusingWrites(db: Database, table: unknown): Database {
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property !== "transaction") return Reflect.get(target, property, receiver);
      const transaction = target.transaction.bind(target) as (...args: unknown[]) => Promise<unknown>;
      return async (callback: (inner: DatabaseTransaction) => Promise<unknown>, ...rest: unknown[]) => await transaction(async (inner: DatabaseTransaction) => await callback(new Proxy(inner, {
        get(innerTarget, innerProperty, innerReceiver) {
          if (innerProperty !== "update" && innerProperty !== "insert") return Reflect.get(innerTarget, innerProperty, innerReceiver);
          return (written: unknown) => {
            if (written === table) throw new Error("The database refused the change.");
            return innerTarget[innerProperty](written as never);
          };
        },
      })), ...rest);
    },
  }) as unknown as Database;
}

/** An API request with an Idempotency-Key that fails after `work`, so its transaction rolls back. */
async function failedApiRequest(context: DomainContext, businessId: string, work: (transactional: DomainContext) => Promise<unknown>) {
  const scope = { businessId, apiKeyId: "api-key", operation: "test", key: randomUUID() };
  await expect(runIdempotent(context, scope, "hash", async (transactional) => {
    await work(transactional);
    throw new Error("The request failed after its work.");
  })).rejects.toThrow("The request failed after its work.");
}

const timezone = "America/Toronto";
const at = (days: number, hour: number, minute = 0) => DateTime.now().setZone(timezone).plus({ days }).set({ hour, minute, second: 0, millisecond: 0 }).toUTC().toISO()!;

/** A scheduler that keeps its bookings in memory and records what LobbyStack asked of it. */
function fakeScheduler(provider: "calcom" | "calendly", eventTypes: SchedulerEventType[]) {
  const asked: Array<{ call: string; input: Record<string, unknown> }> = [];
  const bookings = new Map<string, SchedulerBooking>();
  const state = { open: [] as string[], account: "account-1", failBooking: undefined as SchedulerError | undefined };
  const record = (call: string, input: Record<string, unknown>) => { const { accessToken: _token, ...rest } = input; asked.push({ call, input: rest }); };
  const scheduler: SchedulerClient = {
    provider,
    usesPkce: provider === "calendly",
    buildAuthorizationUrl: () => "https://scheduler.example/authorize",
    exchangeCode: async () => ({ accessToken: "access", refreshToken: "refresh", expiresIn: 3600 }),
    refreshAccessToken: async () => ({ accessToken: "access-2", refreshToken: "refresh-2", expiresIn: 3600 }),
    getAccount: async () => ({ id: state.account, name: "Studio", email: "owner@example.invalid", timezone, ...(provider === "calendly" ? { organizationId: "organization-1" } : {}) }),
    listEventTypes: async () => eventTypes,
    listOpenTimes: async (input) => { record("listOpenTimes", input); return state.open.filter((time) => time >= new Date(input.startsAt).toISOString() && time < new Date(input.endsAt).toISOString()); },
    book: async (input) => {
      record("book", input);
      if (state.failBooking) throw state.failBooking;
      const startsAt = new Date(input.startsAt).toISOString();
      if (!state.open.includes(startsAt)) throw new SchedulerError("rejected", `${provider} booking failed with status 400.`, 400);
      const id = `booking-${bookings.size + 1}`;
      const booking: SchedulerBooking = { id, ...(provider === "calendly" ? { inviteeId: `${id}/invitee` } : {}), startsAt, endsAt: new Date(Date.parse(startsAt) + input.durationMinutes * 60_000).toISOString(), status: "confirmed", attendee: { name: input.attendee.name, ...(input.attendee.email ? { email: input.attendee.email } : {}) } };
      bookings.set(id, booking);
      state.open = state.open.filter((time) => time !== startsAt);
      return booking;
    },
    cancel: async (input) => { record("cancel", input); const booking = bookings.get(input.bookingId); if (booking) bookings.set(input.bookingId, { ...booking, status: "cancelled" }); },
    ...(provider === "calcom" ? {
      reschedule: async (input: { accessToken: string; bookingId: string; startsAt: string; reason: string }) => {
        record("reschedule", input);
        const booking = bookings.get(input.bookingId)!;
        const moved = { ...booking, id: `${booking.id}-moved`, startsAt: new Date(input.startsAt).toISOString(), endsAt: new Date(Date.parse(input.startsAt) + (Date.parse(booking.endsAt) - Date.parse(booking.startsAt))).toISOString() };
        bookings.set(booking.id, { ...booking, status: "cancelled", movedTo: { id: moved.id } });
        bookings.set(moved.id, moved);
        return moved;
      },
    } : {}),
    getBooking: async (input) => { record("getBooking", input); return bookings.get(input.bookingId) ?? null; },
    findBooking: async (input) => {
      record("findBooking", input);
      const startsAt = new Date(input.startsAt).toISOString();
      return [...bookings.values()].find((booking) => booking.status === "confirmed" && booking.startsAt === startsAt && booking.attendee?.name === input.attendee.name && (!input.attendee.email || booking.attendee?.email === input.attendee.email)) ?? null;
    },
    createWebhook: async (input) => { record("createWebhook", input); return { id: `hook-${asked.filter((item) => item.call === "createWebhook").length}` }; },
    deleteWebhook: async (input) => { record("deleteWebhook", input); },
    isWebhookActive: async () => true,
    readWebhook: (input) => input.headers.get("x-test-signature") === input.secret ? { event: "test", bookingIds: (JSON.parse(input.rawBody) as { ids: string[] }).ids } : null,
  };
  return { scheduler, asked, bookings, state, calls: (call: string) => asked.filter((item) => item.call === call).map((item) => item.input) };
}

const consultation: SchedulerEventType = { id: "event-consult", name: "Consultation", durationMinutes: 45, needsEmail: false, details: {} };
const paid: SchedulerEventType = { id: "event-paid", name: "Paid session", durationMinutes: 60, needsEmail: false, unsupported: "paid", details: {} };

/** A business with an owner, two services and a fake scheduler, seen from the dashboard, the worker and calls. */
async function seed(tx: DatabaseTransaction, provider: "calcom" | "calendly" = "calcom", eventTypes: SchedulerEventType[] = [consultation, paid]) {
  const businessId = randomUUID();
  const userId = randomUUID();
  await tx.insert(businesses).values({ id: businessId, slug: businessId, name: "Scheduler test", timezone, businessType: "test", telemetryEnabled: true });
  await tx.insert(users).values({ id: userId, email: `${userId}@example.invalid`, normalizedEmail: `${userId}@example.invalid` });
  await tx.insert(businessMemberships).values({ businessId, userId, role: "business_owner" });
  await tx.insert(staff).values({ businessId, name: "Sam", timezone });
  const [linked] = await tx.insert(services).values({ businessId, name: "Consultation", slug: "consultation", durationMinutes: 30 }).returning();
  const [native] = await tx.insert(services).values({ businessId, name: "Cleaning", slug: "cleaning", durationMinutes: 30 }).returning();
  const fake = fakeScheduler(provider, eventTypes);
  const schedulers = { clients: { [provider]: fake.scheduler }, seal: (value: string) => `sealed:${value}`, open: (value: string) => value.replace(/^sealed:/, ""), appUrl: "https://app.example" };
  const app: DomainContext = { db: asRole(tx, "lobbystack_app"), schedulers };
  const worker: DomainContext = { db: asRole(tx, "lobbystack_worker"), schedulers };
  // The dashboard's context for schedulers: it checks the operator as the app and refreshes tokens as the worker.
  const dashboard: DomainContext = { ...app, workerDb: worker.db };
  const connect = async () => await connectScheduler(dashboard, { userId, businessId, provider, tokens: { accessToken: "access", refreshToken: "refresh", expiresIn: 3600 } });
  const link = async (connectionId: string, eventTypeId: string | null = consultation.id) => await saveSchedulerLinks(dashboard, { userId, businessId, connectionId, links: [{ serviceId: linked!.id, eventTypeId }] });
  const book = async (startsAt: string, extra: { contactEmail?: string } = {}) => await bookAppointment(worker, { businessId, serviceId: linked!.id, startsAt, timezone, contactPhone: "+14165550100", contactName: "Ana", sourceChannel: "web_voice", ...extra });
  return { businessId, userId, serviceId: linked!.id, nativeServiceId: native!.id, fake, app, worker, dashboard, connect, link, book };
}

const outbox = async (tx: DatabaseTransaction, businessId: string, topic: string) => await tx.select().from(outboxMessages).where(and(eq(outboxMessages.businessId, businessId), eq(outboxMessages.topic, topic)));
/** Opening hours of 9:00 to 17:00 every day, for the services that book in LobbyStack. */
const openDaily = async (tx: DatabaseTransaction, businessId: string) => await tx.insert(businessHours).values(Array.from({ length: 7 }, (_, dayOfWeek) => ({ businessId, dayOfWeek, openMinutes: 9 * 60, closeMinutes: 17 * 60 })));
/** The alerts queued for the business's team, by email and text. */
const alerts = async (tx: DatabaseTransaction, businessId: string) => await tx.select({ subject: operatorNotificationDeliveries.subject, body: operatorNotificationDeliveries.body }).from(operatorNotificationDeliveries).where(eq(operatorNotificationDeliveries.businessId, businessId));

describe.skipIf(!client)("services that book in a scheduler", () => {
  it("connects an account, links a service and books it in the scheduler, keeping a copy that sends no texts", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, nativeServiceId, fake, worker, connect, link, book } = await seed(tx);
      const connectionId = await connect();
      const [connection] = await tx.select().from(schedulerConnections).where(eq(schedulerConnections.id, connectionId));
      expect(connection).toMatchObject({ status: "connected", externalAccountId: "account-1", encryptedAccessToken: "sealed:access", encryptedRefreshToken: "sealed:refresh", webhookId: "hook-1" });
      expect(connection!.encryptedWebhookSecret).toMatch(/^sealed:[0-9a-f]{64}$/);
      expect(fake.calls("createWebhook")).toEqual([expect.objectContaining({ url: `https://app.example/api/webhooks/calcom/${businessId}/${connectionId}` })]);
      const [placeholder] = await tx.select().from(staff).where(eq(staff.id, connection!.placeholderStaffId!));
      expect(placeholder).toMatchObject({ name: "Cal.com", active: false });
      const [event] = await tx.select().from(productEvents).where(and(eq(productEvents.businessId, businessId), eq(productEvents.name, "integration.calendar_connected")));
      expect(event?.properties).toMatchObject({ provider: "calcom", scope: "business" });

      await link(connectionId);
      const startsAt = at(1, 15);
      fake.state.open = [startsAt];
      expect((await checkAvailability(worker, { businessId, serviceId, startsAt, timezone })).slots).toEqual([expect.objectContaining({ startsAt, endsAt: new Date(Date.parse(startsAt) + 45 * 60_000).toISOString() })]);
      // A service that isn't linked still books from LobbyStack's own hours.
      expect((await checkAvailability(worker, { businessId, serviceId: nativeServiceId, startsAt, timezone })).reason).not.toBe("scheduler_unavailable");

      const booked = await book(startsAt);
      expect(booked).toMatchObject({ bookedIn: "calcom", staffId: connection!.placeholderStaffId });
      expect(fake.calls("book")).toEqual([expect.objectContaining({ eventTypeId: consultation.id, durationMinutes: 45, attendee: { name: "Ana", phone: "+14165550100", timezone } })]);
      const [copy] = await tx.select().from(appointments).where(eq(appointments.id, booked.appointmentId));
      expect(copy).toMatchObject({ status: "confirmed", calendarSyncState: "not_required", startsAt: new Date(startsAt) });
      expect(await tx.select().from(schedulerBookings).where(eq(schedulerBookings.appointmentId, booked.appointmentId))).toEqual([expect.objectContaining({ externalBookingId: "booking-1", provider: "calcom" })]);
      // The scheduler confirms and reminds by email; LobbyStack queues no text.
      expect(await tx.select().from(notifications).where(eq(notifications.relatedId, booked.appointmentId))).toEqual([]);
      // A time the scheduler no longer offers is taken.
      await expect(book(startsAt)).rejects.toMatchObject({ reason: "taken" });
    });
  });

  it("takes the request when the scheduler doesn't answer, and asks for the email a scheduler needs", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, fake, worker, connect, link, book } = await seed(tx, "calcom", [{ ...consultation, needsEmail: true }]);
      await link(await connect());
      const startsAt = at(2, 10);
      fake.state.open = [startsAt];
      await expect(book(startsAt)).rejects.toMatchObject({ name: "SchedulerEmailRequiredError" });
      fake.state.failBooking = new SchedulerError("unavailable", "Cal.com didn't answer.");
      await expect(book(startsAt, { contactEmail: "ana@example.invalid" })).rejects.toMatchObject({ reason: "scheduler_unavailable" });
      fake.state.failBooking = undefined;
      clearSchedulerOpenTimesCache();
      fake.scheduler.listOpenTimes = async () => { throw new SchedulerError("unavailable", "Cal.com didn't answer."); };
      expect(await checkAvailability(worker, { businessId, serviceId, startsAt, timezone })).toEqual({ slots: [], reason: "scheduler_unavailable" });
    });
  });

  it("asks a silent scheduler for a new token once a minute, so nobody else waits for it, and logs each call left without one", async () => {
    const written = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, fake, worker, connect, link } = await seed(tx);
      const connectionId = await connect();
      await link(connectionId);
      await tx.update(schedulerConnections).set({ tokenExpiresAt: new Date() }).where(eq(schedulerConnections.id, connectionId));
      const startsAt = at(2, 10);
      fake.state.open = [startsAt];
      const refresh = vi.spyOn(fake.scheduler, "refreshAccessToken").mockRejectedValue(new SchedulerError("unavailable", "Cal.com didn't answer."));
      const times = async () => { clearSchedulerOpenTimesCache(); return await checkAvailability(worker, { businessId, serviceId, startsAt, timezone }); };
      expect(await times()).toEqual({ slots: [], reason: "scheduler_unavailable" });
      expect(await times()).toEqual({ slots: [], reason: "scheduler_unavailable" });
      expect(refresh).toHaveBeenCalledOnce();
      const line = { level: "error", message: "scheduler.unavailable", businessId, connectionId };
      expect(written.mock.calls.map(([logged]) => JSON.parse(String(logged)) as unknown)).toEqual([{ ...line, error: "Cal.com didn't answer." }, { ...line, error: "Cal.com gave no new token a moment ago." }]);

      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
      refresh.mockRestore();
      expect((await times()).slots).toEqual([expect.objectContaining({ startsAt })]);
    });
  });

  it("asks for a new token again at once after a quick error, which keeps nobody waiting", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, fake, worker, connect, link } = await seed(tx);
      const connectionId = await connect();
      await link(connectionId);
      await tx.update(schedulerConnections).set({ tokenExpiresAt: new Date() }).where(eq(schedulerConnections.id, connectionId));
      const startsAt = at(2, 10);
      fake.state.open = [startsAt];
      vi.spyOn(fake.scheduler, "refreshAccessToken").mockRejectedValueOnce(new SchedulerError("unavailable", "Cal.com token refresh failed with status 502.", 502));
      const times = async () => await checkAvailability(worker, { businessId, serviceId, startsAt, timezone });
      expect(await times()).toEqual({ slots: [], reason: "scheduler_unavailable" });
      expect((await times()).slots).toEqual([expect.objectContaining({ startsAt })]);
    });
  });

  it("gives the receptionist the scheduler's times, and its words about email", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect, link } = await seed(tx, "calendly", [{ ...consultation, needsEmail: true }]);
      await link(await connect());
      const [nine, ten] = [at(1, 9), at(1, 10)];
      fake.state.open = [nine, ten];
      // The scheduler's own times count, even with no opening hours in LobbyStack.
      const date = DateTime.fromISO(nine).setZone(timezone).toISODate()!;
      expect(await findOpenings(worker, { businessId, serviceName: "Consultation", date, timezone, hours: [] })).toMatchObject({ ok: true, bookedIn: "Calendly", needsEmail: true, openings: [expect.objectContaining({ startsAt: nine }), expect.objectContaining({ startsAt: ten })] });
      const call = { businessId, serviceName: "Consultation", startsAt: nine, timezone, contactPhone: "+14165550100", contactName: "Ana", channel: "voice" as const };
      await expect(bookForCaller(worker, call)).resolves.toEqual({ ok: false, reason: "Calendly needs the caller's email address to book this service. Ask for it, spell it back to confirm it, then book again with contactEmail." });
      await expect(bookForCaller(worker, { ...call, contactEmail: "ana@example.invalid" })).resolves.toMatchObject({ ok: true, confirmation: "Calendly emails the confirmation and reminders. Don't offer or promise texts for this booking." });
      expect(fake.calls("book").at(-1)).toMatchObject({ attendee: { name: "Ana", email: "ana@example.invalid" } });
    });
  });

  it("lets a website visitor change nothing on a contact that was there, wherever the service books", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, nativeServiceId, fake, worker, connect, link } = await seed(tx);
      await openDaily(tx, businessId);
      await link(await connect());
      const times = [9, 10, 11, 12, 13, 14, 15, 16].map((hour) => at(2, hour));
      fake.state.open = [...times];
      /** The contact's name and email once somebody booked with this number. */
      const booked = async (service: string, contactPhone: string, sourceChannel: string, contactEmail = "ana@example.invalid") => {
        const { contactId } = await bookAppointment(worker, { businessId, serviceId: service, startsAt: times.shift()!, timezone, contactPhone, contactName: "Ana", contactEmail, sourceChannel });
        return (await tx.select({ name: contacts.name, email: contacts.email }).from(contacts).where(eq(contacts.id, contactId)))[0];
      };
      const given = { name: "Ana", email: "ana@example.invalid" };
      for (const [service, theirs, visitors] of [[serviceId, "+14165550201", "+14165550202"], [nativeServiceId, "+14165550203", "+14165550204"]] as const) {
        await tx.insert(contacts).values({ businessId, phone: theirs });
        expect(await booked(service, theirs, "web_chat")).toEqual({ name: null, email: null });
        expect(await booked(service, theirs, "web_voice")).toEqual({ name: null, email: null });
        // A contact the booking makes keeps what was given, and so does one who called.
        expect(await booked(service, visitors, "web_chat")).toEqual(given);
        if (service === serviceId) expect(await booked(service, theirs, "voice")).toEqual(given);
        // What can't be an address, such as a misheard one, isn't saved.
        else expect(await booked(service, theirs, "voice", "ana at example dot com")).toEqual({ name: "Ana", email: null });
      }
    });
  });

  it("cancels in the scheduler once when the team cancels the copy", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, fake, app, worker, connect, link, book } = await seed(tx);
      await link(await connect());
      const startsAt = at(1, 11);
      fake.state.open = [startsAt];
      const { appointmentId } = await book(startsAt);
      await expect(cancelAppointment(app, { userId, businessId, appointmentId })).resolves.toBe("cancelled");
      expect(await tx.select().from(notifications).where(eq(notifications.relatedId, appointmentId))).toEqual([]);
      expect((await outbox(tx, businessId, "calendar.syncAppointment")).map((message) => message.payload)).toContainEqual({ appointmentId, action: "cancel" });
      await expect(syncSchedulerAppointment(worker, { businessId, appointmentId, payload: { appointmentId, action: "cancel" } })).resolves.toEqual({ status: "completed", entityId: appointmentId });
      expect(fake.calls("cancel")).toEqual([expect.objectContaining({ bookingId: "booking-1" })]);
      // The job runs again after a retry: nothing more is asked of the scheduler.
      await expect(syncSchedulerAppointment(worker, { businessId, appointmentId, payload: { appointmentId, action: "cancel" } })).resolves.toMatchObject({ status: "skipped" });
      expect(fake.calls("cancel")).toHaveLength(1);
      const [copy] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId));
      expect(copy?.calendarSyncState).toBe("synced");
    });
  });

  it("follows a signed webhook to a booking moved and then cancelled in the scheduler", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, app, worker, connect, link, book } = await seed(tx);
      const connectionId = await connect();
      await link(connectionId);
      const startsAt = at(1, 9);
      const later = at(1, 13);
      fake.state.open = [startsAt, later];
      const { appointmentId } = await book(startsAt);
      const [connection] = await tx.select().from(schedulerConnections).where(eq(schedulerConnections.id, connectionId));
      const secret = connection!.encryptedWebhookSecret!.replace(/^sealed:/, "");
      const deliver = async (ids: string[], signature = secret, target = connectionId) => await receiveSchedulerWebhook(app, { provider: "calcom", businessId, connectionId: target, rawBody: JSON.stringify({ ids }), headers: new Headers({ "x-test-signature": signature }) });

      expect(await deliver(["booking-1"], "forged")).toBe("invalid");
      expect(await deliver(["booking-1"], secret, randomUUID())).toBe("invalid");
      expect(await deliver(["someone-elses-booking"])).toBe("ignored");
      expect(await deliver(["booking-1"])).toBe("queued");
      expect(await deliver(["booking-1"])).toBe("queued");
      const follows = (await outbox(tx, businessId, "calendar.syncAppointment")).filter((message) => (message.payload as { action?: string }).action === "follow");
      expect(follows).toHaveLength(1);

      // Moved in Cal.com: the copy takes the new time and booking.
      const original = fake.bookings.get("booking-1")!;
      fake.bookings.set("booking-1", { ...original, status: "cancelled", movedTo: { id: "booking-9" } });
      fake.bookings.set("booking-9", { ...original, id: "booking-9", startsAt: later, endsAt: new Date(Date.parse(later) + 45 * 60_000).toISOString() });
      await expect(syncSchedulerAppointment(worker, { businessId, appointmentId, payload: { appointmentId, action: "follow" } })).resolves.toMatchObject({ status: "completed" });
      const [moved] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId));
      expect(moved?.startsAt.toISOString()).toBe(later);
      expect(await tx.select({ id: schedulerBookings.externalBookingId }).from(schedulerBookings).where(eq(schedulerBookings.appointmentId, appointmentId))).toEqual([{ id: "booking-9" }]);
      const [audit] = await tx.select().from(auditLogs).where(and(eq(auditLogs.entityId, appointmentId), eq(auditLogs.eventType, "appointment_change.rescheduled")));
      expect(audit?.payload).toMatchObject({ source: "scheduler", provider: "calcom", startsAt: later });

      // Then cancelled there: the copy is cancelled, without a text and without asking the scheduler to cancel it again.
      fake.bookings.set("booking-9", { ...fake.bookings.get("booking-9")!, status: "cancelled" });
      await expect(syncSchedulerAppointment(worker, { businessId, appointmentId, payload: { appointmentId, action: "follow" } })).resolves.toMatchObject({ status: "completed" });
      const [cancelled] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId));
      expect(cancelled?.status).toBe("canceled");
      await expect(syncSchedulerAppointment(worker, { businessId, appointmentId, payload: { appointmentId, action: "cancel" } })).resolves.toMatchObject({ status: "skipped" });
      expect(fake.calls("cancel")).toEqual([]);
      expect(await tx.select().from(notifications).where(eq(notifications.relatedId, appointmentId))).toEqual([]);
    });
  });

  it("moves a Calendly copy by booking the new time first, then cancelling the old booking", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect, link, book } = await seed(tx, "calendly", [{ ...consultation, needsEmail: true }]);
      await link(await connect());
      const startsAt = at(3, 9);
      const later = at(3, 14);
      fake.state.open = [startsAt, later];
      const { appointmentId } = await book(startsAt, { contactEmail: "ana@example.invalid" });
      const moved = await rescheduleSchedulerCopy(worker, { businessId, appointmentId, startsAt: later, change: { source: "caller" } });
      expect(moved).toMatchObject({ appointmentId, startsAt: new Date(later) });
      expect(fake.calls("book").at(-1)).toMatchObject({ startsAt: later, attendee: { name: "Ana", email: "ana@example.invalid" } });
      const replaced = (await outbox(tx, businessId, "calendar.syncAppointment")).map((message) => message.payload as Record<string, unknown>).find((payload) => payload.action === "cancelReplaced");
      expect(replaced).toEqual({ appointmentId, action: "cancelReplaced", bookingId: "booking-1" });
      await syncSchedulerAppointment(worker, { businessId, appointmentId, payload: replaced! });
      expect(fake.calls("cancel")).toEqual([expect.objectContaining({ bookingId: "booking-1" })]);
      expect(fake.bookings.get("booking-2")?.status).toBe("confirmed");
      // An appointment LobbyStack booked itself is left to the caller to move here.
      expect(await rescheduleSchedulerCopy(worker, { businessId, appointmentId: randomUUID(), startsAt: later, change: { source: "caller" } })).toBeUndefined();
    });
  });

  it("keeps a Calendly move whose answer never came, and cancels the booking it replaced", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect, link, book } = await seed(tx, "calendly", [{ ...consultation, needsEmail: true }]);
      await link(await connect());
      const [startsAt, later] = [at(3, 9), at(3, 14)];
      fake.state.open = [startsAt, later];
      const { appointmentId } = await book(startsAt, { contactEmail: "ana@example.invalid" });
      const move = async () => await rescheduleSchedulerCopy(worker, { businessId, appointmentId, startsAt: later, change: { source: "caller" } });
      const { book: bookThere, getBooking } = fake.scheduler;
      const noAnswer = new SchedulerError("unavailable", "Calendly didn't answer in time.");
      // Before it was asked to book, there is nothing to look for.
      fake.scheduler.getBooking = async () => { throw noAnswer; };
      await expect(move()).rejects.toMatchObject({ reason: "scheduler_unavailable" });
      expect(fake.calls("findBooking")).toEqual([]);
      fake.scheduler.getBooking = getBooking;
      // Asked, and it booked nothing.
      fake.scheduler.book = async () => { throw noAnswer; };
      await expect(move()).rejects.toMatchObject({ reason: "scheduler_unavailable" });
      fake.scheduler.book = async (input) => { await bookThere(input); throw noAnswer; };
      await expect(move()).resolves.toMatchObject({ appointmentId, startsAt: new Date(later) });
      expect(fake.calls("findBooking").at(-1)).toMatchObject({ startsAt: later, attendee: { name: "Ana", email: "ana@example.invalid" } });
      for (const message of await outbox(tx, businessId, "calendar.syncAppointment")) await syncSchedulerAppointment(worker, { businessId, appointmentId, payload: message.payload as Record<string, unknown> });
      expect([...fake.bookings.values()].map((booking) => [booking.id, booking.status])).toEqual([["booking-1", "cancelled"], ["booking-2", "confirmed"]]);
    });
  });

  it("leaves an appointment booked before its service was linked for the team to move", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, fake, worker, connect, link } = await seed(tx);
      await openDaily(tx, businessId);
      await tx.update(businesses).set({ appointmentChangePolicy: { enabled: true, allowCancel: true, allowReschedule: true, verificationMode: "phone_match_and_facts" } }).where(eq(businesses.id, businessId));
      const { appointmentId } = await bookAppointment(worker, { businessId, serviceId, startsAt: at(2, 10), timezone, contactPhone: "+14165550100", contactName: "Ana", sourceChannel: "voice" });
      const connectionId = await connect();
      await link(connectionId);
      const verification = await createAppointmentChangeVerification(worker, { businessId, appointmentId, callerPhone: "+14165550100", action: "reschedule", appointmentStartsAt: at(2, 10) });
      // Free by the business's own hours, though Cal.com, which decides this service's times now, doesn't offer it.
      const move = async (callerPhone = "+14165550100") => await rescheduleForCaller(worker, { businessId, callerPhone, appointmentId, startsAt: at(3, 14), verificationId: verification!.verificationId, finalConfirmation: true });
      expect(await move()).toMatchObject({ ok: false, unavailableReason: "scheduler_unavailable" });
      expect(await move("+14165550199")).toEqual({ ok: false, reason: "The appointment could not be verified." });
      // Trying again later wouldn't help an API client, so it hears what would.
      const caller = { businessId, apiKeyId: randomUUID() };
      await expect(rescheduleAppointmentForApi(worker, caller, appointmentId, { starts_at: at(3, 14) })).rejects.toMatchObject({ status: 409, code: "conflict", message: expect.stringContaining("Cancel it and book a new one instead.") });
      const startsAt = async () => (await tx.select({ startsAt: appointments.startsAt }).from(appointments).where(eq(appointments.id, appointmentId)))[0]?.startsAt.toISOString();
      expect(await startsAt()).toBe(at(2, 10));
      expect(fake.asked.filter((item) => item.call !== "createWebhook")).toEqual([]);
      // The service books here again, and the same verification moves it.
      await link(connectionId, null);
      expect(await move()).toMatchObject({ ok: true });
      expect(await startsAt()).toBe(at(3, 14));
    });
  });

  it("cancels the scheduler's booking when the API request that made it doesn't commit, and keeps it when it does", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, fake, worker, connect, link } = await seed(tx);
      await link(await connect());
      const [startsAt, later] = [at(1, 9), at(1, 10)];
      fake.state.open = [startsAt, later];
      const booking = (time: string) => ({ businessId, serviceId, startsAt: time, timezone, contactPhone: "+14165550100", contactName: "Ana", sourceChannel: "api" });
      await failedApiRequest(worker, businessId, async (transactional) => await bookAppointment(transactional, booking(startsAt)));
      expect(fake.calls("book")).toEqual([expect.objectContaining({ startsAt })]);
      expect(fake.calls("cancel")).toEqual([expect.objectContaining({ bookingId: "booking-1" })]);
      expect(fake.bookings.get("booking-1")?.status).toBe("cancelled");
      expect(await tx.select().from(appointments).where(eq(appointments.businessId, businessId))).toEqual([]);

      const scope = { businessId, apiKeyId: "api-key", operation: "test", key: randomUUID() };
      await runIdempotent(worker, scope, "hash", async (transactional) => ({ status: 201, body: await bookAppointment(transactional, booking(later)) }));
      expect(fake.calls("cancel")).toHaveLength(1);
      expect(fake.bookings.get("booking-2")?.status).toBe("confirmed");
    });
  });

  it("books for an API request on the connection its transaction holds, and takes another only to renew the token or to undo", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, fake, worker, connect, link } = await seed(tx);
      const connectionId = await connect();
      await link(connectionId);
      fake.state.open = [at(1, 9), at(1, 11), at(1, 13)];
      // Outside the request's transaction, each transaction is another connection of the same pool.
      let others = 0;
      const workerDb = new Proxy(worker.db, { get: (target, property, receiver) => { if (property === "transaction") others += 1; return Reflect.get(target, property, receiver) as unknown; } });
      const booking = (startsAt: string) => ({ businessId, serviceId, startsAt, timezone, contactPhone: "+14165550100", contactName: "Ana", sourceChannel: "api" });
      const request = async (startsAt: string) => await runIdempotent({ ...worker, workerDb }, { businessId, apiKeyId: "api-key", operation: "test", key: startsAt }, "hash", async (transactional) => ({ status: 201, body: await bookAppointment(transactional, booking(startsAt)) }));
      await request(at(1, 9));
      expect(fake.calls("book")).toHaveLength(1);
      expect(others).toBe(0);

      // Its transaction is over when a failed request's booking is cancelled.
      await failedApiRequest({ ...worker, workerDb }, businessId, async (transactional) => await bookAppointment(transactional, booking(at(1, 11))));
      expect(fake.calls("cancel")).toEqual([expect.objectContaining({ bookingId: "booking-2" })]);
      expect(others).toBe(1);

      // A renewed token replaces one the scheduler no longer takes, so it's kept even when the request fails.
      await tx.update(schedulerConnections).set({ tokenExpiresAt: new Date(Date.now() + 30_000) }).where(eq(schedulerConnections.id, connectionId));
      await failedApiRequest({ ...worker, workerDb }, businessId, async (transactional) => await bookAppointment(transactional, booking(at(1, 13))));
      expect(fake.bookings.get("booking-3")?.status).toBe("cancelled");
      expect(await tx.select({ access: schedulerConnections.encryptedAccessToken, refresh: schedulerConnections.encryptedRefreshToken }).from(schedulerConnections).where(eq(schedulerConnections.id, connectionId))).toEqual([{ access: "sealed:access-2", refresh: "sealed:refresh-2" }]);
    });
  });

  // docs/features/calendar-integrations.md: an API request that names a contact books with the contact's email.
  it("books an API request that names a contact with the contact's email, unless the request gives one", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, fake, worker, connect, link } = await seed(tx, "calendly", [{ ...consultation, needsEmail: true }]);
      await link(await connect());
      const [first, second, third] = [at(1, 9), at(1, 10), at(1, 11)];
      fake.state.open = [first, second, third];
      const caller = { businessId, apiKeyId: randomUUID() };
      const [withEmail] = await tx.insert(contacts).values({ businessId, name: "Ana", phone: "+14165550100", email: "ana@example.invalid" }).returning({ id: contacts.id });
      await createAppointmentForApi(worker, caller, { service_id: serviceId, starts_at: first, contact_id: withEmail!.id });
      expect(fake.calls("book").at(-1)).toMatchObject({ startsAt: first, attendee: { name: "Ana", email: "ana@example.invalid" } });
      await createAppointmentForApi(worker, caller, { service_id: serviceId, starts_at: second, contact_id: withEmail!.id, contact_email: "ana.work@example.invalid" });
      expect(fake.calls("book").at(-1)).toMatchObject({ startsAt: second, attendee: { email: "ana.work@example.invalid" } });
      // A contact with no email still needs one in the request.
      const [withoutEmail] = await tx.insert(contacts).values({ businessId, name: "Bo", phone: "+14165550101" }).returning({ id: contacts.id });
      await expect(createAppointmentForApi(worker, caller, { service_id: serviceId, starts_at: third, contact_id: withoutEmail!.id })).rejects.toMatchObject({ status: 400, code: "invalid_request" });
    });
  });

  it("cancels the new Calendly booking when the copy can't take the move, so the person keeps the old one", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect, link, book } = await seed(tx, "calendly", [{ ...consultation, needsEmail: true }]);
      await link(await connect());
      const [startsAt, later] = [at(3, 9), at(3, 14)];
      fake.state.open = [startsAt, later];
      const { appointmentId } = await book(startsAt, { contactEmail: "ana@example.invalid" });
      const refusing: DomainContext = { ...worker, db: refusingWrites(worker.db, appointments) };
      await expect(rescheduleSchedulerCopy(refusing, { businessId, appointmentId, startsAt: later, change: { source: "caller" } })).rejects.toThrow("The database refused the change.");
      expect(fake.calls("book").at(-1)).toMatchObject({ startsAt: later });
      expect(fake.calls("cancel")).toEqual([expect.objectContaining({ bookingId: "booking-2" })]);
      expect(fake.bookings.get("booking-1")?.status).toBe("confirmed");
      const [copy] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId));
      expect(copy?.startsAt.toISOString()).toBe(startsAt);
      expect((await outbox(tx, businessId, "calendar.syncAppointment")).filter((message) => (message.payload as { action?: string }).action === "cancelReplaced")).toEqual([]);
    });
  });

  it("logs a booking it can neither keep nor cancel in the scheduler, without naming the person", async () => {
    const written = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const lines = () => written.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>).filter((line) => line.message === "scheduler.cancel_failed");
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, fake, worker, connect, link, book } = await seed(tx, "calendly", [{ ...consultation, needsEmail: true }]);
      const connectionId = await connect();
      await link(connectionId);
      const [startsAt, later] = [at(3, 9), at(3, 14)];
      fake.state.open = [startsAt, later];
      const { appointmentId } = await book(startsAt, { contactEmail: "ana@example.invalid" });
      fake.scheduler.cancel = async () => { throw new SchedulerError("unavailable", "Calendly didn't answer."); };
      await expect(rescheduleSchedulerCopy({ ...worker, db: refusingWrites(worker.db, appointments) }, { businessId, appointmentId, startsAt: later, change: { source: "caller" } })).rejects.toThrow("The database refused the change.");
      const failed = { level: "error", message: "scheduler.cancel_failed", businessId, connectionId, error: "Calendly didn't answer." };
      expect(lines()).toEqual([{ ...failed, bookingId: "booking-2" }]);

      const latest = at(4, 9);
      fake.state.open = [latest];
      await expect(bookAppointment({ ...worker, db: refusingWrites(worker.db, schedulerBookings) }, { businessId, serviceId, startsAt: latest, timezone, contactPhone: "+14165550101", contactName: "Bo", contactEmail: "bo@example.invalid", sourceChannel: "voice" })).rejects.toThrow("The database refused the change.");
      expect(lines().slice(1)).toEqual([{ ...failed, bookingId: "booking-3" }]);
    });
  });

  it("cancels Calendly's new booking when the API request that moved it doesn't commit, and leaves Cal.com's move for the copy to follow", async () => {
    await rollbackTest(async (tx) => {
      const calendly = await seed(tx, "calendly", [{ ...consultation, needsEmail: true }]);
      await calendly.link(await calendly.connect());
      const [startsAt, later] = [at(3, 9), at(3, 14)];
      calendly.fake.state.open = [startsAt, later];
      const first = await calendly.book(startsAt, { contactEmail: "ana@example.invalid" });
      await failedApiRequest(calendly.worker, calendly.businessId, async (transactional) => await rescheduleSchedulerCopy(transactional, { businessId: calendly.businessId, appointmentId: first.appointmentId, startsAt: later, change: { source: "caller" } }));
      expect(calendly.fake.calls("cancel")).toEqual([expect.objectContaining({ bookingId: "booking-2" })]);
      expect(calendly.fake.bookings.get("booking-1")?.status).toBe("confirmed");
      const [kept] = await tx.select().from(appointments).where(eq(appointments.id, first.appointmentId));
      expect(kept?.startsAt.toISOString()).toBe(startsAt);

      // Cal.com moved the booking in place: undoing it would leave the person with none.
      const calcom = await seed(tx);
      await calcom.link(await calcom.connect());
      calcom.fake.state.open = [startsAt, later];
      const second = await calcom.book(startsAt);
      await failedApiRequest(calcom.worker, calcom.businessId, async (transactional) => await rescheduleSchedulerCopy(transactional, { businessId: calcom.businessId, appointmentId: second.appointmentId, startsAt: later, change: { source: "caller" } }));
      expect(calcom.fake.calls("cancel")).toEqual([]);
      await syncSchedulerAppointment(calcom.worker, { businessId: calcom.businessId, appointmentId: second.appointmentId, payload: { appointmentId: second.appointmentId, action: "follow" } });
      const [followed] = await tx.select().from(appointments).where(eq(appointments.id, second.appointmentId));
      expect(followed?.startsAt.toISOString()).toBe(later);
    });
  });

  it("refuses a move as the scheduler not answering, not as a time that's taken", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect, link, book } = await seed(tx);
      await link(await connect());
      const [startsAt, later] = [at(2, 9), at(2, 13)];
      fake.state.open = [startsAt, later];
      const { appointmentId } = await book(startsAt);
      fake.scheduler.listOpenTimes = async () => { throw new SchedulerError("unavailable", "Cal.com didn't answer."); };
      const refusal = await rescheduleSchedulerCopy(worker, { businessId, appointmentId, startsAt: later, change: { source: "caller" } }).catch((error: unknown) => error);
      expect(refusal).toMatchObject({ reason: "scheduler_unavailable" });
      expect((refusal as Error).message).not.toMatch(/no longer available/);
    });
  });

  it("reads upcoming copies again every six hours, spaced out, and sets up a missing webhook", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect, link, book } = await seed(tx);
      const connectionId = await connect();
      await link(connectionId);
      fake.state.open = [at(1, 9), at(1, 10)];
      const first = await book(at(1, 9));
      const second = await book(at(1, 10));
      await tx.update(schedulerConnections).set({ webhookId: null }).where(eq(schedulerConnections.id, connectionId));
      const now = new Date();
      expect(await repairSchedulerConnections(worker, { businessId, now })).toBe(2);
      const queued = (await outbox(tx, businessId, "calendar.syncAppointment")).filter((message) => message.dedupeKey.includes(":scheduler:repair:"));
      expect(queued.map((message) => message.aggregateId).sort()).toEqual([first.appointmentId, second.appointmentId].sort());
      expect(Math.abs(queued[0]!.availableAt.getTime() - queued[1]!.availableAt.getTime())).toBe(3000);
      expect(fake.calls("createWebhook")).toHaveLength(2);
      expect(await repairSchedulerConnections(worker, { businessId, now: new Date(now.getTime() + 60 * 60_000) })).toBe(0);
    });
  });

  it("subscribes again every six hours when the scheduler turned the webhook off, and leaves one that works or can't be read", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect } = await seed(tx, "calendly");
      const connectionId = await connect();
      let hours = 0;
      const checked = async () => {
        await repairSchedulerConnections(worker, { businessId, now: new Date(Date.now() + (hours += 7) * 3_600_000) });
        return (await tx.select({ webhookId: schedulerConnections.webhookId }).from(schedulerConnections).where(eq(schedulerConnections.id, connectionId)))[0]?.webhookId;
      };
      expect(await checked()).toBe("hook-1");
      fake.scheduler.isWebhookActive = async () => { throw new SchedulerError("unavailable", "Calendly didn't answer."); };
      expect(await checked()).toBe("hook-1");
      fake.scheduler.isWebhookActive = async (input) => input.webhookId !== "hook-1";
      expect(await checked()).toBe("hook-2");
      // The one that was turned off still holds the address, so it goes first.
      expect(fake.asked.map((item) => item.call)).toEqual(["createWebhook", "deleteWebhook", "createWebhook"]);
      expect(await checked()).toBe("hook-2");
    });
  });

  it("reads linked event types again every six hours, and tells the team once about one that can't be booked any more", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, fake, worker, connect, link } = await seed(tx);
      const connectionId = await connect();
      await link(connectionId);
      let hours = 0;
      const check = async () => await repairSchedulerConnections(worker, { businessId, now: new Date(Date.now() + (hours += 7) * 3_600_000) });
      const linked = async () => (await tx.select({ eventTypeName: schedulerServiceLinks.eventTypeName, durationMinutes: schedulerServiceLinks.durationMinutes, needsEmail: schedulerServiceLinks.needsEmail, bookingUrl: schedulerServiceLinks.bookingUrl, details: schedulerServiceLinks.details }).from(schedulerServiceLinks).where(eq(schedulerServiceLinks.businessId, businessId)))[0];
      const longer: SchedulerEventType = { ...consultation, name: "Long consultation", durationMinutes: 60, needsEmail: true, bookingUrl: "https://cal.example/long", details: { location: { kind: "attendeePhone", callerPhone: true } } };
      const kept = { eventTypeName: "Long consultation", durationMinutes: 60, needsEmail: true, bookingUrl: "https://cal.example/long", details: longer.details };
      fake.scheduler.listEventTypes = async () => [paid, longer];
      await check();
      expect(await linked()).toEqual(kept);
      // An answer that never came says nothing about the event types.
      fake.scheduler.listEventTypes = async () => { throw new SchedulerError("unavailable", "Cal.com didn't answer."); };
      await check();
      expect(await alerts(tx, businessId)).toEqual([]);

      // Gone: the team hears once, however often the check finds it gone.
      fake.scheduler.listEventTypes = async () => [paid];
      await check();
      await check();
      const gone = { subject: '"Long consultation" can\'t be booked in Cal.com', body: 'The event type "Long consultation" was deleted or turned off in Cal.com. Until that is fixed there, or another event type is linked in Integrations, people who ask for Consultation may have to leave a request instead of booking.' };
      expect(await alerts(tx, businessId)).toEqual([gone]);
      expect(await linked()).toEqual(kept);

      // Back, then changed to one the host must confirm: that's news again.
      fake.scheduler.listEventTypes = async () => [longer];
      await check();
      fake.scheduler.listEventTypes = async () => [{ ...longer, unsupported: "confirmation" }];
      await check();
      await check();
      const heard = await alerts(tx, businessId);
      expect(heard).toHaveLength(2);
      expect(heard).toContainEqual({ subject: gone.subject, body: expect.stringMatching(/^LobbyStack can't book the event type "Long consultation" in Cal\.com any more: the host confirms each booking first\. /) });

      // Nobody asks for a service that is turned off.
      fake.scheduler.listEventTypes = async () => [longer];
      await check();
      await tx.update(services).set({ active: false }).where(eq(services.id, serviceId));
      fake.scheduler.listEventTypes = async () => [];
      await check();
      expect(await alerts(tx, businessId)).toHaveLength(2);
    });
  });

  it("tells customers a linked service's length as its event type has it, and again once that changed there", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect, link } = await seed(tx);
      await tx.insert(businessPublicProfiles).values({ businessId, published: true });
      const lengths = async () => Object.fromEntries((await getPublicBusinessProfile(worker, { slug: businessId }))!.services!.map((service) => [service.name, service.durationMinutes]));
      expect(await lengths()).toEqual({ Cleaning: 30, Consultation: 30 });
      await link(await connect());
      expect(await lengths()).toEqual({ Cleaning: 30, Consultation: 45 });
      // The receptionist reads the snapshot, so only a new length needs a new one.
      let hours = 0;
      const check = async () => {
        const before = (await outbox(tx, businessId, "snapshot.refresh")).length;
        await repairSchedulerConnections(worker, { businessId, now: new Date(Date.now() + (hours += 7) * 3_600_000) });
        return (await outbox(tx, businessId, "snapshot.refresh")).length - before;
      };
      expect(await check()).toBe(0);
      fake.scheduler.listEventTypes = async () => [{ ...consultation, durationMinutes: 60 }];
      expect(await check()).toBe(1);
      expect(await lengths()).toEqual({ Cleaning: 30, Consultation: 60 });
    });
  });

  it("tells the team in one alert about event types that broke by the same check, as after an empty answer", async () => {
    await rollbackTest(async (tx) => {
      const types = ["Color", "Facial", "Haircut", "Massage", "Nails", "Shave"].map((name) => ({ ...consultation, id: `event-${name}`, name }));
      const { businessId, userId, fake, worker, dashboard, connect } = await seed(tx, "calcom", types);
      const connectionId = await connect();
      const linked = await tx.insert(services).values(types.map(({ name }) => ({ businessId, name: `${name} visit`, slug: name, durationMinutes: 30 }))).returning();
      await saveSchedulerLinks(dashboard, { userId, businessId, connectionId, links: linked.map(({ id, slug }) => ({ serviceId: id, eventTypeId: `event-${slug}` })) });
      let hours = 0;
      const check = async (answer: SchedulerEventType[]) => {
        fake.scheduler.listEventTypes = async () => answer;
        await repairSchedulerConnections(worker, { businessId, now: new Date(Date.now() + (hours += 7) * 3_600_000) });
      };
      await check(types);
      await check([]);
      await check([]);
      const first = { subject: "6 event types can't be booked in Cal.com", body: "These event types were deleted, turned off or changed in Cal.com: Color, Facial, Haircut, Massage, Nails, and 1 more. Until that is fixed there, or another event type is linked in Integrations, people who ask for Color visit, Facial visit, Haircut visit, Massage visit, Nails visit, and 1 more may have to leave a request instead of booking." };
      expect(await alerts(tx, businessId)).toEqual([first]);

      // All but one are back, which is no news. Then another breaks, and only that one is told.
      await check(types.slice(1));
      expect(await alerts(tx, businessId)).toEqual([first]);
      await check(types.slice(1, 5));
      expect(await alerts(tx, businessId)).toHaveLength(2);
      expect(await alerts(tx, businessId)).toContainEqual({ subject: '"Shave" can\'t be booked in Cal.com', body: expect.stringContaining("people who ask for Shave visit may have to") });

      // A service that is off is no news. Its event type's end is told once it's on again, although the check that found it told of another's.
      const nails = async (active: boolean) => await tx.update(services).set({ active }).where(and(eq(services.businessId, businessId), eq(services.slug, "Nails")));
      await nails(false);
      await check(types.slice(1, 3));
      expect(await alerts(tx, businessId)).toHaveLength(3);
      expect(await alerts(tx, businessId)).toContainEqual({ subject: '"Massage" can\'t be booked in Cal.com', body: expect.stringContaining("people who ask for Massage visit may have to") });
      await nails(true);
      await check(types.slice(1, 3));
      await check(types.slice(1, 3));
      expect(await alerts(tx, businessId)).toHaveLength(4);
      expect(await alerts(tx, businessId)).toContainEqual({ subject: '"Nails" can\'t be booked in Cal.com', body: expect.stringContaining("people who ask for Nails visit may have to") });
    });
  });

  it("takes the request when the host must still confirm the booking, and cancels it there", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect, link } = await seed(tx);
      await link(await connect());
      const startsAt = at(2, 10);
      fake.state.open = [startsAt];
      // "Requires confirmation" was turned on in Cal.com after the service was linked.
      const bookThere = fake.scheduler.book;
      fake.scheduler.book = async (input) => ({ ...await bookThere(input), status: "pending" });
      await expect(bookForCaller(worker, { businessId, serviceName: "Consultation", startsAt, timezone, contactPhone: "+14165550100", contactName: "Ana", channel: "voice" })).resolves.toMatchObject({ ok: false, unavailableReason: "scheduler_unavailable" });
      expect(fake.calls("cancel")).toEqual([expect.objectContaining({ bookingId: "booking-1" })]);
      expect(await tx.select().from(appointments).where(eq(appointments.businessId, businessId))).toEqual([]);
    });
  });

  it("refuses event types it can't book, keeps an account's links when it connects again, and unlinks them when it leaves", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, serviceId, fake, dashboard, app, connect, link } = await seed(tx);
      const connectionId = await connect();
      await expect(link(connectionId, paid.id)).rejects.toMatchObject({ status: 400, message: 'LobbyStack can\'t book "Paid session": it takes a payment.' });
      await link(connectionId);
      const options = await schedulerLinkOptions(dashboard, { userId, businessId, connectionId });
      expect(options.services.find((service) => service.id === serviceId)?.link).toEqual({ connectionId, eventTypeId: consultation.id });
      // Connecting the same account again keeps its links and swaps its webhook for one with a new secret.
      expect(await connect()).toBe(connectionId);
      expect(await tx.select().from(schedulerServiceLinks).where(eq(schedulerServiceLinks.connectionId, connectionId))).toHaveLength(1);
      expect(fake.calls("deleteWebhook").map((call) => call.webhookId)).toEqual(["hook-1"]);

      // Another account takes the business's place with Cal.com; the old one's links and webhook go with it.
      fake.state.account = "account-2";
      const replacement = await connect();
      expect(replacement).not.toBe(connectionId);
      expect(fake.calls("deleteWebhook").map((call) => call.webhookId)).toEqual(["hook-1", "hook-2"]);
      expect(await tx.select().from(schedulerServiceLinks).where(eq(schedulerServiceLinks.businessId, businessId))).toEqual([]);
      expect((await listSchedulerConnections(app, { userId, businessId })).map((connection) => connection.id)).toEqual([replacement]);

      await link(replacement);
      await disconnectScheduler(dashboard, { userId, businessId, connectionId: replacement });
      expect(fake.calls("deleteWebhook").map((call) => call.webhookId)).toEqual(["hook-1", "hook-2", "hook-3"]);
      const [ended] = await tx.select().from(schedulerConnections).where(eq(schedulerConnections.id, replacement));
      expect(ended).toMatchObject({ status: "disconnected", encryptedAccessToken: null, encryptedRefreshToken: null, encryptedWebhookSecret: null, webhookId: null });
      expect(await tx.select().from(schedulerServiceLinks).where(eq(schedulerServiceLinks.businessId, businessId))).toEqual([]);
      expect(await listSchedulerConnections(app, { userId, businessId })).toEqual([]);
    });
  });

  it("names the deployment, not LobbyStack, in what the scheduler's people and the team read", async () => {
    await rollbackTest(async (tx) => {
      await tx.insert(deploymentBranding).values({ appName: "Front Desk" }).onConflictDoUpdate({ target: deploymentBranding.id, set: { appName: "Front Desk" } });
      forgetCachedDeploymentAppName();
      const asking: SchedulerEventType = { ...consultation, id: "event-asking", name: "Intake", unsupported: "questions" };
      const { businessId, userId, fake, app, worker, connect, link, book } = await seed(tx, "calcom", [consultation, asking]);
      const connectionId = await connect();
      await expect(link(connectionId, asking.id)).rejects.toMatchObject({ status: 400, message: 'Front Desk can\'t book "Intake": it asks a required question Front Desk can\'t answer.' });
      await link(connectionId);
      fake.state.open = [at(2, 10), at(2, 14)];
      const { appointmentId } = await book(at(2, 10));
      await rescheduleSchedulerCopy(worker, { businessId, appointmentId, startsAt: at(2, 14), change: { source: "caller" } });
      expect(fake.calls("reschedule")).toEqual([expect.objectContaining({ reason: "Moved through Front Desk." })]);
      await cancelAppointment(app, { userId, businessId, appointmentId });
      await syncSchedulerAppointment(worker, { businessId, appointmentId, payload: { appointmentId, action: "cancel" } });
      expect(fake.calls("cancel")).toEqual([expect.objectContaining({ reason: "Cancelled through Front Desk." })]);
      const refused = async () => { throw new SchedulerError("reconnect", "Cal.com booking failed with status 401.", 401); };
      fake.scheduler.book = refused;
      fake.scheduler.refreshAccessToken = refused;
      await expect(book(at(2, 10))).rejects.toMatchObject({ reason: "scheduler_unavailable" });
      expect(await alerts(tx, businessId)).toEqual([{ subject: "Cal.com needs to be connected again", body: expect.stringMatching(/^Cal\.com refused Front Desk's access, /) }]);
    });
  });

  it("disconnects the calendars and schedulers of whoever hands the business over, and no one else's", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, fake, app, connect, link, book } = await seed(tx);
      await openDaily(tx, businessId);
      await link(await connect());
      await tx.insert(schedulerConnections).values({ businessId, provider: "calendly", connectedByUserId: userId, externalAccountId: "account-1", encryptedAccessToken: "sealed:access", encryptedRefreshToken: "sealed:refresh" });
      await tx.insert(calendarConnections).values((["google", "microsoft"] as const).map((provider) => ({ businessId, ownerUserId: userId, provider, externalAccountId: `${provider}-${businessId}`, encryptedAccessToken: "access", encryptedRefreshToken: "refresh", status: "connected" as const })));
      const account = async () => {
        const id = randomUUID();
        await tx.insert(users).values({ id, email: `${id}@example.invalid`, normalizedEmail: `${id}@example.invalid` });
        return id;
      };
      const handOver = async (sender: string) => {
        const owner = await account();
        const email = `${owner}@example.invalid`;
        const tokenHash = randomUUID();
        await tx.insert(businessInvitations).values({ businessId, invitedByUserId: sender, email, normalizedEmail: email, role: "business_owner", tokenHash, transfersOwnership: true, expiresAt: new Date(Date.now() + 86_400_000) });
        return (await acceptInvitation(app, { userId: owner, tokenHash, email, emailVerified: true })).turnedOff;
      };
      const connections = async () => [
        ...await tx.select({ status: schedulerConnections.status, token: schedulerConnections.encryptedRefreshToken }).from(schedulerConnections).where(eq(schedulerConnections.businessId, businessId)),
        ...await tx.select({ status: calendarConnections.status, token: calendarConnections.encryptedRefreshToken }).from(calendarConnections).where(eq(calendarConnections.businessId, businessId)),
      ];
      const partner = await account();
      await tx.insert(businessMemberships).values({ businessId, userId: partner, role: "business_owner" });
      expect(await handOver(partner)).toEqual({ webhookEndpoints: 0, calendarConnections: 0 });
      expect((await connections()).map((connection) => connection.status)).toEqual(["connected", "connected", "connected", "connected"]);

      expect(await handOver(userId)).toEqual({ webhookEndpoints: 0, calendarConnections: 4 });
      expect(await connections()).toEqual(Array.from({ length: 4 }, () => ({ status: "disconnected", token: null })));
      const audits = await tx.select({ eventType: auditLogs.eventType, payload: auditLogs.payload }).from(auditLogs).where(and(eq(auditLogs.businessId, businessId), like(auditLogs.eventType, "%_connection.disconnected")));
      expect(audits.map((audit) => `${audit.eventType} ${JSON.stringify(audit.payload)}`).sort()).toEqual([
        'calendar_connection.disconnected {"reason":"handover","provider":"google"}',
        'calendar_connection.disconnected {"reason":"handover","provider":"microsoft"}',
        'scheduler_connection.disconnected {"reason":"handover","provider":"calcom"}',
        'scheduler_connection.disconnected {"reason":"handover","provider":"calendly"}',
      ]);
      // The service books here again, and the caller's details go nowhere else.
      expect(await book(at(2, 10))).not.toHaveProperty("bookedIn");
      expect(fake.calls("book")).toEqual([]);
    });
  });

  it("books nowhere for a linked service that was turned off", async () => {
    await rollbackTest(async (tx) => {
      const { serviceId, fake, connect, link, book } = await seed(tx);
      await link(await connect());
      const startsAt = at(1, 9);
      fake.state.open = [startsAt];
      await tx.update(services).set({ active: false }).where(eq(services.id, serviceId));
      await expect(book(startsAt)).rejects.toThrow("Service is not available.");
      expect(fake.calls("book")).toEqual([]);
    });
  });

  it("keeps the booking a scheduler made although its answer never came", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, fake, app, connect, link, book } = await seed(tx);
      await link(await connect());
      const startsAt = at(1, 10);
      fake.state.open = [startsAt];
      const bookThere = fake.scheduler.book;
      fake.scheduler.book = async (input) => { await bookThere(input); throw new SchedulerError("unavailable", "Cal.com didn't answer in time."); };
      const booked = await book(startsAt);
      expect(booked).toMatchObject({ bookedIn: "calcom" });
      expect(fake.calls("findBooking")).toEqual([expect.objectContaining({ eventTypeId: consultation.id, startsAt, attendee: { name: "Ana" } })]);
      expect(await tx.select({ id: schedulerBookings.externalBookingId }).from(schedulerBookings).where(eq(schedulerBookings.appointmentId, booked.appointmentId))).toEqual([{ id: "booking-1" }]);
      // A booking a copy already holds is never taken for another, as one the team cancelled here before the scheduler heard of it.
      await cancelAppointment(app, { userId, businessId, appointmentId: booked.appointmentId });
      fake.state.open = [startsAt];
      fake.scheduler.book = async () => { throw new SchedulerError("unavailable", "Cal.com didn't answer in time."); };
      await expect(book(startsAt)).rejects.toMatchObject({ reason: "scheduler_unavailable" });
    });
  });

  it("asks the scheduler again once it booked, so a time just taken isn't offered from memory", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, fake, worker, connect, link, book } = await seed(tx);
      await link(await connect());
      const [nine, ten] = [at(1, 9), at(1, 10)];
      fake.state.open = [nine, ten];
      expect((await checkAvailability(worker, { businessId, serviceId, startsAt: nine, timezone })).slots).toHaveLength(1);
      await book(nine);
      expect(await checkAvailability(worker, { businessId, serviceId, startsAt: nine, timezone })).toEqual({ slots: [], reason: "taken" });
      expect((await checkAvailability(worker, { businessId, serviceId, startsAt: ten, timezone })).slots).toHaveLength(1);
    });
  });

  it("asks a scheduler that doesn't answer for the public page's next opening once a minute, not on every view", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, fake, worker, connect, link } = await seed(tx);
      await link(await connect());
      const view = async () => await cachedNextOpening(worker, { businessId, serviceId, durationMinutes: 30, timezone, hours: [] });
      const { listOpenTimes } = fake.scheduler;
      let asked = 0;
      fake.scheduler.listOpenTimes = async () => { asked += 1; throw new SchedulerError("unavailable", "Cal.com didn't answer."); };
      expect([await view(), await view(), await view()]).toEqual([null, null, null]);
      expect(asked).toBe(1);
      fake.scheduler.listOpenTimes = listOpenTimes;
      fake.state.open = [at(1, 9)];
      expect(await view()).toBeNull();
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
      expect(await view()).toBe(fake.state.open[0]);
    });
  });

  it("counts a scheduler's bookings as the one staff member's time, also after a disconnect", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, serviceId, nativeServiceId, fake, app, worker, dashboard, connect, link, book } = await seed(tx);
      await openDaily(tx, businessId);
      const connectionId = await connect();
      await link(connectionId);
      fake.state.open = [at(2, 10), at(2, 14)];
      const morning = await book(at(2, 10));
      await book(at(2, 14));
      const check = async (startsAt: string, service = nativeServiceId) => (await checkAvailability(worker, { businessId, serviceId: service, startsAt, timezone })).reason ?? "open";
      // The copy lasts the event type's 45 minutes.
      expect([await check(at(2, 9, 30)), await check(at(2, 10)), await check(at(2, 10, 30)), await check(at(2, 11))]).toEqual(["open", "taken", "taken", "open"]);
      await expect(bookAppointment(worker, { businessId, serviceId: nativeServiceId, startsAt: at(2, 10, 30), timezone, contactPhone: "+14165550101", contactName: "Bo", sourceChannel: "voice" })).rejects.toMatchObject({ reason: "taken" });
      await cancelAppointment(app, { userId, businessId, appointmentId: morning.appointmentId });
      expect(await check(at(2, 10))).toBe("open");

      // Disconnected: the service books here again, around what the scheduler still holds.
      await disconnectScheduler(dashboard, { userId, businessId, connectionId });
      expect([await check(at(2, 14), serviceId), await check(at(2, 15), serviceId)]).toEqual(["taken", "open"]);
      // With a second person nobody here knows whose booking it is.
      await tx.insert(staff).values({ businessId, name: "Alex", timezone });
      expect(await check(at(2, 14), serviceId)).toBe("open");
    });
  });

  it("leaves out the scheduler's times that the one staff member's own appointments hold", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, serviceId, nativeServiceId, fake, worker, connect, link, book } = await seed(tx);
      await openDaily(tx, businessId);
      await link(await connect());
      await bookAppointment(worker, { businessId, serviceId: nativeServiceId, startsAt: at(2, 10), timezone, contactPhone: "+14165550101", contactName: "Bo", sourceChannel: "voice" });
      const date = DateTime.fromISO(at(2, 10)).setZone(timezone).toISODate()!;
      const offered = async () => (await getAvailabilityForApi(worker, { businessId, apiKeyId: randomUUID() }, { serviceId, startDate: date })).map((slot) => slot.starts_at);
      // 9:30 goes too: the event type's 45 minutes would run into 10:00.
      fake.state.open = [at(2, 9), at(2, 9, 30), at(2, 10), at(2, 10, 30), at(2, 13)];
      expect(await offered()).toEqual([at(2, 9), at(2, 10, 30), at(2, 13)]);
      expect(await findOpenings(worker, { businessId, serviceName: "Consultation", date, timezone, hours: [] })).toMatchObject({ openings: [{ startsAt: at(2, 9) }, { startsAt: at(2, 10, 30) }, { startsAt: at(2, 13) }] });
      expect(await checkAvailability(worker, { businessId, serviceId, startsAt: at(2, 10), timezone })).toEqual({ slots: [], reason: "taken" });
      // A caller who heard the time before it went: the scheduler, which still offers it, isn't asked to book.
      await expect(book(at(2, 9, 30))).rejects.toMatchObject({ reason: "taken" });
      expect(fake.calls("book")).toEqual([]);

      // A copy can move over its own time, and not onto the person's own appointment.
      const { appointmentId } = await book(at(2, 13));
      fake.state.open = [at(2, 9, 30), at(2, 13, 15)];
      const move = async (startsAt: string) => await rescheduleSchedulerCopy(worker, { businessId, appointmentId, startsAt, change: { source: "caller" } });
      await expect(move(at(2, 9, 30))).rejects.toMatchObject({ reason: "taken" });
      await expect(move(at(2, 13, 15))).resolves.toMatchObject({ startsAt: new Date(at(2, 13, 15)) });

      // Another account doesn't know the bookings of the one it replaced.
      fake.state.account = "account-2";
      await link(await connect());
      fake.state.open = [at(2, 10), at(2, 13), at(2, 15)];
      expect(await offered()).toEqual([at(2, 15)]);
      // With a second person nobody here knows who would take it.
      await tx.insert(staff).values({ businessId, name: "Alex", timezone });
      clearSchedulerOpenTimesCache();
      expect(await offered()).toEqual([at(2, 10), at(2, 13), at(2, 15)]);
    });
  });

  // The copies share one staff entry, which holds one appointment at a time: a second one would be booked there, then cancelled.
  it("leaves out a time another host is already booked for, however many people the business has", async () => {
    await rollbackTest(async (tx) => {
      const [haircut, color] = [{ ...consultation, id: "event-haircut", name: "Haircut with Anna" }, { ...consultation, id: "event-color", name: "Color with Bea" }];
      const { businessId, userId, serviceId, nativeServiceId, fake, worker, dashboard, connect, book } = await seed(tx, "calcom", [haircut, color]);
      await saveSchedulerLinks(dashboard, { userId, businessId, connectionId: await connect(), links: [{ serviceId, eventTypeId: haircut.id }, { serviceId: nativeServiceId, eventTypeId: color.id }] });
      fake.state.open = [at(2, 10)];
      const { appointmentId } = await book(at(2, 10));
      // Bea is free while Anna is booked, so the scheduler goes on offering the time.
      fake.state.open = [at(2, 10), at(2, 10, 30), at(2, 11)];
      const date = DateTime.fromISO(at(2, 10)).setZone(timezone).toISODate()!;
      const offered = async () => { clearSchedulerOpenTimesCache(); return await findOpenings(worker, { businessId, serviceName: "Cleaning", date, timezone, hours: [] }); };
      const onlyEleven = { openings: [{ startsAt: at(2, 11) }] };
      expect(await offered()).toMatchObject(onlyEleven);
      const ben = { businessId, serviceName: "Cleaning", startsAt: at(2, 10), timezone, contactPhone: "+14165550101", contactName: "Ben", channel: "voice" as const };
      expect(await bookForCaller(worker, ben)).toMatchObject({ ok: false, unavailableReason: "taken" });
      await tx.insert(staff).values({ businessId, name: "Alex", timezone });
      expect(await offered()).toMatchObject(onlyEleven);
      expect(await bookForCaller(worker, ben)).toMatchObject({ ok: false, unavailableReason: "taken" });
      expect([fake.calls("book").length, fake.calls("cancel").length]).toEqual([1, 0]);

      // Anna's own booking can still move over its own time, and Ben gets the time it leaves.
      await expect(rescheduleSchedulerCopy(worker, { businessId, appointmentId, startsAt: at(2, 10, 30), change: { source: "caller" } })).resolves.toMatchObject({ startsAt: new Date(at(2, 10, 30)) });
      fake.state.open = [at(2, 9, 45)];
      expect(await bookForCaller(worker, { ...ben, startsAt: at(2, 9, 45) })).toMatchObject({ ok: true });
    });
  });

  it("asks for an email again when the one heard isn't complete, and leaves one out that isn't needed", async () => {
    await rollbackTest(async (tx) => {
      const needed = await seed(tx, "calendly", [{ ...consultation, needsEmail: true }]);
      await needed.link(await needed.connect());
      const startsAt = at(1, 9);
      needed.fake.state.open = [startsAt];
      const call = { businessId: needed.businessId, serviceName: "Consultation", startsAt, timezone, contactPhone: "+14165550100", contactName: "Ana", channel: "voice" as const };
      await expect(bookForCaller(needed.worker, { ...call, contactEmail: "ana at example dot com" })).resolves.toEqual({ ok: false, reason: "That email address isn't complete, so Calendly can't book with it. Ask for it again, spell it back to confirm it, then book again with contactEmail." });
      expect(needed.fake.calls("book")).toEqual([]);

      const optional = await seed(tx);
      await optional.link(await optional.connect());
      optional.fake.state.open = [startsAt];
      await expect(optional.book(startsAt, { contactEmail: "ana@example" })).resolves.toMatchObject({ bookedIn: "calcom" });
      expect(optional.fake.calls("book")).toEqual([expect.objectContaining({ attendee: { name: "Ana", phone: "+14165550100", timezone } })]);
    });
  });

  it("names the booking being moved when it asks Cal.com for times, and moves a copy once for one verification", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect, link, book } = await seed(tx);
      await link(await connect());
      await tx.update(businesses).set({ appointmentChangePolicy: { enabled: true, allowCancel: true, allowReschedule: true, verificationMode: "phone_match_and_facts" } }).where(eq(businesses.id, businessId));
      const [startsAt, later, latest] = [at(2, 9), at(2, 13), at(2, 15)];
      fake.state.open = [startsAt, later, latest];
      const { appointmentId } = await book(startsAt);
      const verification = await createAppointmentChangeVerification(worker, { businessId, appointmentId, callerPhone: "+14165550100", action: "reschedule", appointmentStartsAt: startsAt });
      expect(verification?.status).toBe("facts_verified");
      // A model's two tool calls at once: the verification moves the booking once.
      const move = async (to: string) => await rescheduleSchedulerCopy(worker, { businessId, appointmentId, startsAt: to, callerPhone: "+14165550100", verificationId: verification!.verificationId, change: { source: "caller" } });
      const [first, second] = await Promise.all([move(later), move(latest)]);
      expect(first).toMatchObject({ appointmentId, startsAt: new Date(later) });
      expect(second).toBeNull();
      expect(fake.calls("reschedule")).toEqual([expect.objectContaining({ bookingId: "booking-1", startsAt: later })]);
      expect(fake.calls("listOpenTimes").at(-1)).toMatchObject({ rescheduleBookingId: "booking-1" });
    });
  });

  it("forgets a webhook it took away when a new one can't be made, so the repair makes one", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect } = await seed(tx);
      const connectionId = await connect();
      const create = fake.scheduler.createWebhook;
      fake.scheduler.createWebhook = async () => { throw new SchedulerError("unavailable", "Cal.com didn't answer."); };
      expect(await connect()).toBe(connectionId);
      expect(fake.calls("deleteWebhook").map((call) => call.webhookId)).toEqual(["hook-1"]);
      const [after] = await tx.select().from(schedulerConnections).where(eq(schedulerConnections.id, connectionId));
      expect(after).toMatchObject({ status: "connected", webhookId: null, encryptedWebhookSecret: null });
      fake.scheduler.createWebhook = create;
      await repairSchedulerConnections(worker, { businessId });
      const [repaired] = await tx.select().from(schedulerConnections).where(eq(schedulerConnections.id, connectionId));
      expect(repaired?.webhookId).toMatch(/^hook-/);
    });
  });

  it("takes a replaced account's webhook away with a renewed token", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, connect } = await seed(tx);
      const connectionId = await connect();
      await tx.update(schedulerConnections).set({ tokenExpiresAt: new Date(Date.now() - 60_000) }).where(eq(schedulerConnections.id, connectionId));
      fake.scheduler.deleteWebhook = async (input) => {
        if (input.accessToken !== "access-2") throw new SchedulerError("reconnect", "Cal.com refused an expired token.");
        fake.asked.push({ call: "deleteWebhook", input: { webhookId: input.webhookId } });
      };
      fake.state.account = "account-2";
      const replacement = await connect();
      expect(replacement).not.toBe(connectionId);
      expect(fake.calls("deleteWebhook")).toEqual([{ webhookId: "hook-1" }]);
      const [old] = await tx.select().from(schedulerConnections).where(eq(schedulerConnections.id, connectionId));
      expect(old).toMatchObject({ status: "disconnected", webhookId: null });
      expect(await tx.select().from(schedulerConnections).where(and(eq(schedulerConnections.businessId, businessId), eq(schedulerConnections.status, "error")))).toEqual([]);
    });
  });

  it("leaves a copy whose scheduler was disconnected to the team to cancel there", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, fake, app, worker, dashboard, connect, link, book } = await seed(tx);
      const connectionId = await connect();
      await link(connectionId);
      const startsAt = at(1, 11);
      fake.state.open = [startsAt];
      const { appointmentId } = await book(startsAt);
      await disconnectScheduler(dashboard, { userId, businessId, connectionId });
      await expect(cancelAppointment(app, { userId, businessId, appointmentId })).resolves.toBe("cancelled");
      await expect(syncSchedulerAppointment(worker, { businessId, appointmentId, payload: { appointmentId, action: "cancel" } })).resolves.toMatchObject({ status: "skipped" });
      expect(fake.calls("cancel")).toEqual([]);
      const [copy] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId));
      expect(copy?.calendarSyncState).toBe("failed");
    });
  });

  it("shows as failed a Calendly move whose old booking can't be cancelled once Calendly was disconnected", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, fake, worker, dashboard, connect, link, book } = await seed(tx, "calendly", [{ ...consultation, needsEmail: true }]);
      const connectionId = await connect();
      await link(connectionId);
      const [startsAt, later] = [at(3, 9), at(3, 14)];
      fake.state.open = [startsAt, later];
      const { appointmentId } = await book(startsAt, { contactEmail: "ana@example.invalid" });
      await rescheduleSchedulerCopy(worker, { businessId, appointmentId, startsAt: later, change: { source: "caller" } });
      const replaced = (await outbox(tx, businessId, "calendar.syncAppointment")).map((message) => message.payload as Record<string, unknown>).find((payload) => payload.action === "cancelReplaced");
      await disconnectScheduler(dashboard, { userId, businessId, connectionId });
      await expect(syncSchedulerAppointment(worker, { businessId, appointmentId, payload: replaced! })).resolves.toMatchObject({ status: "skipped" });
      expect(fake.calls("cancel")).toEqual([]);
      const [copy] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId));
      expect(copy).toMatchObject({ status: "confirmed", calendarSyncState: "failed" });
    });
  });

  it("shows the team the old booking of a Calendly move that can't be cancelled, until a later try cancels it", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, fake, worker, connect, link, book } = await seed(tx, "calendly", [{ ...consultation, needsEmail: true }]);
      await link(await connect());
      const [startsAt, later] = [at(3, 9), at(3, 14)];
      fake.state.open = [startsAt, later];
      const { appointmentId } = await book(startsAt, { contactEmail: "ana@example.invalid" });
      await rescheduleSchedulerCopy(worker, { businessId, appointmentId, startsAt: later, change: { source: "caller" } });
      const replaced = (await outbox(tx, businessId, "calendar.syncAppointment")).map((message) => message.payload as Record<string, unknown>).find((payload) => payload.action === "cancelReplaced")!;
      const shown = async () => (await tx.select({ state: appointments.calendarSyncState }).from(appointments).where(eq(appointments.id, appointmentId)))[0]?.state;
      const cancel = fake.scheduler.cancel;
      // Each failure fails the job, so it runs again. The team hears once.
      for (const failure of [new SchedulerError("unavailable", "Calendly didn't answer."), new SchedulerError("limit", "Calendly cancellation failed with status 429.", 429), new SchedulerError("rejected", "Calendly cancellation failed with status 403.", 403)]) {
        fake.scheduler.cancel = async () => { throw failure; };
        await expect(syncSchedulerAppointment(worker, { businessId, appointmentId, payload: replaced })).rejects.toBe(failure);
        expect(await shown()).toBe("failed");
      }
      expect(await alerts(tx, businessId)).toEqual([{ subject: "Calendar sync failed", body: expect.stringContaining("Calendly didn't cancel the earlier booking of an appointment that was moved.") }]);
      fake.scheduler.cancel = cancel;
      await expect(syncSchedulerAppointment(worker, { businessId, appointmentId, payload: replaced })).resolves.toMatchObject({ status: "completed" });
      expect(fake.bookings.get("booking-1")?.status).toBe("cancelled");
      expect(await shown()).toBe("not_required");
      // A copy whose own cancellation Calendly refused keeps showing that.
      await tx.update(appointments).set({ status: "canceled", calendarSyncState: "failed" }).where(eq(appointments.id, appointmentId));
      await syncSchedulerAppointment(worker, { businessId, appointmentId, payload: replaced });
      expect(await shown()).toBe("failed");
    });
  });

  it("still cancels a cancelled copy's own booking when the old booking of its move couldn't be cancelled", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, fake, app, worker, connect, link, book } = await seed(tx, "calendly", [{ ...consultation, needsEmail: true }]);
      await link(await connect());
      const [startsAt, later] = [at(3, 9), at(3, 14)];
      fake.state.open = [startsAt, later];
      const { appointmentId } = await book(startsAt, { contactEmail: "ana@example.invalid" });
      await rescheduleSchedulerCopy(worker, { businessId, appointmentId, startsAt: later, change: { source: "caller" } });
      await cancelAppointment(app, { userId, businessId, appointmentId });
      const jobs = async () => (await outbox(tx, businessId, "calendar.syncAppointment")).map((message) => ({ key: message.dedupeKey, payload: message.payload as Record<string, unknown> }));
      const replaced = (await jobs()).find(({ payload }) => payload.action === "cancelReplaced")!.payload;
      const cancel = fake.scheduler.cancel;
      fake.scheduler.cancel = async () => { throw new SchedulerError("unavailable", "Calendly didn't answer."); };
      for (let attempt = 0; attempt < 2; attempt += 1) await expect(syncSchedulerAppointment(worker, { businessId, appointmentId, payload: replaced })).rejects.toThrow("Calendly didn't answer.");
      expect(await alerts(tx, businessId)).toEqual([{ subject: "Calendar sync failed", body: expect.stringContaining("Calendly didn't cancel the earlier booking of an appointment that was moved and then cancelled.") }]);

      // The six-hourly check still owes the copy's own cancellation, and the job's next try the old booking's.
      fake.scheduler.cancel = cancel;
      await repairSchedulerConnections(worker, { businessId });
      const owed = (await jobs()).find(({ key }) => key?.includes(":scheduler:repair:"));
      expect(owed?.payload).toMatchObject({ action: "cancel" });
      await syncSchedulerAppointment(worker, { businessId, appointmentId, payload: owed!.payload });
      await syncSchedulerAppointment(worker, { businessId, appointmentId, payload: replaced });
      expect([...fake.bookings.values()].map((booking) => booking.status)).toEqual(["cancelled", "cancelled"]);
      expect(await tx.select({ state: appointments.calendarSyncState }).from(appointments).where(eq(appointments.id, appointmentId))).toEqual([{ state: "synced" }]);
    });
  });

  it("never gives a scheduler's stand-in a service or a LobbyStack booking", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, nativeServiceId, worker, app, connect } = await seed(tx);
      const connectionId = await connect();
      const [connection] = await tx.select().from(schedulerConnections).where(eq(schedulerConnections.id, connectionId));
      const standIn = connection!.placeholderStaffId!;
      await expect(assignStaffToService(app, { userId, businessId, staffId: standIn, serviceId: nativeServiceId })).rejects.toMatchObject({ status: 404 });
      expect(await replaceServiceStaffInTransaction(tx, { businessId, serviceId: nativeServiceId, staffIds: [standIn] })).toEqual({ unknownStaffIds: [standIn], changed: false });
      // Even marked active by hand, it takes none of LobbyStack's own bookings.
      await tx.update(staff).set({ active: true }).where(eq(staff.id, standIn));
      await tx.insert(businessHours).values(Array.from({ length: 7 }, (_, dayOfWeek) => ({ businessId, dayOfWeek, openMinutes: 0, closeMinutes: 1439 })));
      const [sam] = await tx.select({ id: staff.id }).from(staff).where(and(eq(staff.businessId, businessId), eq(staff.name, "Sam")));
      const { slots } = await checkAvailability(worker, { businessId, serviceId: nativeServiceId, startsAt: at(1, 10), timezone });
      expect(slots.map((slot) => slot.staffId)).toEqual([sam!.id]);
    });
  });

  it("leaves copies out when a mirrored calendar catches up on appointments", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, fake, worker, connect, link, book } = await seed(tx);
      await link(await connect());
      fake.state.open = [at(1, 9)];
      await book(at(1, 9));
      const [calendar] = await tx.insert(calendarConnections).values({ businessId, ownerUserId: userId, provider: "google", externalAccountId: "owner@example.invalid", selectedCalendarId: "primary", status: "connected" }).returning();
      expect(await queueUnsyncedAppointmentSyncs(worker, { businessId, connectionId: calendar!.id })).toBe(0);
    });
  });

  it("keeps each business's connections to itself", async () => {
    await rollbackTest(async (tx) => {
      const first = await seed(tx);
      const second = await seed(tx);
      const connectionId = await first.connect();
      expect(await listSchedulerConnections(second.app, { userId: second.userId, businessId: second.businessId })).toEqual([]);
      await expect(listSchedulerConnections(second.app, { userId: second.userId, businessId: first.businessId })).rejects.toThrow();
      await expect(disconnectScheduler(second.dashboard, { userId: second.userId, businessId: second.businessId, connectionId })).rejects.toMatchObject({ status: 404 });
      expect(await receiveSchedulerWebhook(second.app, { provider: "calcom", businessId: second.businessId, connectionId, rawBody: JSON.stringify({ ids: ["booking-1"] }), headers: new Headers() })).toBe("invalid");
    });
  });
});
