import { createElement, useMemo, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { vi, type Mock } from "vitest";

// A stand-in for next/navigation in jsdom tests: an address whose path and
// query a test can set, and a router whose push and replace change it, so a
// component that keeps a filter in the address (?receptionist=<id>) re-renders
// as it would in the app. A test file uses it with
//   vi.mock("next/navigation", async () => (await import("@/lib/navigation-testing")).nextNavigationMock);
// and calls testNavigation.reset() before or after each test.

type Navigate = (url: string) => void;

export type TestRouter = {
  push: Mock<Navigate>;
  replace: Mock<Navigate>;
  refresh: Mock<() => void>;
  back: Mock<() => void>;
  prefetch: Mock<(url: string) => void>;
};

export type TestNavigation = {
  pathname: string;
  /** The query without its "?", such as "receptionist=…". */
  search: string;
  /** Moves to an address, as a link or the browser would. */
  set: Navigate;
  /** Back to an address with no query, for the next test. */
  reset: (pathname?: string) => void;
  router: TestRouter;
};

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function go(url: string) {
  const [pathname, search = ""] = url.split("?");
  if (pathname) testNavigation.pathname = pathname;
  testNavigation.search = search;
  listeners.forEach((listener) => listener());
}

export const testNavigation: TestNavigation = {
  pathname: "/",
  search: "",
  set: go,
  reset(pathname = "/") {
    testNavigation.pathname = pathname;
    testNavigation.search = "";
  },
  router: {
    push: vi.fn(go),
    replace: vi.fn(go),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  },
};

export const nextNavigationMock: {
  usePathname: () => string;
  useRouter: () => TestRouter;
  useSearchParams: () => URLSearchParams;
} = {
  usePathname: () => useSyncExternalStore(subscribe, () => testNavigation.pathname),
  useRouter: () => testNavigation.router,
  useSearchParams: () => {
    const search = useSyncExternalStore(subscribe, () => testNavigation.search);
    return useMemo(() => new URLSearchParams(search), [search]);
  },
};

type TestLinkProps = { href: string; children?: ReactNode; className?: string; onNavigate?: (event: { preventDefault: () => void }) => void; prefetch?: unknown };

/**
 * A stand-in for next/link, which has no router to ask in a test: a link as
 * the app's router runs one, onNavigate first, which may keep the page, then
 * the move. A test file uses it with
 *   vi.mock("next/link", async () => (await import("@/lib/navigation-testing")).nextLinkMock);
 */
export const nextLinkMock: { default: (props: TestLinkProps) => ReactElement } = {
  default: ({ href, children, onNavigate, prefetch: _prefetch, ...rest }) => createElement("a", {
    ...rest,
    href,
    onClick: (event: { preventDefault: () => void }) => {
      event.preventDefault();
      let kept = false;
      onNavigate?.({ preventDefault: () => { kept = true; } });
      if (!kept) testNavigation.router.push(href);
    },
  }, children),
};

/**
 * A stand-in for the browser's Navigation API, which jsdom lacks. `back`
 * presses the browser's Back, with the page before in the same app, and says
 * whether the page kept it from going; `traverseTo` goes there from a script.
 */
export function fakeBrowserNavigation(): { back: () => boolean; traverseTo: Mock<(key: string) => void> } {
  const traverseTo = vi.fn<(key: string) => void>();
  const navigation = Object.assign(new EventTarget(), { traverseTo });
  vi.stubGlobal("navigation", navigation);
  return {
    traverseTo,
    back: () => {
      const leaving = Object.assign(new Event("navigate", { cancelable: true }), { destination: { key: "page-before" }, navigationType: "traverse", userInitiated: true });
      navigation.dispatchEvent(leaving);
      return leaving.defaultPrevented;
    },
  };
}
