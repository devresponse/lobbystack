import { describe, expect, it } from "vitest";

import { addWebsites, cleanConfig, draftChanged, draftFromRecord, hexColor, leadFormOn, mainWebsite, newWidgetConfig, ownWebsite, sameConfig, sameWidget, savedRecord, savePayload, sixDigitColor, splitWebsites, suggestedName, websiteName, websiteOrigin, withLeadForm, withLeadFormChoice, withLocale, type WidgetRecord } from "./widget-draft";

const DASHBOARD = "https://ca.realinfobot.example";

function widget(values: Partial<WidgetRecord> = {}): WidgetRecord {
  return { id: "w1", key: "wk_live_w1", label: "Main website", status: "active", allowedOrigins: ["https://shop.example"], config: { position: "bottom-right", title: "", leadForm: { enabled: false, requirePhone: false, requireEmail: false, showBeforeChat: false }, liveChat: { enabled: false } }, lastUsedAt: null, createdAt: "2026-12-01T00:00:00.000Z", receptionistId: null, ...values };
}

describe("websites typed into a widget", () => {
  it("become the origin the server keeps", () => {
    expect(websiteOrigin("shop.example")).toBe("https://shop.example");
    expect(websiteOrigin(" https://www.shop.example/contact?x=1 ")).toBe("https://www.shop.example");
    expect(websiteOrigin("http://localhost:18090/page")).toBe("http://localhost:18090");
    expect(websiteOrigin("localhost:3000")).toBe("https://localhost:3000");
    expect(websiteOrigin("SHOP.Example")).toBe("https://shop.example");
  });

  it("are refused when they aren't a website address", () => {
    expect(websiteOrigin("")).toBeNull();
    expect(websiteOrigin("shop")).toBeNull();
    expect(websiteOrigin("ftp://shop.example")).toBeNull();
    expect(websiteOrigin("my shop.example")).toBeNull();
    expect(websiteOrigin("shop..example")).toBeNull();
  });

  it("split at commas, spaces and new lines, each added once, the rest kept as typed", () => {
    expect(splitWebsites("a.example, b.example\nc.example;d.example  ")).toEqual(["a.example", "b.example", "c.example", "d.example"]);
    expect(addWebsites(["https://a.example"], "a.example b.example nope")).toEqual({ websites: ["https://a.example", "https://b.example"], invalid: ["nope"] });
  });

  it("are named by their host, without www", () => {
    expect(websiteName("https://www.shop.example")).toBe("shop.example");
    expect(websiteName("http://localhost:18090")).toBe("localhost:18090");
  });
});

describe("a widget's name and main website", () => {
  it("comes from its first website other than the dashboard's own address", () => {
    expect(mainWebsite([DASHBOARD, "https://www.shop.example"], DASHBOARD)).toBe("https://www.shop.example");
    expect(suggestedName([DASHBOARD, "https://www.shop.example"], DASHBOARD)).toBe("shop.example");
  });

  it("falls back to the dashboard's address as a name, but never as where to paste the code", () => {
    expect(suggestedName([DASHBOARD], DASHBOARD)).toBe("ca.realinfobot.example");
    expect(ownWebsite([DASHBOARD], DASHBOARD)).toBe("");
    expect(suggestedName([], DASHBOARD)).toBe("");
  });

  it("is the main website's when Save finds the name empty", () => {
    const draft = { ...draftFromRecord(widget()), name: "   " };
    expect(savePayload(draft, null, DASHBOARD).label).toBe("shop.example");
    expect(savePayload({ ...draft, websites: [] }, null, DASHBOARD).label).toBeNull();
  });
});

describe("what counts as a change", () => {
  it("ignores a title typed and cleared again, and a box ticked and unticked", () => {
    const saved = widget();
    const answering = "r1";
    expect(draftChanged(draftFromRecord(saved), saved, answering)).toBe(false);
    const draft = draftFromRecord(saved);
    expect(draftChanged({ ...draft, config: { ...draft.config, title: "  " } }, saved, answering)).toBe(false);
    expect(draftChanged({ ...draft, config: withLeadForm(withLeadForm(draft.config, true), false) }, saved, answering)).toBe(false);
    expect(draftChanged({ ...draft, config: { ...draft.config, title: "Ask us" } }, saved, answering)).toBe(true);
    expect(draftChanged({ ...draft, name: "Main website " }, saved, answering)).toBe(false);
    expect(draftChanged({ ...draft, websites: [...draft.websites, "https://b.example"] }, saved, answering)).toBe(true);
  });

  it("counts a receptionist only when it isn't who answers now", () => {
    const saved = widget();
    const draft = draftFromRecord(saved);
    expect(draftChanged({ ...draft, receptionistId: "r1" }, saved, "r1")).toBe(false);
    expect(draftChanged({ ...draft, receptionistId: "r2" }, saved, "r1")).toBe(true);
    expect(savePayload({ ...draft, receptionistId: "r1" }, "r1")).not.toHaveProperty("receptionistId");
    expect(savePayload({ ...draft, receptionistId: "r2" }, "r1")).toMatchObject({ receptionistId: "r2" });
  });

  it("compares configs by what they do, whatever their key order", () => {
    expect(sameConfig({ color: "#0f766e", position: "bottom-left" }, { position: "bottom-left", color: "#0f766e", title: "" })).toBe(true);
    expect(sameConfig({ liveChat: { enabled: false } }, {})).toBe(true);
    expect(sameConfig({ liveChat: { enabled: true } }, {})).toBe(false);
    expect(sameWidget(widget(), widget({ config: { ...widget().config, title: "" } }))).toBe(true);
    expect(sameWidget(widget(), widget({ label: "Other" }))).toBe(false);
  });
});

describe("what Save sends", () => {
  it("trims the chat's words and leaves blank ones out, keeping the rest of the config", () => {
    expect(cleanConfig({ title: "  Ask us ", subtitle: " ", greeting: "", color: "#112233", liveChat: { enabled: true } })).toEqual({ title: "Ask us", color: "#112233", liveChat: { enabled: true } });
  });

  it("keeps the saved widget's key, and takes what the server answered", () => {
    const previous = widget();
    const sent = savePayload({ ...draftFromRecord(previous), name: "Shop" }, null);
    expect(savedRecord(previous, sent, { label: "Shop", allowedOrigins: ["https://shop.example"], config: { position: "bottom-right" }, receptionistId: "r2" })).toMatchObject({ key: "wk_live_w1", label: "Shop", receptionistId: "r2" });
    expect(savedRecord(previous, sent)).toMatchObject({ key: "wk_live_w1", label: "Shop", config: sent.config });
  });
});

describe("a new widget's look", () => {
  it("starts from the defaults, or copies another widget's look and options", () => {
    expect(newWidgetConfig()).toEqual({ color: "#0f766e", position: "bottom-right", leadForm: { enabled: false, requireEmail: false, requirePhone: false, showBeforeChat: false }, liveChat: { enabled: false } });
    const source = widget({ config: { color: "#1d4ed8", position: "bottom-left", title: "Oak Street", greeting: "Ask me", localeOverride: "fr", leadForm: { enabled: true, requireEmail: true }, liveChat: { enabled: true } } });
    expect(newWidgetConfig(source)).toEqual(source.config);
  });
});

describe("the lead form switch", () => {
  it("is on while visitors are asked after their first message or before the chat", () => {
    expect(leadFormOn({ leadForm: { enabled: true } })).toBe(true);
    expect(leadFormOn({ leadForm: { enabled: false, showBeforeChat: true } })).toBe(true);
    expect(leadFormOn({})).toBe(false);
  });

  it("turns everything it asked off with it, and a choice ticked keeps it on", () => {
    expect(withLeadForm({ leadForm: { enabled: true, requireEmail: true, showBeforeChat: true } }, false).leadForm).toEqual({ enabled: false, requireEmail: false, requirePhone: false, showBeforeChat: false });
    expect(withLeadFormChoice({}, "requirePhone", true).leadForm).toEqual({ enabled: true, requirePhone: true });
  });
});

describe("the chat's language and color", () => {
  it("fixes the language to a dashboard one, or leaves it to the visitor", () => {
    expect(withLocale({ title: "x" }, "fr")).toEqual({ title: "x", localeOverride: "fr" });
    expect(withLocale({ localeOverride: "fr" }, "")).toEqual({});
  });

  it("takes whole hex colors, with or without #, and gives the picker six digits", () => {
    expect(hexColor("112233")).toBe("#112233");
    expect(hexColor("#ABC")).toBe("#abc");
    expect(hexColor("#11223")).toBeNull();
    expect(sixDigitColor("#abc")).toBe("#aabbcc");
    expect(sixDigitColor("not a color")).toBe("#0f766e");
  });
});
