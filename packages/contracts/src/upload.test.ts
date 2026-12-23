import { describe, expect, it } from "vitest";

import { allowedUploadContentType, uploadCreateRequestSchema } from "./index";

const base = { businessId: "00000000-0000-4000-8000-000000000001", fileName: "document.pdf", length: 100 };

describe("upload content policy", () => {
  it("accepts checksummed knowledge documents", () => {
    expect(uploadCreateRequestSchema.safeParse({ ...base, purpose: "knowledge", contentType: "application/pdf", checksum: "checksum" }).success).toBe(true);
  });

  it("rejects active content and missing knowledge checksums", () => {
    expect(uploadCreateRequestSchema.safeParse({ ...base, purpose: "knowledge", contentType: "text/html", checksum: "checksum" }).success).toBe(false);
    expect(uploadCreateRequestSchema.safeParse({ ...base, purpose: "knowledge", contentType: "application/pdf" }).success).toBe(false);
  });

  it("keeps only the type on the list from what an uploader declares, never the rest", () => {
    expect(allowedUploadContentType("knowledge", "Text/Plain; charset=utf-8")).toBe("text/plain");
    // Sent back whole, this would open as a web page: a browser reads the last type of a list.
    expect(allowedUploadContentType("package", "application/pdf;,text/html")).toBe("application/pdf");
    for (const contentType of ["application/pdf,text/html", "text/html", ""]) expect(allowedUploadContentType("package", contentType)).toBeNull();
    expect(allowedUploadContentType("no-such-purpose", "application/pdf")).toBeNull();
  });

  it("rejects purposes the browser never uploads", () => {
    for (const [purpose, contentType] of [["attachment", "text/plain"], ["recording", "audio/wav"], ["export", "text/csv"]]) {
      expect(uploadCreateRequestSchema.safeParse({ ...base, purpose, contentType, checksum: "checksum" }).success).toBe(false);
    }
  });

  it("accepts any UUID Postgres stores, not only RFC 9562 ones", () => {
    expect(uploadCreateRequestSchema.safeParse({ ...base, businessId: "11111111-1111-1111-1111-111111111111", purpose: "knowledge", contentType: "application/pdf", checksum: "checksum" }).success).toBe(true);
    expect(uploadCreateRequestSchema.safeParse({ ...base, businessId: "not-a-uuid", purpose: "knowledge", contentType: "application/pdf", checksum: "checksum" }).success).toBe(false);
  });
});
