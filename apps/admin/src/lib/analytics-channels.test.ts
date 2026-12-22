import { describe, expect, it } from "vitest";

import { channelPercentages, shownAnalyticsChannels } from "./analytics-channels";

const sum = (values: Record<string, number>) => Object.values(values).reduce((total, value) => total + value, 0);

describe("channelPercentages", () => {
  it("adds up to 100 when plain rounding would not", () => {
    const shares = channelPercentages({ phone_call: 1, web_call: 1, sms: 1, whatsapp: 0, web_chat: 0, other: 0 });
    expect(shares).toEqual({ phone_call: 34, web_call: 33, sms: 33, whatsapp: 0, web_chat: 0, other: 0 });
    expect(sum(shares)).toBe(100);
  });

  it("gives website chat, WhatsApp and web calls their own share", () => {
    expect(channelPercentages({ phone_call: 2, web_call: 1, sms: 1, whatsapp: 1, web_chat: 5, other: 0 })).toEqual({ phone_call: 20, web_call: 10, sms: 10, whatsapp: 10, web_chat: 50, other: 0 });
  });

  it("returns zeros with no activity and ignores missing channels", () => {
    expect(channelPercentages({})).toEqual({ phone_call: 0, web_call: 0, sms: 0, whatsapp: 0, web_chat: 0, other: 0 });
    expect(sum(channelPercentages({ web_chat: 7 }))).toBe(100);
  });
});

describe("shownAnalyticsChannels", () => {
  it("lists WhatsApp and Other only once they have activity", () => {
    expect(shownAnalyticsChannels({ phone_call: 0, web_call: 0, sms: 0, whatsapp: 0, web_chat: 0, other: 0 })).toEqual(["phone_call", "web_call", "sms", "web_chat"]);
    expect(shownAnalyticsChannels({ phone_call: 0, web_call: 0, sms: 0, whatsapp: 3, web_chat: 0, other: 1 })).toEqual(["phone_call", "web_call", "sms", "whatsapp", "web_chat", "other"]);
    expect(shownAnalyticsChannels(undefined)).toEqual(["phone_call", "web_call", "sms", "web_chat"]);
  });
});
