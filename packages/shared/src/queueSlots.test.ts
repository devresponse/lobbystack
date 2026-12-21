import { describe, expect, it } from "vitest";

import { CALL_SUMMARIES_CONCURRENCY_DEFAULT, CALL_SUMMARIES_CONCURRENCY_MAX, SURVEY_ANSWERS_CONCURRENCY_DEFAULT, SURVEY_ANSWERS_CONCURRENCY_MAX, callSummariesConcurrency, callSummariesConcurrencyErrors, surveyAnswersConcurrency, surveyAnswersConcurrencyErrors } from "./index";

// How many call summaries, and how many readings of a survey's answers, one
// copy of the worker runs at once, each on the queue only they use
// (docs/architecture/overview.md#know-the-worker-queues).
describe("callSummariesConcurrency", () => {
  it("reads a whole number from 1 to 50, and 8 when unset", () => {
    expect(CALL_SUMMARIES_CONCURRENCY_DEFAULT).toBe(8);
    expect(CALL_SUMMARIES_CONCURRENCY_MAX).toBe(50);
    expect(callSummariesConcurrency({})).toBe(8);
    expect(callSummariesConcurrency({ AI_CALL_SUMMARIES_CONCURRENCY: "" })).toBe(8);
    expect(callSummariesConcurrency({ AI_CALL_SUMMARIES_CONCURRENCY: "  " })).toBe(8);
    expect(callSummariesConcurrency({ AI_CALL_SUMMARIES_CONCURRENCY: " 16 " })).toBe(16);
    expect(callSummariesConcurrency({ AI_CALL_SUMMARIES_CONCURRENCY: "1" })).toBe(1);
    expect(callSummariesConcurrency({ AI_CALL_SUMMARIES_CONCURRENCY: "50" })).toBe(50);
    // The other queues' settings are theirs alone.
    expect(callSummariesConcurrency({ AI_SURVEY_ANSWERS_CONCURRENCY: "20", AI_TRANSLATION_CONCURRENCY: "3", AI_TEXT_REPLIES_CONCURRENCY: "4" })).toBe(8);
  });

  it("names a value it can't take, so the worker refuses to start rather than run another number", () => {
    for (const value of ["0", "-5", "1.5", "lots", "51", "1e1", "0x10", "8 slots"]) {
      expect(() => callSummariesConcurrency({ AI_CALL_SUMMARIES_CONCURRENCY: value })).toThrow(`AI_CALL_SUMMARIES_CONCURRENCY must be a whole number from 1 to 50, or unset for 8, not "${value}".`);
      expect(callSummariesConcurrencyErrors({ AI_CALL_SUMMARIES_CONCURRENCY: value })).toHaveLength(1);
    }
    expect(callSummariesConcurrencyErrors({})).toEqual([]);
    expect(callSummariesConcurrencyErrors({ AI_CALL_SUMMARIES_CONCURRENCY: "12" })).toEqual([]);
  });
});

describe("surveyAnswersConcurrency", () => {
  it("reads a whole number from 1 to 50, and 8 when unset", () => {
    expect(SURVEY_ANSWERS_CONCURRENCY_DEFAULT).toBe(8);
    expect(SURVEY_ANSWERS_CONCURRENCY_MAX).toBe(50);
    expect(surveyAnswersConcurrency({})).toBe(8);
    expect(surveyAnswersConcurrency({ AI_SURVEY_ANSWERS_CONCURRENCY: "" })).toBe(8);
    expect(surveyAnswersConcurrency({ AI_SURVEY_ANSWERS_CONCURRENCY: "  " })).toBe(8);
    expect(surveyAnswersConcurrency({ AI_SURVEY_ANSWERS_CONCURRENCY: " 16 " })).toBe(16);
    expect(surveyAnswersConcurrency({ AI_SURVEY_ANSWERS_CONCURRENCY: "1" })).toBe(1);
    expect(surveyAnswersConcurrency({ AI_SURVEY_ANSWERS_CONCURRENCY: "50" })).toBe(50);
    // The summaries' setting is theirs alone.
    expect(surveyAnswersConcurrency({ AI_CALL_SUMMARIES_CONCURRENCY: "20" })).toBe(8);
  });

  it("names a value it can't take, so the worker refuses to start rather than run another number", () => {
    for (const value of ["0", "-5", "1.5", "lots", "51", "1e1", "0x10", "8 slots"]) {
      expect(() => surveyAnswersConcurrency({ AI_SURVEY_ANSWERS_CONCURRENCY: value })).toThrow(`AI_SURVEY_ANSWERS_CONCURRENCY must be a whole number from 1 to 50, or unset for 8, not "${value}".`);
      expect(surveyAnswersConcurrencyErrors({ AI_SURVEY_ANSWERS_CONCURRENCY: value })).toHaveLength(1);
    }
    expect(surveyAnswersConcurrencyErrors({})).toEqual([]);
    expect(surveyAnswersConcurrencyErrors({ AI_SURVEY_ANSWERS_CONCURRENCY: "12" })).toEqual([]);
  });
});
