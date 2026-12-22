import { randomInt, randomUUID } from "node:crypto";

import { businesses, createDatabaseClient, type Database, type DatabaseTransaction } from "@lobbystack/db";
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

describe.skipIf(!testUrl)("as the worker's role", () => {
  it("links a number, shows it and takes it away, naming the business each time", () => rollbackTest(async (tx) => {
    const id = randomUUID();
    await tx.insert(businesses).values({ id, slug: id, name: "Maple Dental", timezone: "America/Vancouver", businessType: "test", telemetryEnabled: false });
    await tx.execute(sql`set local session authorization lobbystack_worker`);
    const run = (...args: string[]) => runWhatsAppSender(tx as unknown as Database, parseWhatsAppSenderArgs([args[0]!, "--business", id, ...args.slice(1)]));
    const number = `+1604${randomInt(2, 10)}${String(randomInt(0, 1_000_000)).padStart(6, "0")}`;

    expect(await run("show")).toBe("Maple Dental has no WhatsApp number.");
    expect(await run("link", "--number", number, "--display-name", "Maple Dental Vancouver")).toBe(`WhatsApp messages to ${number} now reach Maple Dental, and its replies go out from it.\nStatus: online. Name customers see: Maple Dental Vancouver.`);
    expect(await run("show")).toBe(`Maple Dental's WhatsApp number is ${number}.\nStatus: online. Name customers see: Maple Dental Vancouver.`);
    expect(await run("link", "--number", number, "--status", "offline")).toBe(`WhatsApp messages to ${number} now reach Maple Dental. Nothing goes out from it until it is linked again with --status online.\nStatus: offline. Name customers see: Maple Dental Vancouver.`);
    expect(await run("unlink")).toBe(`WhatsApp messages to ${number} no longer reach Maple Dental.`);
    expect(await run("unlink")).toBe("Maple Dental has no WhatsApp number.");
  }));

  it("refuses an ID no business has", () => rollbackTest(async (tx) => {
    await tx.execute(sql`set local session authorization lobbystack_worker`);
    await expect(runWhatsAppSender(tx as unknown as Database, { command: "link", businessId: randomUUID(), number: "+16045550100" })).rejects.toThrow("No business has that ID.");
  }));
});
