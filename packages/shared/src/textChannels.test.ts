import { describe, expect, it } from "vitest";

import { isTextChannel, TEXT_CHANNELS } from "./textChannels";

describe("text channels", () => {
  it("are the ones customers write to a business's number on", () => {
    expect(TEXT_CHANNELS).toEqual(["sms", "whatsapp"]);
    expect(isTextChannel("sms")).toBe(true);
    expect(isTextChannel("whatsapp")).toBe(true);
  });

  it("leave out calls, website chats and the dashboard", () => {
    for (const channel of ["voice", "web_voice", "web_chat", "dashboard", "", null, undefined]) expect(isTextChannel(channel)).toBe(false);
  });
});
