import { randomInt, randomUUID } from "node:crypto";

import { businesses, createDatabaseClient, phoneNumbers, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { parseWhatsAppSenderArgs, runWhatsAppSender } from "./whatsapp-sender";

// pnpm whatsapp-sender: its command line, and what it does to a business as the
// worker's role. packages/domain/src/server/whatsapp/senders.integration.test.ts
// covers the link itself.

const businessId = "00000000-0000-4000-8000-000000000001";

describe("the command line", () => {
  it("takes the business's ID and, to link, the number with what Twilio shows of it", () => {
    expect(parseWhatsAppSenderArgs(["link", "--business", businessId, "--number", "+16045550100", "--display-name", "Maple Dental", "--sender-sid", "XE0123456789abcdef0123456789abcdef", "--status", "pending"]))
      .toEqual({ command: "link", businessId, number: "+16045550100", displayName: "Maple Dental", providerSenderId: "XE0123456789abcdef0123456789abcdef", status: "pending" });
    expect(parseWhatsAppSenderArgs(["link", "--business", businessId, "--number", "+16045550100"])).toEqual({ command: "link", businessId, number: "+16045550100" });
    expect(parseWhatsAppSenderArgs(["unlink", "--business", businessId])).toEqual({ command: "unlink", businessId });
    expect(parseWhatsAppSenderArgs(["show", "--business", businessId])).toEqual({ command: "show", businessId });
  });

  it("asks for what is missing or wrong before it reads the database", () => {
    expect(() => parseWhatsAppSenderArgs([])).toThrow("Name a command: link, unlink or show.");
    expect(() => parseWhatsAppSenderArgs(["register", "--business", businessId])).toThrow("Name a command: link, unlink or show.");
    expect(() => parseWhatsAppSenderArgs(["show"])).toThrow("--business takes the business's ID");
    expect(() => parseWhatsAppSenderArgs(["show", "--business", "maple-dental"])).toThrow("--business takes the business's ID");
    expect(() => parseWhatsAppSenderArgs(["link", "--business", businessId])).toThrow("--number is required");
    expect(() => parseWhatsAppSenderArgs(["link", "--business", businessId, "--number", "+16045550100", "--status", "ready"])).toThrow("--status is online, pending or offline.");
    // An option link takes would do nothing here, so it isn't passed over in silence.
    expect(() => parseWhatsAppSenderArgs(["unlink", "--business", businessId, "--number", "+16045550100"])).toThrow("unlink takes only --business.");
  });
});

// Explicit opt-in only; never fall back to DATABASE_URL or load an env file.
const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) {
    throw new Error("The WhatsApp sender test requires a dedicated local test database.");
  }
}
const client = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
afterAll(async () => { await client?.pool.end(); });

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

const vancouverNumber = () => `+1604${randomInt(2, 10)}${String(randomInt(0, 1_000_000)).padStart(6, "0")}`;

/** A business, and the script run for it. */
async function business(tx: DatabaseTransaction, values: { name: string; status?: string }) {
  const id = randomUUID();
  await tx.insert(businesses).values({ id, slug: id, timezone: "America/Vancouver", businessType: "test", telemetryEnabled: false, ...values });
  return { id, run: (...args: string[]) => runWhatsAppSender(tx as unknown as Database, parseWhatsAppSenderArgs([args[0]!, "--business", id, ...args.slice(1)])) };
}

describe.skipIf(!testUrl)("as the worker's role", () => {
  it("links a number, shows it and takes it away, naming the business each time", () => rollbackTest(async (tx) => {
    const { run } = await business(tx, { name: "Maple Dental" });
    await tx.execute(sql`set local session authorization lobbystack_worker`);
    const number = vancouverNumber();

    expect(await run("show")).toBe("Maple Dental has no WhatsApp number.");
    expect(await run("link", "--number", number, "--display-name", "Maple Dental Vancouver")).toBe(`WhatsApp messages to ${number} now reach Maple Dental, and its replies go out from it.\nStatus: online. Name customers see: Maple Dental Vancouver.`);
    expect(await run("show")).toBe(`Maple Dental's WhatsApp number is ${number}.\nStatus: online. Name customers see: Maple Dental Vancouver.`);
    expect(await run("link", "--number", number, "--status", "offline")).toBe(`WhatsApp messages to ${number} now reach Maple Dental. Nothing goes out from it until it is linked again with --status online.\nStatus: offline. Name customers see: Maple Dental Vancouver.`);
    const next = vancouverNumber();
    expect(await run("link", "--number", next)).toBe(`WhatsApp messages to ${next} now reach Maple Dental, and its replies go out from it. It takes the place of ${number}.\nStatus: online.`);
    expect(await run("unlink")).toBe(`WhatsApp messages to ${next} no longer reach Maple Dental.`);
    expect(await run("unlink")).toBe("Maple Dental has no WhatsApp number.");
  }));

  it("says that messages still come to a number that is the business's phone number too", () => rollbackTest(async (tx) => {
    const { id, run } = await business(tx, { name: "Maple Dental" });
    const number = vancouverNumber();
    await tx.insert(phoneNumbers).values({ businessId: id, e164: number });
    await tx.execute(sql`set local session authorization lobbystack_worker`);
    const next = vancouverNumber();
    const arrive = "Messages to it still arrive, as it's the business's phone number too: to stop them, delete its WhatsApp sender in Twilio's console.";
    await run("link", "--number", number);
    expect(await run("link", "--number", next)).toBe(`WhatsApp messages to ${next} now reach Maple Dental, and its replies go out from it. It takes the place of ${number}. ${arrive}\nStatus: online.`);
    await run("link", "--number", number);
    expect(await run("unlink")).toBe(`Maple Dental no longer answers WhatsApp from ${number}. ${arrive}`);
  }));

  it("refuses to link a number to a business that closed, which messages wouldn't reach", () => rollbackTest(async (tx) => {
    const { run } = await business(tx, { name: "Closed Shop", status: "canceled" });
    await tx.execute(sql`set local session authorization lobbystack_worker`);
    await expect(run("link", "--number", vancouverNumber())).rejects.toThrow("Closed Shop isn't active, so messages to its number would reach nobody.");
    expect(await run("show")).toBe("Closed Shop has no WhatsApp number.");
  }));

  it("refuses an ID no business has", () => rollbackTest(async (tx) => {
    await tx.execute(sql`set local session authorization lobbystack_worker`);
    await expect(runWhatsAppSender(tx as unknown as Database, { command: "link", businessId: randomUUID(), number: "+16045550100" })).rejects.toThrow("No business has that ID.");
  }));
});
