import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { businesses, createDatabaseClient, withBusinessTransaction, type Database } from "@lobbystack/db";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { linkWhatsAppSender, unlinkWhatsAppSender, whatsappSenderInTransaction, type WhatsAppSender, type WhatsAppSenderStatus } from "../packages/domain/src/server/whatsapp/senders";

// Ties a WhatsApp number to the business that answers it, once the number is
// registered as a WhatsApp sender in the deployment's Twilio account
// (docs/features/whatsapp.md). It works on the database alone and changes
// nothing at Twilio. The operator runs it, with the worker's role.

const USAGE = `Usage:
  pnpm whatsapp-sender link   --business <business ID> --number +16045550100 [--display-name "Maple Dental"]
                              [--sender-sid XE...] [--status online|pending|offline]
  pnpm whatsapp-sender show   --business <business ID>
  pnpm whatsapp-sender unlink --business <business ID>

  --business      The business's ID, from its Settings > API keys.
  --number        The number as Twilio lists it, with its country code and no spaces.
  --display-name  The name WhatsApp shows customers, as Meta approved it. For your own records.
  --sender-sid    The sender's SID in Twilio. For your own records.
  --status        online unless given: messages are answered. pending or offline: they arrive, and nothing goes out.

Required env:
  LOBBYSTACK_WORKER_DATABASE_URL, or DATABASE_URL with LOBBYSTACK_WORKER_PASSWORD
`;

const COMMANDS = ["link", "unlink", "show"] as const;
const STATUSES = ["online", "pending", "offline"] as const satisfies readonly WhatsAppSenderStatus[];

export type WhatsAppSenderOptions =
  | { command: "link"; businessId: string; number: string; displayName?: string; providerSenderId?: string; status?: WhatsAppSenderStatus }
  | { command: "unlink" | "show"; businessId: string };

export function parseWhatsAppSenderArgs(argv: string[]): WhatsAppSenderOptions {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: { business: { type: "string" }, number: { type: "string" }, "display-name": { type: "string" }, "sender-sid": { type: "string" }, status: { type: "string" } },
  });
  const command = COMMANDS.find((name) => name === positionals[0]);
  if (!command || positionals.length > 1) throw new Error("Name a command: link, unlink or show.");
  const { business: businessId, ...sender } = values;
  if (!businessId || !z.guid().safeParse(businessId).success) throw new Error("--business takes the business's ID, from its Settings > API keys.");
  if (command !== "link") {
    if (Object.keys(sender).length) throw new Error(`${command} takes only --business.`);
    return { command, businessId };
  }
  if (!sender.number) throw new Error("--number is required, such as +16045550100.");
  const status = STATUSES.find((name) => name === sender.status);
  if (sender.status !== undefined && !status) throw new Error("--status is online, pending or offline.");
  return {
    command,
    businessId,
    number: sender.number,
    ...(sender["display-name"] ? { displayName: sender["display-name"] } : {}),
    ...(sender["sender-sid"] ? { providerSenderId: sender["sender-sid"] } : {}),
    ...(status ? { status } : {}),
  };
}

const details = (sender: WhatsAppSender) =>
  [`Status: ${sender.status}.`, sender.displayName && `Name customers see: ${sender.displayName}.`, sender.providerSenderId && `Twilio sender: ${sender.providerSenderId}.`].filter(Boolean).join(" ");

const STILL_ARRIVE = "Messages to it still arrive, as it's the business's phone number too: to stop them, delete its WhatsApp sender in Twilio's console.";

/** Runs one command, and says what the business has now. */
export async function runWhatsAppSender(db: Database, options: WhatsAppSenderOptions): Promise<string> {
  const { businessId } = options;
  const { name, status, sender } = await withBusinessTransaction(db, { businessId, actorType: "worker" }, async (tx) => {
    const [business] = await tx.select({ name: businesses.name, status: businesses.status }).from(businesses).where(eq(businesses.id, businessId)).limit(1);
    if (!business) throw new Error("No business has that ID.");
    return { ...business, sender: await whatsappSenderInTransaction(tx, { businessId }) };
  });
  /** Whether messages to a number it no longer answers from still come to it, as they do to its phone number. */
  const stillReached = async (number: string) => (await db.execute<{ business_id: string | null }>(sql`select app.resolve_business_by_whatsapp_number(${number}) as business_id`)).rows[0]?.business_id === businessId;
  if (options.command === "link") {
    if (status !== "active") throw new Error(`${name} isn't active, so messages to its number would reach nobody.`);
    const { command: _command, ...input } = options;
    const linked = await linkWhatsAppSender({ db }, input);
    const replies = linked.status === "online" ? ", and its replies go out from it." : ". Nothing goes out from it until it is linked again with --status online.";
    const replaced = sender && sender.number !== linked.number ? ` It takes the place of ${sender.number}.${await stillReached(sender.number) ? ` ${STILL_ARRIVE}` : ""}` : "";
    return `WhatsApp messages to ${linked.number} now reach ${name}${replies}${replaced}\n${details(linked)}`;
  }
  if (!sender) return `${name} has no WhatsApp number.`;
  if (options.command === "show") return `${name}'s WhatsApp number is ${sender.number}.\n${details(sender)}`;
  await unlinkWhatsAppSender({ db }, { businessId });
  if (!await stillReached(sender.number)) return `WhatsApp messages to ${sender.number} no longer reach ${name}.`;
  return `${name} no longer answers WhatsApp from ${sender.number}. ${STILL_ARRIVE}`;
}

async function main(argv: string[]): Promise<void> {
  if (!argv.length || argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    process.exitCode = argv.length ? 0 : 1;
    return;
  }
  const options = parseWhatsAppSenderArgs(argv);
  const client = createDatabaseClient("lobbystack_worker");
  try {
    console.log(await runWhatsAppSender(client.db, options));
  } finally {
    await client.pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
