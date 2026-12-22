import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rows: [] as unknown[][], whatsappSenderInTransaction: vi.fn() }));
/** Each read of the transaction gives the next rows, whatever it asks for. */
const tx = vi.hoisted(() => ({
  select: () => {
    const query: Record<string, unknown> = { then: (done: (rows: unknown) => unknown) => Promise.resolve(mocks.rows.shift() ?? []).then(done) };
    for (const step of ["from", "where", "orderBy", "limit"]) query[step] = () => query;
    return query;
  },
}));
vi.mock("@/lib/api-helpers", async (original) => ({
  ...await original<typeof import("@/lib/api-helpers")>(),
  withOperatorTransaction: async (_request: Request, callback: (input: unknown) => unknown) => await callback({ session: { user: { id: "owner" } }, businessId: "business", tx }),
}));
vi.mock("@lobbystack/domain", async (original) => ({ ...await original<typeof import("@lobbystack/domain")>(), whatsappSenderInTransaction: mocks.whatsappSenderInTransaction }));
import { GET } from "./route";

const phone = { id: "phone", e164: "+16045550100", status: "active" };
beforeEach(() => { vi.clearAllMocks(); mocks.rows = [[{ replacementReservedAt: null, replacementUsedAt: null }], [], [phone]]; });

it("lists the numbers, with the one the business has on WhatsApp, online or not, which a change leaves there", async () => {
  mocks.whatsappSenderInTransaction.mockResolvedValue({ number: "+16045550100", displayName: null, status: "offline", providerSenderId: null });
  const response = await GET(new Request("http://localhost:3000/api/phone-numbers?businessId=business"));
  expect(await response.json()).toEqual({ phoneNumbers: [phone], whatsappNumber: "+16045550100", activeClaim: null, replacement: { reservedAt: null, usedAt: null, activeClaim: null } });
  expect(mocks.whatsappSenderInTransaction).toHaveBeenCalledWith(tx, { businessId: "business" });
});

it("names no WhatsApp number for a business without one", async () => {
  mocks.whatsappSenderInTransaction.mockResolvedValue(null);
  expect(await (await GET(new Request("http://localhost:3000/api/phone-numbers?businessId=business"))).json()).toMatchObject({ whatsappNumber: null });
});
