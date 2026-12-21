import { describe, expect, it } from "vitest";

import { TRANSLATION_CONCURRENCY_DEFAULT, TRANSLATION_CONCURRENCY_MAX, isTranslationLocale, normalizeSpokenLanguage, translationConcurrency, translationConcurrencyErrors } from "./conversationTranslations";

describe("isTranslationLocale", () => {
  it("takes a language calls open in, or null for Off", () => {
    expect(isTranslationLocale("en")).toBe(true);
    expect(isTranslationLocale("ar")).toBe(true);
    expect(isTranslationLocale(null)).toBe(true);
    for (const value of ["sr", "EN", "en-US", "", undefined, 1]) expect(isTranslationLocale(value), String(value)).toBe(false);
  });
});

describe("normalizeSpokenLanguage", () => {
  it("keeps the primary code of any language, in lower case", () => {
    expect(normalizeSpokenLanguage("es")).toBe("es");
    expect(normalizeSpokenLanguage(" PT-br ")).toBe("pt");
    expect(normalizeSpokenLanguage("zh_Hant")).toBe("zh");
    // Callers speak languages calls don't open in.
    expect(normalizeSpokenLanguage("tl")).toBe("tl");
    expect(normalizeSpokenLanguage("fil")).toBe("fil");
  });

  it("returns null for what names no single language", () => {
    for (const value of ["und", "zxx", "mul", "mis", "", "e", "spanish", "e5", null, undefined, 3]) expect(normalizeSpokenLanguage(value), String(value)).toBeNull();
  });
});

// How many translations one copy of the worker runs at once, on the queue only
// they use (docs/architecture/overview.md#know-the-worker-queues).
describe("translationConcurrency", () => {
  it("reads a whole number from 1 to 50, and 8 when unset", () => {
    expect(TRANSLATION_CONCURRENCY_DEFAULT).toBe(8);
    expect(TRANSLATION_CONCURRENCY_MAX).toBe(50);
    expect(translationConcurrency({})).toBe(8);
    expect(translationConcurrency({ AI_TRANSLATION_CONCURRENCY: "" })).toBe(8);
    expect(translationConcurrency({ AI_TRANSLATION_CONCURRENCY: "  " })).toBe(8);
    expect(translationConcurrency({ AI_TRANSLATION_CONCURRENCY: " 16 " })).toBe(16);
    expect(translationConcurrency({ AI_TRANSLATION_CONCURRENCY: "1" })).toBe(1);
    expect(translationConcurrency({ AI_TRANSLATION_CONCURRENCY: "50" })).toBe(50);
    // The replies' setting is theirs alone.
    expect(translationConcurrency({ AI_TEXT_REPLIES_CONCURRENCY: "20" })).toBe(8);
  });

  it("names a value it can't take, so the worker refuses to start rather than run another number", () => {
    for (const value of ["0", "-5", "1.5", "lots", "51", "1e1", "0x10", "8 slots"]) {
      expect(() => translationConcurrency({ AI_TRANSLATION_CONCURRENCY: value })).toThrow(`AI_TRANSLATION_CONCURRENCY must be a whole number from 1 to 50, or unset for 8, not "${value}".`);
      expect(translationConcurrencyErrors({ AI_TRANSLATION_CONCURRENCY: value })).toHaveLength(1);
    }
    expect(translationConcurrencyErrors({})).toEqual([]);
    expect(translationConcurrencyErrors({ AI_TRANSLATION_CONCURRENCY: "12" })).toEqual([]);
  });
});
