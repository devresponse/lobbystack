import { z } from "zod";

// The building blocks every v1 schema shares, in a module of their own so the
// schema modules split by resource can use them without importing each other.

export const id = z.uuid().describe("Stable identifier (UUID).");
export const timestamp = z.iso.datetime().describe("ISO 8601 timestamp in UTC.");
export const nullableTimestamp = timestamp.nullable();
export const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/, "Use E.164 format, for example +14165550134.").describe("Phone number in E.164 format.");
