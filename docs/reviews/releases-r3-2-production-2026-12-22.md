# Review `releases/r3.2` before production

On 2026-12-22 the maintainer asked: "create a brand new branch, releases/r3.2, and merge develop/r3.2 into the releases/r3.2, and then do a thorough code review between release R3 and release R3.2 to make sure it's a production quality code and ready to be deployed."

`releases/r3.2` was made from `releases/r3.1` at `1fe804ef` and took `develop/r3.2` by fork PR #380, as `60c5faf7`. That is 343 commits, 1,213 files and 32 migrations (`0167` to `0200`) ahead of `releases/r3` at `3355095e`, which `ca.alloplace.com` runs. `ca.realinfobot.com` runs `releases/r3.1` at `f6409392`, so the way from there was reviewed too: 7 migrations (`0194` to `0200`). This page keeps the verdict, what was found and fixed, how to deploy it, and what stays open.

## Know the answer

`releases/r3.2` is ready to deploy on both productions with the fixes of fork PRs #381 and #382. As it was first merged it wasn't: the review found seven critical faults, four of them with every new switch off. All seven are fixed, each with a test that failed before. Of the important faults, the ones not fixed are a choice for the maintainer or older than the release ([know what's left](#know-whats-left)).

1. **Hear it on a real model first.** What the receptionist is told changed, and no test can say how a real model takes it. Run the evaluations of [the first step](#deploy-both-the-same-way) before either production.
2. **Deploy `ca.realinfobot.com` first, and soon.** Three of the four faults are live there since it took `releases/r3.1`. Until an owner types a listing's address again, the published page shows no address, map or directions, and the AI agent is told to give none. And appointment texts can name the wrong home. Its upgrade is the short one.
3. **`ca.alloplace.com` can follow when it suits.** None of the seven reaches it today. Its upgrade is the long one, and it needs `pnpm billing apply` afterwards.
4. **Leave the switches as they are.** No real account has booked through Outlook, Cal.com or Calendly yet, and no real number has answered on WhatsApp. [Switch on what is new](#switch-on-what-is-new) later, one thing at a time.

## Know what changes for production

`ca.alloplace.com` gets everything below. `ca.realinfobot.com` has had most of it since `releases/r3.1`, so the third column says what is new there too.

| What changes | Switch | New for |
| --- | --- | --- |
| Each receptionist's place, hours and AI settings, the owner's name and address at sign-up, QR codes that open another website, **QR codes** and **Analytics** in the sidebar ([receptionists](../features/receptionists.md)) | None, on | AlloPlace |
| The business's address and phone at the end of appointment texts, the opt-out words REVOKE, OPT OUT and ARRÊT, and AIDE for help ([texts](../features/sms.md)) | None, on | AlloPlace |
| Typing during a call from the website chat, and web links shown in its window ([website widget](../features/website-widget.md#type-into-a-call-from-the-chat)) | None, on | AlloPlace |
| Faster lists for a business with 50,000 contacts: **Contacts** in 10 ms, where `releases/r3` hadn't answered after 10 minutes, **Calls** in 34 ms instead of 1.9 s, and **Home**'s totals in 19 ms instead of 1 s ([contacts](../features/contacts.md#know-what-orders-the-list)) | None, on | Both |
| A worker queue each for text replies, translations, call summaries and survey answers, so none holds up live updates and alerts ([the queues](../architecture/overview.md#know-the-worker-queues)) | None, on | Both |
| Info packages, shown as **Autoresponders** ([info packages](../features/info-packages.md)) | `PACKAGES_ENABLED` | AlloPlace |
| Booking in Outlook, Cal.com and Calendly ([calendars](../features/calendar-integrations.md)) | `MICROSOFT_*`, `CALCOM_*`, `CALENDLY_*` | AlloPlace |
| AI replies to texts ([texts answered by the receptionist](../roadmap/sms-ai-replies.md)) | `AI_TEXT_REPLIES_ENABLED` | AlloPlace |
| AI replies on WhatsApp ([WhatsApp](../features/whatsapp.md)) | `AI_WHATSAPP_REPLIES_ENABLED` and a linked number | Both |
| 25 MB of knowledge on Starter and 50 MB on Pro | `pnpm billing apply` | AlloPlace |

No setting has to be added before either upgrade. The new ones for the queues ([.env.example](../../.env.example)) are 8 jobs at a time for each copy unless set.

## Know how it was done

- **Ten reviewers, a part each.** AI reviewers who hadn't written the code took the data, info packages, booking, listings, messages, calls, money, the API, security, and the screens as an owner, a visitor and a customer meet them. Each worked on a copy of its own, with a database that `releases/r3`'s own code had filled and this release had upgraded, and showed most faults by running them.
- **Two rounds of fixes.** Fork PR #381 fixes what reaches people on the day of the upgrade, and fork PR #382 what the switches would have opened, with the screens' faults. Each fix has a test that failed before it.
- **A second look.** Five more reviewers, new to it all, looked only at the fixes and tried the upgrade again. Then every changed screen was opened in a browser, at a laptop's size and a phone's.
- **A third look.** One more reviewer, new to it all, read the ten commits that settled the second look, took seven of their fixes out to see the tests fail, and read this page. A last one read the commits that settled that look in the same way.
- **What it can't show.** OpenAI, Twilio, Resend, Polar, Stripe, Google, Microsoft, Cal.com and Calendly were stand-ins, and the browser was Chromium.

## Know what was found

The ten reviewers wrote down 95 faults: 41 important, 45 minor and 9 critical, which are seven different ones, since three reviewers met the same one. None let a person or a program read another business's data by asking for it. The package file fault came closest, since a page served from the deployment's own address acts with the rights of whoever opens it.

| Critical fault | Who would have met it | Fixed in |
| --- | --- | --- |
| One slow page, or a request that waited for a migration while the migration waited for it, stopped the upgrade halfway | Both, during the upgrade: it stopped 3 trials of 3 | #381 |
| RealInfoBot's published pages lost their address, map and directions | `ca.realinfobot.com`, today | #381 |
| RealInfoBot's AI agents without an address of their own were told to give none, and to answer for one property | `ca.realinfobot.com`, today | #381 |
| Appointment texts gave the business page's address as the place of the visit, even one the page keeps private | `ca.realinfobot.com`, today, and `ca.alloplace.com` from the upgrade on | #381 |
| Bookings in the app and in a linked Cal.com or Calendly didn't see each other, so one person could be booked twice | With a scheduler linked | #382 |
| After a business was handed to a new owner, the former owner's Cal.com or Calendly kept getting its bookings | With a scheduler linked | #382 |
| A file uploaded to a package could be served as a web page of the deployment's own address, script included | With info packages on | #382 |

### Know what reached people on the day

Fork PR #381 also fixed the important faults that no switch held back:

- What a visitor typed during a call's greeting or goodbye never reached the receptionist.
- A branch's receptionist was told to give the head office's address, and RealInfoBot's own sales and support assistants that they answer for one property.
- On RealInfoBot, the API refused a program that adds a receptionist without a location. On both brands, the API's document promised that no answer would ever gain a field, so a strict program broke at each release that added one. It no longer does.
- The dashboard called an address private that texts gave out. The help and the sales assistant said RealInfoBot's one number answers for every home, where it answers for the listing it's set to.
- After a rollback and a second upgrade, receptionists missed what this release knows. The guide has the statement for it ([7.5](../deployment/guide/part-7-operations.md#75-roll-back-a-bad-release)).

### Know what the switches would have opened

Fork PR #382 fixed these before anyone switches them on:

- **Schedulers and Outlook.** One odd answer from Cal.com's or Calendly's sign-in disconnected a business until its owner signed in again. A Calendly move whose answer never came left two bookings, and so did one whose cancellation failed. Appointments didn't follow a business from Google Calendar to Outlook. Event types that the scheduler always refuses were offered, and nobody heard that a linked one was gone.
- **Info packages.** What receptionists offer didn't follow a change of plan. A promised email that bounced was told to nobody. An address given for one package stayed on the contact, and a visitor could put an address on someone else's contact. An address that was stopped once couldn't be brought back.
- **AI replies to texts.** A booking confirmed in French lost its day and time, and a long answer in Chinese or Japanese came out empty. Replies left from the business's newest number instead of the one texted.
- **Screens.** Leaving the package editor lost what was typed, and only the first receptionist in its list could be ticked. A click beside the receptionist dialog threw its text away. With many receptionists, the search hid the very address asked for.

`ca.realinfobot.com` had AI replies to texts and info packages on when it took `releases/r3.1`, so there these fixes count from the upgrade on.

### Look again at the fixes

The second look brought 23 more notes, none of which stops the upgrade, and all are settled in fork PR #382. The ones that mattered: a scheduler that never answers could hold up every business's live updates and alerts; a booking confirmed beside a package's link could lose its day and time; a booking that went through could be told as failed; and, on a small phone, the new dialogs' buttons fell off the screen. Two of the notes corrected advice that the first fixes had given.

The third look found nothing that stops the merge, and nine small things. Eight are settled in the same pull request. The ones that mattered: a visit moved or cancelled just before the text AI failed could be told at the wrong hour; and a second person booked in Cal.com or Calendly at a time another host held was cancelled there again, although the dialog told owners how to avoid it. One stays, since nothing is lost: a booking refused while a slow search beside it still ran is told as one that may still go through. The last reviewer found nothing to wait for either. The one alert that could still go missing is settled, and one habit stays: a caller who has 10:00 in Cal.com or Calendly and asks for 10:30 is offered other times when the two would overlap, as with visits booked in LobbyStack.

### Know what held

- **Money.** For 18 kinds of customer of each brand, made by `releases/r3`'s own code and then upgraded, no plan, price, balance or limit changed, and their next call, text or chat counts the same. Appointment texts use more of the text allowance than before, which is a question below.
- **Businesses kept apart.** The 103 access policies that `0200` rewrites give the same answers as before, on the same rows, for each role that reads or writes them.
- **Programs.** 184 reads and 136 writes with an API key made in `releases/r3` give the same answers in both, apart from new fields and the words of two errors. Webhooks, Zapier, Make and the command line keep working.
- **Calls and chats.** `releases/r3`'s own 1,250 tests of them ran on this release: 1,229 passed, and each of the other 21 fails on an intended change or on a stand-in that lacks a new field.
- **Texts.** No text was lost or answered twice with workers killed, stopped or doubled.

## Know how the upgrade went in the trials

| Trial | Result |
| --- | --- |
| From `releases/r3`, on 47 businesses with 251,203 contacts, 503,126 calls and 1.5 million messages, while the old **Contacts** page read for 8 s at a time | 25, 25 and 27 s, with one migration tried again each time. Before the fix, 3 of 3 stopped halfway |
| From `releases/r3.1`, on two small databases, one with 11,203 contacts and 20,778 calls | 6 to 7 s |
| Under live traffic, 22 upgrades of a small database | None stopped, 16 deadlocks each tried again, and none of the old version's 39,165 operations was lost |
| With a table held for longer than the ten tries | Stops with its reason in the last line, and the next run finishes |
| Killed at 14 moments, and two at the same time | The next run is right |
| The old versions on the upgraded database | The admin's and the domain's own tests of `releases/r3.1` pass, and 73 of `releases/r3`'s 74 test files that use the database: the other checks an exact list of columns |

`0198`, which fills in each contact's last activity, is the only file that takes more than a second, 15 to 43 s on those 251,203 contacts. Changes to a contact wait for it, 8 s at most in the trials; calls and other texts don't.

## Deploy it

### Deploy both the same way

1. **Run the evaluations,** with the deployment's OpenAI key and each scenario at least three times ([voice](../voice/testing.md), [texts](../features/sms-replies-testing.md)): `pnpm voice:eval`, then `pnpm voice:eval --scenario locations --scenario receptionist-hours --scenario web-address`, and `pnpm voice:eval --browser --scenario typed-question --scenario web-link --scenario web-link-missing`. For RealInfoBot add `--scenario listings` and `--scenario packages`, and run `pnpm text:eval`, since its receptionists answer texts.
2. **Try it on a test deployment:** the upgrade itself, a sign-in, a phone call, a call and a chat on a website, and a test appointment's text. Then `pnpm voice:call` against it.
3. **Make a locked backup** of the production database and choose a quiet hour, not 03:00 UTC ([7.3](../deployment/guide/part-7-operations.md#73-database-migrations)).
4. **Give the production's fork the branch.** **Sync fork** only updates a branch that the fork already has, so make `releases/r3.2` there first from this repository's, as RealInfoBot's fork got its `releases/r3.1`.
5. **Upgrade the database first.** In Railway, set only `migrate` to build `releases/r3.2`, under its **Settings** > **Source**, and wait until its log ends with `RLS enabled and forced on 129 tables.` The old version keeps working on the new database meanwhile. A line with "trying it again" is the upgrade giving way to someone's request. If it stops, its last line says why: choose **Redeploy**, and it goes on where it stopped.
6. **Then set the admin, the worker and the control panel** to the same branch. Leave every switch as it is.
7. **Check it:** `/api/health/live` shows the new version and `/api/health/ready` answers, then a sign-in, a call, a chat, a test appointment's text, and STOP and ARRÊT from a test phone.
8. **Look for toll-free numbers.** The team's replies now leave from the number the customer texted, and Twilio blocks texts from a toll-free number that it hasn't verified. If this finds any, have them verified in Twilio's console ([texts](../features/sms.md#know-who-a-text-comes-from)):

   ```sql
   select business_id, e164 from phone_numbers where status = 'active' and e164 ~ '^\+1(800|833|844|855|866|877|888)';
   ```

Two things to tell people afterwards:

- An AI assistant connected before the upgrade can refuse some answers until it connects again, and a client that a strict language, such as Go or Java, generated from the older API document has to be generated again ([the API](../features/api-cli-integrations.md)).
- A link to confirm a new email address that was mailed in the hour before stops working. Asking again sends one that works.

### Add this on `ca.realinfobot.com`

- Set `BRAND_REQUIRED=true` on the admin and the worker, if it isn't yet, so that neither starts without RealInfoBot's brand.
- No `pnpm billing apply` is needed once the one for `releases/r3.1` has run: no plan or pack changed since.
- Addresses that owners typed on their AI agents since `releases/r3.1`, to bring them back on calls, can stay.
- Once the new worker runs, have it tell the other agents which homes are sold or off the market. Signed in to the database as `postgres`:

  ```sql
  insert into outbox_messages (topic, payload, business_id, aggregate_type, aggregate_id, dedupe_key)
  select 'snapshot.refresh', jsonb_build_object('businessId', s.business_id, 'reason', 'listing_status'),
    s.business_id, 'business', s.business_id, 'business:' || s.business_id || ':snapshot:listing-status'
  from (select distinct business_id from receptionist_locations where standard_status <> 'active') s
  on conflict (dedupe_key) do nothing;
  ```

  Without it, a business's agents learn it when something about the business next changes. Running it twice adds nothing.

### Add this on `ca.alloplace.com`

- Do step 6 within 15 minutes of step 5. Three of its migrations queue work for 15 minutes later that only the new worker does in full. If it took longer, run the statement in [7.5](../deployment/guide/part-7-operations.md#75-roll-back-a-bad-release), step 2, once the new worker runs.
- Then run `pnpm billing plan`, `apply` and `verify` with `--brand alloplace` ([open items](../project/open-items.md#do-these-on-the-deployments), item 25). Starter and Pro are off sale while it runs. If it stops, run it again.

## Roll it back

Follow [7.5](../deployment/guide/part-7-operations.md#75-roll-back-a-bad-release). In short:

1. Where AI replies to texts or on WhatsApp are on, switch them off first and wait until the `text-replies` queue is empty. Going back to `releases/r3`, also have each connected Outlook calendar disconnected.
2. Roll back the admin and the worker in Railway. The database stays as it is, and both older versions work on it.
3. Set the services back to the older branch, so that the next deploy doesn't bring this one. On `releases/r3`, `migrate` then shows **Failed**, on a last check that finds columns it doesn't know. That is expected, and nothing waits for it. On `releases/r3.1` it passes.
4. Before going forward again, read what 7.5 says to run once the newer worker is back.

## Switch on what is new

One at a time, on a test deployment first, and never two on the same day. Each needs what only real accounts can show:

| Switch | Try this first |
| --- | --- |
| `AI_TEXT_REPLIES_ENABLED` | `pnpm text:eval` with the deployment's text model, then one business on its own Canadian number ([switch it on](../roadmap/sms-ai-replies.md#switch-it-on-once-its-built)) |
| `PACKAGES_ENABLED` | The Resend webhook with its secret, or bounces go unseen, a test email, a file downloaded from the S3 bucket, and `pnpm voice:eval --scenario packages`, with and without `--browser` ([switch it on](../features/info-packages.md#switch-info-packages-on)) |
| `MICROSOFT_*`, `CALCOM_*`, `CALENDLY_*` | A booking, a move and a cancellation on a sandbox account of each, from a call, a chat and the API ([set each up](../features/calendar-integrations.md#set-up-outlook)). Until two people can be booked at the same time, a business whose people work side by side offers fewer times than it has ([decide this first](../project/open-items.md#decide-these)) |
| `AI_WHATSAPP_REPLIES_ENABLED` | Twilio's sandbox, then a spare number, `pnpm text:eval --channel whatsapp`, and a privacy policy that names WhatsApp ([set it up](../features/whatsapp.md#set-it-up)) |

## Know what's left

None of these blocks the deploy. Each is in the [open items](../project/open-items.md), unless a link says otherwise.

- **Questions for the maintainer** ([decide these](../project/open-items.md#decide-these)): whether RealInfoBot's one number speaks for every home; where its appointment texts take a mailing address from; whether the text allowances grow, now that appointment texts are longer; how many packages a RealInfoBot pack allows; whether a program may save an address given for one package; and whether an assistant connected before may use what a release adds to its permission.
- **Untried for real:** Outlook, Cal.com, Calendly and WhatsApp on real accounts, and the changed screens in Safari, in Firefox and on an iPhone ([test these](../project/open-items.md#test-these)).
- **Older than the release:** a text's words and number are kept for ever ([encrypt conversations](../roadmap/conversation-encryption.md)), deleting a very large business takes minutes, and the worker says it is ready while Redis is away.
- **Smaller gaps of the new features:** the job that takes a booking to its scheduler shares the `default` queue, two people can't be booked in a scheduler at the same time, and Zapier and Make can't send the email address that Calendly needs ([API gaps](../reference/api-gaps.md)).
