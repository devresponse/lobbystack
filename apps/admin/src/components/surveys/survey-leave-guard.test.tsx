// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeBrowserNavigation, testNavigation } from "@/lib/navigation-testing";
import { useSurveyLeaveGuard } from "./survey-leave-guard";

vi.mock("next/navigation", async () => (await import("@/lib/navigation-testing")).nextNavigationMock);
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the survey editor's question before leaving", () => {
  it("gives a link nothing to ask while nothing is unsaved", () => {
    const { result } = renderHook(() => useSurveyLeaveGuard(false));
    expect(result.current.guard("/agent/surveys")).toBeUndefined();
  });

  it("keeps a link from leaving unsaved changes, without going anywhere itself", () => {
    const { result } = renderHook(() => useSurveyLeaveGuard(true));
    const leaving = { preventDefault: vi.fn() };
    act(() => { result.current.guard("/agent/surveys")?.(leaving); });
    expect(leaving.preventDefault).toHaveBeenCalledTimes(1);
    expect(testNavigation.router.push).not.toHaveBeenCalled();
  });

  function Editor({ dirty }: { dirty: boolean }) {
    return useSurveyLeaveGuard(dirty).dialog;
  }

  it("holds the browser's Back while changes are unsaved, and goes there once told to", async () => {
    const browser = fakeBrowserNavigation();
    const back = () => { let held = false; act(() => { held = browser.back(); }); return held; };
    const { rerender } = render(<Editor dirty={false} />);
    expect(back()).toBe(false);

    rerender(<Editor dirty />);
    expect(back()).toBe(true);
    await userEvent.click(await screen.findByRole("button", { name: "leave.stay" }));
    expect(browser.traverseTo).not.toHaveBeenCalled();
    expect(back()).toBe(true);
    await userEvent.click(await screen.findByRole("button", { name: "leave.confirm" }));
    expect(browser.traverseTo).toHaveBeenCalledExactlyOnceWith("page-before");

    // Saved: Back goes at once again.
    rerender(<Editor dirty={false} />);
    expect(back()).toBe(false);
  });

  it("has the browser ask before a reload or a closed tab, only while changes are unsaved", () => {
    const leave = () => { const leaving = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(leaving); return leaving.defaultPrevented; };
    const { rerender } = render(<Editor dirty={false} />);
    expect(leave()).toBe(false);
    rerender(<Editor dirty />);
    expect(leave()).toBe(true);
  });
});
