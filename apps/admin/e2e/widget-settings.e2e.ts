import { expect, test, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { and, eq, sql } from "drizzle-orm";

import { businesses, conversations, createDatabaseClient, widgetKeys } from "@lobbystack/db";

import messagesCopy from "../public/locales/en/messages.json" with { type: "json" };
import onboarding from "../public/locales/en/onboarding.json" with { type: "json" };
import settings from "../public/locales/en/settings.json" with { type: "json" };
import widgetCopy from "../public/locales/en/widget.json" with { type: "json" };

import { completeSignupEmailVerification, isolateAuthRateLimit } from "./fixtures/email-verification";
import { startWidgetProvider } from "./fixtures/widget-provider";

const password = "Widget-Settings-Password-123!";
const prefix = "widget-settings";
const hostOrigin = "http://localhost:18090";
// A plain website that carries exactly the snippets the dashboard shows: the chat's at /, the Talk button's at /talk.
// The bubble and the button draw without a session, so they need no AI endpoint.
const snippetSitePort = 18091;

async function serveSnippetSite(snippets: { chat: string; talk: string }): Promise<Server> {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    const snippet = request.url === "/talk" ? snippets.talk : snippets.chat;
    response.end(`<!doctype html><html lang="en"><body><h1>Snippet site</h1>${snippet}</body></html>`);
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(snippetSitePort, "127.0.0.1", resolve); });
  return server;
}

function migrator() {
  const databaseUrl = process.env.REPLACEMENT_E2E_DATABASE_URL;
  if (!databaseUrl) throw new Error("The disposable E2E database is required.");
  return createDatabaseClient("lobbystack_migrator", { DATABASE_URL: databaseUrl });
}

// Removes only this test's user and business, so copies running in parallel keep theirs.
async function removeFixtures(database: ReturnType<typeof migrator>, email: string, businessId: string | undefined): Promise<void> {
  if (businessId) {
    await database.db.execute(sql`delete from public.outbox_messages where business_id = ${businessId}`);
    await database.db.execute(sql`delete from public.businesses where id = ${businessId}`);
  }
  await database.db.execute(sql`delete from public.outbox_messages where aggregate_id in (select id from public.users where email = ${email})`);
  await database.db.execute(sql`delete from public.verifications where identifier = ${`email-verification-otp-${email}`}`);
  await database.db.execute(sql`delete from public.users where email = ${email}`);
}

async function sessionStatus(request: APIRequestContext, widgetKey: string, origin = hostOrigin): Promise<number> {
  const response = await request.post("/api/widget/session", { headers: { origin }, data: { widgetKey, visitorId: randomUUID() } });
  return response.status();
}

test("the sidebar opens widget settings, where an owner creates a widget, opens its line to edit it, pauses and revokes it, and it works on their site", async ({ page, request }, testInfo) => {
  test.setTimeout(180_000);
  const database = migrator();
  const email = `${prefix}-${randomUUID()}@example.invalid`;
  let businessId: string | undefined;
  let provider: Awaited<ReturnType<typeof startWidgetProvider>> | undefined;
  let snippetSite: Server | undefined;
  try {
    await page.addInitScript(() => localStorage.setItem("lobbystack.locale", "en"));
    await isolateAuthRateLimit(page, email, testInfo);
    await page.goto("/en/signup");
    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill(password);
    const signedUp = page.waitForResponse((response) => response.url().endsWith("/api/auth/sign-up/email") && response.request().method() === "POST");
    await page.locator('button[type="submit"]').click();
    expect((await signedUp).ok()).toBe(true);
    await completeSignupEmailVerification(page, email, password);
    await expect(page).toHaveURL(/\/onboarding\/business$/);
    await page.getByLabel(onboarding.businessName.label).fill(`Widget Settings ${randomUUID().slice(0, 8)}`);
    const created = page.waitForResponse((response) => response.url().endsWith("/api/businesses") && response.request().method() === "POST");
    await page.getByRole("button", { name: onboarding.businessName.continue }).click();
    businessId = (await (await created).json() as { businessId: string }).businessId;
    // The rest of onboarding has its own journeys; the dashboard opens once it's complete.
    await database.db.update(businesses).set({ onboardingStage: "complete" }).where(eq(businesses.id, businessId));

    // The sidebar links the widget settings from any page, and only that item is active there.
    await page.goto("/");
    const sidebar = page.locator('[data-slot="sidebar"]');
    await sidebar.getByRole("link", { name: settings.sections.widget, exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/widget$/);
    await expect(sidebar.getByRole("link", { name: settings.sections.widget, exact: true })).toHaveAttribute("data-active", "");
    await expect(page.getByText(settings.widget.list.empty, { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("widget-settings-empty.png"), fullPage: true });

    // New widget: a name and the host site, then the code to copy.
    await page.getByRole("button", { name: settings.widget.list.new, exact: true }).click();
    // Found by its role alone: its title changes once the widget is made.
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: settings.widget.create.title, exact: true })).toBeVisible();
    await dialog.getByLabel(settings.widget.fields.name, { exact: true }).fill("Main website");
    // The deployment's own address is listed from the start; this widget runs only on the host site.
    const removeWebsite = dialog.getByRole("button", { name: /^Remove / });
    while (await removeWebsite.count()) await removeWebsite.first().click();
    await dialog.getByLabel(settings.widget.fields.websites, { exact: true }).fill(hostOrigin);
    await dialog.getByLabel(settings.widget.fields.websites, { exact: true }).press("Enter");
    const createdKey = page.waitForResponse((response) => response.url().includes("/api/widget-keys?") && response.request().method() === "POST");
    await dialog.getByRole("button", { name: settings.widget.create.action, exact: true }).click();
    expect((await createdKey).ok()).toBe(true);
    await expect(dialog.getByText(settings.widget.created.title, { exact: true })).toBeVisible();
    // The chat's code first; the Talk button's is one click away.
    const snippet = (await dialog.locator("pre").innerText()).trim();
    const widgetKey = /key=(wk_live_[^"&]+)"/.exec(snippet)?.[1] ?? "";
    expect(widgetKey).toMatch(/^wk_live_/);
    expect(snippet).toContain(`data-widget-key="${widgetKey}"`);
    await page.screenshot({ path: testInfo.outputPath("widget-settings-created.png"), fullPage: true });
    await dialog.getByRole("button", { name: settings.widget.install.talk, exact: true }).click();
    const talkSnippet = (await dialog.locator("pre").innerText()).trim();
    expect(talkSnippet).toContain(`/embed.js?key=${widgetKey}&mode=talk"`);
    expect(talkSnippet).toContain(`data-mode="talk"`);

    // "Change look and options" opens the new widget's line in the list.
    await dialog.getByRole("button", { name: settings.widget.created.customize, exact: true }).click();
    await expect(dialog).toBeHidden();
    const line = page.locator('[data-slot="accordion-item"]').filter({ hasText: "Main website" });
    const trigger = line.locator('[data-slot="accordion-trigger"]');
    const editor = line.locator('[data-slot="accordion-content"]');
    const open = async () => { if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click(); };
    const save = async () => {
      const saved = page.waitForResponse((response) => response.url().includes("/api/widget-keys?") && response.request().method() === "PATCH");
      await editor.getByRole("button", { name: settings.widget.actions.save, exact: true }).first().click();
      expect((await saved).ok()).toBe(true);
      await expect(editor.getByText(settings.widget.actions.saved, { exact: true }).first()).toBeVisible();
    };
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(trigger).toContainText("localhost:18090");
    await editor.getByLabel(settings.widget.fields.title, { exact: true }).fill("Ask the shop");
    await editor.getByLabel(settings.widget.fields.greeting, { exact: true }).fill("Hello from the shop.");
    await editor.getByRole("button", { name: settings.widget.positions.left, exact: true }).click();
    await expect(trigger).toContainText(settings.widget.list.unsaved);
    await save();

    const row = async () => (await database.db.select().from(widgetKeys).where(eq(widgetKeys.businessId, businessId!)))[0];
    expect(await row()).toMatchObject({ label: "Main website", status: "active", allowedOrigins: [hostOrigin], config: expect.objectContaining({ title: "Ask the shop", greeting: "Hello from the shop.", position: "bottom-left" }) });

    // Only the allowed origin gets a session.
    expect(await sessionStatus(request, widgetKey)).toBe(200);
    expect(await sessionStatus(request, widgetKey, "https://untrusted.example.invalid")).toBe(403);

    // Edit the saved widget.
    await editor.getByLabel(settings.widget.fields.title, { exact: true }).fill("Ask us anything");
    await save();
    await expect.poll(async () => (await row())?.config).toMatchObject({ title: "Ask us anything", greeting: "Hello from the shop." });

    // The code can be copied again after a reload, and a site using it draws the bubble the dashboard saved.
    await page.reload();
    await open();
    const install = editor.locator("section").filter({ has: page.getByRole("heading", { name: settings.widget.sections.install, exact: true }) });
    const savedSnippet = (await install.locator("pre").innerText()).trim();
    expect(savedSnippet).toBe(snippet);
    await install.getByRole("button", { name: settings.widget.install.talk, exact: true }).click();
    const savedTalkSnippet = (await install.locator("pre").innerText()).trim();
    expect(savedTalkSnippet).toBe(talkSnippet);
    await line.screenshot({ path: testInfo.outputPath("widget-settings-editor.png") });
    snippetSite = await serveSnippetSite({ chat: savedSnippet, talk: savedTalkSnippet });
    const bubbleOnSite = async () => {
      // A fresh context each time, so the browser cache can't hide a change.
      const context = await page.context().browser()!.newContext();
      try {
        const site = await context.newPage();
        await site.goto(`http://127.0.0.1:${snippetSitePort}/`);
        const bubble = site.getByRole("button", { name: "Open chat", exact: true });
        await expect(bubble).toBeVisible();
        return { position: await bubble.getAttribute("data-position"), color: await bubble.evaluate((element) => getComputedStyle(element).backgroundColor) };
      } finally {
        await context.close();
      }
    };
    // The keyed loader carries the saved look, and no language until the widget's settings set one, so the chat
    // follows the visitor's browser. It is cached only briefly; the plain loader keeps its long cache.
    const keyedLoader = await request.get(`/embed.js?key=${encodeURIComponent(widgetKey)}`);
    expect(keyedLoader.headers()["cache-control"]).toBe("public, max-age=60, s-maxage=60");
    expect(await keyedLoader.text()).toContain(`[${JSON.stringify(widgetKey)}]={"color":"#0f766e","position":"bottom-left"};`);
    expect((await request.get("/embed.js")).headers()["cache-control"]).toContain("max-age=600");
    expect(await bubbleOnSite()).toEqual({ position: "bottom-left", color: "rgb(15, 118, 110)" });
    // The Talk button's code draws only the button, in the saved corner and colour, and asks for no session until it's pressed.
    const talkContext = await page.context().browser()!.newContext();
    try {
      const site = await talkContext.newPage();
      const sessions: string[] = [];
      site.on("request", (sent) => { if (new URL(sent.url()).pathname === "/api/widget/session") sessions.push(sent.url()); });
      await site.goto(`http://127.0.0.1:${snippetSitePort}/talk`);
      const talk = site.frameLocator("iframe.lobby-talk-frame").getByRole("button", { name: widgetCopy.talk.button, exact: true });
      await expect(talk).toBeVisible();
      expect(await talk.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe("rgb(15, 118, 110)");
      await expect(site.locator(".lobby-talk-holder")).toHaveAttribute("data-position", "bottom-left");
      await expect(site.getByRole("button", { name: "Open chat", exact: true })).toHaveCount(0);
      expect(sessions).toEqual([]);
    } finally {
      await talkContext.close();
    }
    await editor.getByLabel(settings.widget.fields.color, { exact: true }).fill("#112233");
    await editor.getByRole("button", { name: settings.widget.positions.center, exact: true }).click();
    const language = editor.getByLabel(settings.widget.fields.localeOverride, { exact: true });
    await language.selectOption("fr");
    await save();
    expect(await bubbleOnSite()).toEqual({ position: "bottom-center", color: "rgb(17, 34, 51)" });
    // A language the settings set reaches the loader, which opens the chat in it, and "Visitor's language" takes it
    // out again, so the chat below follows the browser.
    const keyedAppearance = async () => (await request.get(`/embed.js?key=${encodeURIComponent(widgetKey)}`)).text();
    expect(await keyedAppearance()).toContain(`[${JSON.stringify(widgetKey)}]={"color":"#112233","position":"bottom-center","locale":"fr"};`);
    await language.selectOption({ label: settings.widget.locales.visitor });
    await save();
    expect(await keyedAppearance()).toContain(`[${JSON.stringify(widgetKey)}]={"color":"#112233","position":"bottom-center"};`);

    // Pausing stops new sessions and resuming brings them back.
    await editor.getByRole("button", { name: settings.widget.actions.pause, exact: true }).first().click();
    await expect(trigger.getByText(settings.widget.status.disabled, { exact: true })).toBeVisible();
    await expect(editor.getByText(settings.widget.actions.pausedNote, { exact: true })).toBeVisible();
    expect(await sessionStatus(request, widgetKey)).not.toBe(200);
    await editor.getByRole("button", { name: settings.widget.actions.resume, exact: true }).first().click();
    await expect(trigger.getByText(settings.widget.status.active, { exact: true })).toBeVisible();
    expect(await sessionStatus(request, widgetKey)).toBe(200);

    // With the local AI endpoint, a visitor chats on the host site and the owner reads it in Messages.
    if (process.env.WIDGET_E2E === "1") {
      provider = await startWidgetProvider();
      const host = await page.context().newPage();
      await host.goto(`${hostOrigin}/widget-host?key=${encodeURIComponent(widgetKey)}`);
      await host.getByRole("button", { name: "Open chat", exact: true }).click();
      const frame = host.frameLocator('iframe[title="Chat with us"]');
      await expect(frame.getByText("Ask us anything", { exact: true })).toBeVisible();
      const composer = frame.getByRole("textbox", { name: widgetCopy.chat.composerPlaceholder, exact: true });
      await expect(composer).toBeEnabled();
      await composer.fill("What are your opening hours?");
      await composer.press("Enter");
      await expect(frame.getByText("We are open weekdays.", { exact: true })).toBeVisible();
      await host.close();
      await expect.poll(async () => (await database.db.select().from(conversations).where(and(eq(conversations.businessId, businessId!), eq(conversations.channel, "web_chat")))).length).toBe(1);

      await sidebar.getByRole("link", { name: messagesCopy.page.title, exact: true }).click();
      await expect(page).toHaveURL(/\/messages$/);
      await page.getByRole("button", { name: messagesCopy.page.filterWeb, exact: true }).click();
      await expect(page.getByText("We are open weekdays.").first()).toBeVisible();
      await page.goto("/settings/widget");
    }

    // Revoking is final, and asks first.
    await open();
    await editor.getByRole("button", { name: settings.widget.actions.revoke, exact: true }).first().click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm.getByText(settings.widget.actions.revokeTitle.replace("{{name}}", "Main website"), { exact: true })).toBeVisible();
    await confirm.getByRole("button", { name: settings.widget.actions.revokeConfirm, exact: true }).click();
    await expect.poll(async () => (await row())?.status).toBe("revoked");
    expect(await sessionStatus(request, widgetKey)).not.toBe(200);
    // A revoked widget leaves the list, and comes back under "Show revoked".
    await expect(line).toHaveCount(0);
    await page.getByRole("button", { name: settings.widget.list.showRevoked_one.replace("{{count}}", "1"), exact: true }).click();
    await expect(trigger.getByText(settings.widget.status.revoked, { exact: true })).toBeVisible();
  } finally {
    if (provider) await new Promise<void>((resolve, reject) => provider!.server.close((error) => error ? reject(error) : resolve()));
    if (snippetSite) await new Promise<void>((resolve) => snippetSite!.close(() => resolve()));
    await removeFixtures(database, email, businessId);
    await database.pool.end();
  }
});
