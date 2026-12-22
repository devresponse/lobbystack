import { describe, expect, it } from "vitest";

import { workerSettingErrors } from "./settings";

// The worker reads its settings once, as it starts, and refuses to start with
// one it can't read rather than run on another value (AUDIT-017).
describe("workerSettingErrors", () => {
  it("finds nothing wrong with settings left unset or set to what they take", () => {
    expect(workerSettingErrors({})).toEqual([]);
    expect(workerSettingErrors({ SMTP_SECURE: "true", LIVE_MODEL: "gpt-live-1", AI_TEXT_REPLIES_CONCURRENCY: "16", AI_TRANSLATION_CONCURRENCY: "4", AI_CALL_SUMMARIES_CONCURRENCY: "12", AI_SURVEY_ANSWERS_CONCURRENCY: "2" })).toEqual([]);
  });

  it("names the slots of the call summaries' queue and of the survey answers' queue when they aren't a whole number from 1 to 50", () => {
    expect(workerSettingErrors({ AI_CALL_SUMMARIES_CONCURRENCY: "all" })).toEqual(['AI_CALL_SUMMARIES_CONCURRENCY must be a whole number from 1 to 50, or unset for 8, not "all".']);
    expect(workerSettingErrors({ AI_SURVEY_ANSWERS_CONCURRENCY: "0" })).toEqual(['AI_SURVEY_ANSWERS_CONCURRENCY must be a whole number from 1 to 50, or unset for 8, not "0".']);
    expect(workerSettingErrors({ AI_CALL_SUMMARIES_CONCURRENCY: "51", AI_SURVEY_ANSWERS_CONCURRENCY: "1.5" })).toHaveLength(2);
  });

  it("names the slots of the translations queue when they aren't a whole number from 1 to 50", () => {
    expect(workerSettingErrors({ AI_TRANSLATION_CONCURRENCY: "many" })).toEqual(['AI_TRANSLATION_CONCURRENCY must be a whole number from 1 to 50, or unset for 8, not "many".']);
    expect(workerSettingErrors({ AI_TRANSLATION_CONCURRENCY: "0" })).toHaveLength(1);
  });

  it("names every setting it can't read, not only the first", () => {
    const errors = workerSettingErrors({ SMTP_SECURE: "ssl", LIVE_MODEL: "gpt-live-9", AI_TEXT_REPLIES_CONCURRENCY: "lots", AI_TRANSLATION_CONCURRENCY: "51", AI_CALL_SUMMARIES_CONCURRENCY: "all", AI_SURVEY_ANSWERS_CONCURRENCY: "0" });
    expect(errors).toHaveLength(6);
    expect(errors.join(" ")).toContain("SMTP_SECURE");
    expect(errors.join(" ")).toContain("LIVE_MODEL");
    expect(errors.join(" ")).toContain("AI_TEXT_REPLIES_CONCURRENCY must be a whole number from 1 to 50");
    expect(errors.join(" ")).toContain("AI_TRANSLATION_CONCURRENCY must be a whole number from 1 to 50");
    expect(errors.join(" ")).toContain("AI_CALL_SUMMARIES_CONCURRENCY must be a whole number from 1 to 50");
    expect(errors.join(" ")).toContain("AI_SURVEY_ANSWERS_CONCURRENCY must be a whole number from 1 to 50");
  });
});
