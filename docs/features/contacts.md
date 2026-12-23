# Keep track of contacts

A contact is the person behind a business's calls, texts, chats and appointments: one row in `contacts` for each person in each business, which the receptionist makes by the caller's number, a WhatsApp message, an email or phone number given in the website chat, a website call, a booking or the API. The dashboard's **Contacts** page lists them, 50 a page, whoever was last in touch first, with a search by name, phone or email and a **Blocked** filter, and a contact's page shows their calls, messages and appointments.

This page says what orders the list and how it stays fast however many contacts a business has. Checked against the code of the contacts speed fix, fork PR #378, on `develop/WhatsApp` since 2026-12-22 (migrations `0195` to `0200`), and on `develop/r3.2` since fork PR #379 the same day.

## Know what a booking changes

A booking saves the name and the email address it was given on its contact, each only when the contact has none (`findOrCreateContactByPhone` in `packages/domain/src/server/contacts.ts`). A WhatsApp profile's name counts as none ([WhatsApp](whatsapp.md#contacts)). It is the same for a service that books in LobbyStack and one that books in [Cal.com or Calendly](calendar-integrations.md#know-how-a-booking-goes), whether the booking comes from a call, a text, WhatsApp or the API.

A booking from the website, in its chat or on a browser call, changes nothing on a contact that was there before: a visitor can't prove that the number they give is theirs. After a browser call, its summary names only a contact without a number, such as the call's own. A contact that the booking makes keeps both. Since fork PR #382; before, anyone who knew a customer's number could put their own address on that customer's contact, and mail meant for the customer could then go to them.

## Know what orders the list

Each contact keeps the time it was last in touch, `contacts.last_activity_at` (migration `0197`), and the list sorts by it, newest first, then by id. It is the latest of:

- the contact's creation;
- the start of each of its calls;
- the newest message of each conversation that names it: website chats, texts and WhatsApp chats;
- the start of each of its appointments, once that start has passed.

Editing a contact, blocking it or giving it a keypad PIN doesn't count. That is what the list counted before, when it worked the time out for every contact of the business on every page it read: 7.4 seconds at 5,000 contacts, and over five minutes at 50,000, on a bench copy.

- **It moves as the write commits.** Triggers on `calls`, `messages`, `conversations` and `appointments` raise a contact's time when a new call, message or started appointment is later. A call, conversation or appointment that moves to another contact or to an earlier time, and one that is deleted, has the time worked out again for the contact it leaves (`app.recount_contact_last_activity`). The raises and the moves run as the transaction that writes the row commits, after everything else it does, reading the row as it is then: they are constraint triggers, deferred, the first in the schema. Deletes run as their statement ends, as they need the rows they removed.
- **No write holds the contact while it waits.** Run as each statement ended, a reply saved while a STOP came in held the contact and waited for the conversation, while the STOP held the conversation and waited to opt the contact out, and PostgreSQL ended one of them with a deadlock. Run at commit, the reply touches the contact last. A raise also passes by a contact that another transaction holds at that moment (`SKIP LOCKED`), and the worker makes it within five minutes.
- **The worker catches up every five minutes.** The worker's `activity.refresh` job, which also keeps the count that the **All businesses** page reads ([all businesses](all-businesses.md#know-how-the-count-runs)), runs `app.refresh_contact_activity`. It raises the times a trigger passed by, from the calls and messages of the last hour, counts each appointment whose start has passed since, which no write marks, and fills in any time that is missing, 1,000 contacts at a time for up to 15 seconds a run (`refreshContactActivity` in `packages/domain/src/server/contactActivity.ts`). Only the worker may run it. A run logs `ops.contact_activity.refresh`, with `filled` and `raised`, only when it filled times in, such as for contacts the deploy's backfill passed by while another transaction held them ([guide 7.11](../deployment/guide/part-7-operations.md#711-logs-error-ids-and-following-one-call)).
- **The deploy fills it in once.** Migration `0198` works the time out for every contact that existed before, in one statement: 20 seconds on a bench copy with 255,000 contacts, and under a second below 12,000. A change to a contact it has reached waits until it ends. It needs a role that sees every row, as the guide's migrate has by signing in as `postgres`. Under any other it skips with a notice, and the worker's pass can't fill the times in either, since its function runs as the role that ran the migrations, so those contacts sort last ([guide 7.3](../deployment/guide/part-7-operations.md#73-database-migrations)).

A contact whose time is still missing, between those two, sorts last. The release still serving while a deploy finishes never reads the column, and the triggers keep it current for the rows that release writes.

## Know what a page reads

`GET /api/contacts` (`listContacts` in `packages/domain/src/server/contacts.ts`) reads the page's contacts in the order of an index, `contacts (business_id, last_activity_at DESC NULLS LAST, id)` (migration `0199`), and only then counts the calls, messages and appointments of those contacts, through the indexes on `calls (business_id, contact_id, started_at)` and `appointments (business_id, contact_id, starts_at)` (migrations `0195` and `0196`) and `conversations_contact_idx`. The total counts every contact that matches the search or filter. Its answer is the same as before the speed fix, with the time in `lastInteractionAt` ([routes](../reference/routes.md)).

Every query also checks the person's membership once, not once for each row it reads, since migration `0200` ([multitenancy](multitenancy.md#know-how-businesses-are-kept-apart)).

On a bench copy of 42 businesses with 255,000 contacts, 510,000 calls, 1.5 million messages and 102,000 appointments, read as `lobbystack_app` under row-level security:

| What | Time (median) |
| --- | --- |
| The first page of a business with 50,000 contacts, total included | 17.8 ms |
| Page 500 of the same business | 68 ms |
| The **Blocked** filter | 23 ms |
| A search by name, phone or email, which has no index | 158 ms |
| The worker's pass, nothing to fill in | 44 ms |
| The worker's pass, filling in 1,000 contacts | 180 ms |

## Know where the code is

- The list and a contact's page: `listContacts` and `getContactDetail` in `packages/domain/src/server/contacts.ts`.
- The worker's pass: `packages/domain/src/server/contactActivity.ts`, called from `apps/worker/src/activity.ts`.
- The v1 API's contact operations: `packages/domain/src/server/publicApi/contacts.ts`, with their schemas in `packages/shared/src/publicApi/contactSchemas.ts`. They left `publicApi/operations.ts` and `schemas.ts`, the API's two largest files, whose size ceilings went down with them (`scripts/module-size-budget.json`), so new contacts API code goes in these files or new ones.
- The column and the three indexes: `packages/db/src/schema/contactActivity.ts`, spread into `contacts`, `calls` and `appointments` in `packages/db/src/schema/index.ts`. That file is at its size ceiling, so a new contacts column goes in a module of its own the same way, as WhatsApp's do in `schema/whatsapp.ts`.

## Know how it's tested

- `packages/domain/src/server/contactActivity.integration.test.ts`: the time each kind of row sets, never back and never to an appointment still to come; a deleted call or chat, a chat that moves between contacts, and a business deleted with everything in it; the worker's pass filling in and raising, in batches and within its time, and only for the worker; a new text that never waits for a contact another transaction holds; a STOP and a reply saved at the same moment, which no longer deadlock; rows saved and deleted in one transaction, which leave the time alone; and the list's order, paging without gaps and counts on each row.
- `packages/domain/src/server/tenantPolicies.integration.test.ts`: every tenant policy checks membership in a subselect joined by `AND` to the row's own business, a member reading many rows checks it once, and a non-member or a canceled business sees nothing.
- `apps/worker/src/activity.test.ts`: the job logs `ops.contact_activity.refresh` only when it filled times in.
- `VERIFY_RLS_BEHAVIOR=true pnpm db:verify-rls` also checks that someone who isn't a member reads no contacts or services.
