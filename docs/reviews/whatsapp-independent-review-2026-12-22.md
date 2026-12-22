# Review AI replies on WhatsApp independently

On 2026-12-22, after [the branch's own load test and review](whatsapp-2026-12-22.md) had found eight defects in [AI replies on WhatsApp](../features/whatsapp.md), the maintainer asked for a full independent review of `develop/WhatsApp` and a look at the feature itself, to make sure the code is ready for production. This page keeps how it was done, the answer, what happened to each finding, and what is left.

## Know the answer

The code is ready for a pilot, and for a merge on the maintainer's word. It wasn't before this review: the first round found one critical defect and 28 important ones, among them ways to lose a customer's message. No finding showed one business's data to another. What no review could settle is a real WhatsApp number and a real text model, and both come before a customer does ([what's left](#know-whats-left)).

- **The critical one: anyone on WhatsApp could set off alerts without a limit.** Each message the receptionist left to the team emailed every member, and texted those who chose texts. Messages on WhatsApp are free to send from anywhere, so 100 of them to a team of five, one of whom chose texts, sent 500 emails and 100 texts. A chat now alerts once until somebody answers in it, and at most once an hour while nobody does: 5 emails and one text.
- **Messages and replies got lost in an outage.** With the database gone for 25 seconds and 40 messages waiting, none was answered and nobody was told. Now 32 are answered, and 8 go to the team with an alert. Twilio also has a second address to try when the admin can't take a message.
- **Some replies couldn't arrive, or could reach the wrong phone:** to a customer who hides their number once somebody saved another for them, and after a business's WhatsApp number was replaced.
- **The receptionist promised what the team can't do.** On Friday evening it said the team would write once the business is open, when WhatsApp's 24 hours end before Monday.
- **A first reply could leave out that an AI answers, or that a person is a message away,** which Meta's rules ask for.
- **Appointments carried the customer's WhatsApp profile name,** such as a nickname, not the name they gave.

| Round | Read | Found | Settled on the branch |
| --- | --- | --- | --- |
| First, nine reviewers | The whole branch at `4fbe8618`, and the feature in use | 65: 1 critical, 28 important, 36 minor | 58; the other 7 are older than the branch and wait in the open items |
| Second, three reviewers | The first round's fixes, at `9279987e` | 21: 6 important, 15 minor, most of them made by the fixes | All |
| Third, one reviewer | The second round's fixes, at `83656245` | 4, all minor, and two leftovers of the second round's | All |

## Know how it was done

- **Scope:** every file `develop/WhatsApp` changes against `develop/r3.2` at `b2b3a322`.
- **Nine parts, a reviewer each:** receiving a message; the reply job and its queue; sending, statuses and Twilio's and Meta's documentation; what the receptionist says; the dashboard's screens; the API, webhooks and integrations; security and privacy; running, upgrading and rolling back; and one who used the feature as a customer, a team member and an owner, with about 375 messages in 150 chats through the production builds and stand-ins for Twilio and the model.
- **Independent:** the reviewers were AI agents, as the author of the code is, but none had written any of it, and none was told what the branch's own review had found. Each had a copy of the code and a database, had to prove a finding by running it where that was possible, and had to say what couldn't be settled.
- **Each finding was checked against the code** before anything changed. A confirmed defect got a test that failed first, then the smallest fix. Words and documents were read.
- **Every check on GitHub** ran on the result of each round.

## Know what happened to each finding

A row holds more than one finding where they share a fix. *Older* means the code before WhatsApp did the same, by text.

| Area | Severity | What the review found | What changed | Test or check |
| --- | --- | --- | --- | --- |
| Alerts | Critical | One person could set off alerts without a limit | One a chat until somebody answers there, then again at most once an hour (`queueUnansweredAlertInTransaction`) | `receive.integration.test.ts`, `reply.integration.test.ts` |
| Alerts | Minor, older | Reaching the day's cap after the hour's told nobody, since both shared one alert | One alert for each cap | `job.integration.test.ts` |
| Opting out | Important | `STOP` and `START` in turn sent a paid confirmation each time: 40 for 40 | Four a day for a customer; each still counts | `receive.integration.test.ts` |
| Receiving | Important | A message was lost when the admin couldn't take it, since nothing said to give Twilio a second address, as each texting number has | The setup steps ask for the sender's fallback address ([register the number](../features/whatsapp.md#register-the-number)) | Read; a message Twilio sends twice is saved once |
| Receiving | Important, older | A transaction that met a deadlock never ran again: the check read the wrong error | It runs again, up to three times (`packages/db/src/client.ts`), and a request keeps its body for the second run | `client.test.ts`, `reliability.integration.test.ts`, `request-input.test.ts`, `http.test.ts` |
| Receiving | Important, older | A copy of each message's words and sender was kept for good, past the 365 days its words last | WhatsApp's copy holds only Twilio's ID, the number written to and how many files came. The texts' copy goes with [phase 0 of encrypting conversations](../roadmap/conversation-encryption.md#build-it-in-phases) | the route's `route.test.ts` |
| Receiving | Important | A message to a number nobody had linked was answered 200 and left no trace | A log line for the operator, `ops.twilio.whatsapp_unlinked` | the route's `route.test.ts` |
| Receiving | Minor | A body of any size was read before the signature was checked | 256 KB at most; the texts' webhooks are an [open item](../project/open-items.md#decide-these) | the route's `route.test.ts` |
| Contacts | Important | A phone number saved for a customer who hides theirs got their replies, and passed for proof of who they are | Replies go to who wrote, and the API answers 409 | `publicApi.integration.test.ts`, `send.integration.test.ts` |
| Contacts | Important | A booking, and a call's summary, kept the profile's name over the one the customer gave | The name they give takes the profile's place, never that of a name given before (`nameContactInTransaction`) | `receive.integration.test.ts` |
| Contacts | Important | `contact.created` went out with neither a phone nor an email, which can stop a customer's automation | It doesn't, as for a caller who hides their number | `receive.integration.test.ts` |
| Contacts | Minor | A name of invisible characters showed an empty title; a contact that became another's lost the name the team gave | The number shows instead; the name moves along | `receive.integration.test.ts` |
| The reply job | Important | The team's text on one channel took the customer's chat on the other from the receptionist, and dropped the answer it was writing | Each chat follows its own **Take over** and **Resume AI** | `reply.integration.test.ts` |
| The reply job | Important, older | An outage of 15 seconds ended every waiting reply without a word to anyone | The job tries for about 3 hours; a message too old by then goes to the team | the worker's `textReplies.test.ts`, `packages/jobs/src/index.test.ts` |
| The reply job | Important, older | Two messages saved in the same millisecond were both answered, and the tools ran twice | Time, then ID, says which is newer | `job.integration.test.ts`, `reply.integration.test.ts` |
| The reply job | Important | A document sent without a word was answered by its file name | It goes to the team, as other files do | `history.test.ts`, `reply.integration.test.ts` |
| The reply job | Minor | A question followed by `STOP` and `START` went unanswered; one burst makes every business wait at 8 slots, as for texts | It's answered; the feature page gives the numbers and when to raise the slots | `reply.integration.test.ts`; read |
| Sending | Important | After another number took the first one's place, replies were refused, and **Messages** gave a wrong reason | They are held, and **Messages** says the number isn't connected | `send.integration.test.ts` |
| Sending | Important | Meta locks a number that sends nothing for about 30 days, and nothing said so | [Keep the number in use](../features/whatsapp.md#register-the-number), in the docs and the help pages | Read |
| Sending | Important, older | A customer's file of 10 to 16 MB couldn't be opened | 16 MB, WhatsApp's own limit | the media route's `route.test.ts` |
| Sending | Minor | No reason for refusals that come later; a reply over 1,600 characters failed without one; trial steps that can't work on Twilio's sandbox | **Messages** gives the reason; the box stops at 1,600; the steps are right | `smsReach.test.ts`, `live-messages-whatsapp.test.tsx`; read |
| What it says | Important | Outside opening hours it promised a message the team can't send, and the alert gave no deadline | It asks the customer to write again once the business is open, and the alert names the 24 hours | `tools.text.test.ts`, `reply.integration.test.ts` |
| What it says | Important | A first reply could leave out the AI, or the person, above all where the business sells an AI | The line goes in front unless the reply says both itself, which is read in every language a business can pick (`introduces`) | `whatsappReplies.test.ts` |
| What it says | Important | A link in WhatsApp's bold was taken out as made up when it held `_` or `~` | It stays, without the marks around it | `whatsappReplies.test.ts` |
| What it says | Minor | Meta forbids asking for card and ID numbers, and nothing told the model | A rule that a business's own can't undo | `whatsappReplies.test.ts` |
| What it says | Important | No real model has read the WhatsApp prompt, and the evaluation let mistakes pass | A setup step asks for the run, and the judge is stricter; the run is the maintainer's | `whatsapp-scenarios.test.ts` |
| Dashboard | Important | A voice note looked like a document | It says **Voice note** | `live-messages-media.test.tsx` |
| Dashboard | Important | **Notifications** called WhatsApp's alerts texts, so switching texts' off silenced them unseen | Its words name both, to a business with a WhatsApp number | `settings-notifications.test.tsx` |
| Dashboard | Important, older | **AI Active** stayed on while the replies had run out, or for a blocked customer | It goes, in **Messages**, until the receptionist answers again | the messages route's `route.test.ts`, `reply.integration.test.ts` |
| Dashboard | Minor | The reply box stayed open after the 24 hours; the block dialogs, the hints, the paused alert and other words left WhatsApp out; a failed load hid the settings | It closes; they name it; the settings offer **Retry** | `live-messages-whatsapp.test.tsx`, `live-agent-text-settings.test.tsx` |
| Dashboard | Minor | Nothing told an owner who changes the phone number that WhatsApp ends with the old one; an emoji broke a contact's initials | The dialog says so; the emoji stays whole | `settings-phone-number.test.tsx`, `live-overview-surface.test.tsx` |
| Operator's script | Important | It linked a number that can't exist, and said it works | It refuses one, and a business that isn't active, and says which number it replaces and what still arrives after `unlink` | `senders.integration.test.ts`, `scripts/whatsapp-sender.test.ts` |
| Privacy | Important | The steps for a person's request for their data, or to delete it, missed what WhatsApp adds | The guide's steps cover the ID, the profile name and the opt-out ([7.9](../deployment/guide/part-7-operations.md)) | Read |
| Tests | Minor | Eight one-line mistakes passed every test | A test for each | In the tests of receiving, replies, sending, the API and the numbers |
| Docs | Minor | The rollback's effects, the released number's log line, the privacy policy, `channel` in `text.received`, the opt-out the API doesn't show, quoted messages, leftovers and the help pages | Each written, or listed among [the API's gaps](../reference/api-gaps.md) | `pnpm help:kb`, `pnpm api:openapi`, the links |

The second round, on the fixes:

| Area | Severity | What the review found | What changed | Test or check |
| --- | --- | --- | --- | --- |
| Alerts | Important | After the team's answer, the customer's next message could alert nobody; a team that phoned instead heard nothing more | The alert counts from the answer before the message, and comes back each hour | `reply.integration.test.ts`, `receive.integration.test.ts` |
| Alerts | Minor | A late message alerted a team that had answered it | It doesn't (`replied_since`), by text too | `decide.test.ts`, `reply.integration.test.ts` |
| Names | Important | A caller who said "I'm good" was renamed "good"; a name equal to the profile's was replaced later | Only a name the caller gives as theirs counts, and a given name stays | `receive.integration.test.ts` |
| Links | Important | A real link beside Chinese, Japanese, Korean, Hindi or Arabic was taken out, by text too | It ends where such letters begin, and a space follows | `whatsappReplies.test.ts`, `webAddresses.test.ts` |
| What it says | Important, rare | 17 of 18 half introductions still went out as they were, such as one that names an AI the business sells | All 18 get the line | `whatsappReplies.test.ts` |
| What it says | Minor | "Soon", five minutes before the weekend; the line for a customer who had just asked for a person | "Write to us again if you don't hear back"; no line then | `tools.text.test.ts`, `whatsappReplies.test.ts` |
| Requests | Minor | The v1 API's second run after a deadlock had no body left; a form without a length was read whole | It keeps one; the limit counts as it reads | `http.test.ts`, the route's `route.test.ts` |
| Dashboard | Minor | A fast clock kept a chat open; **AI Active** beside "you can't write here"; a passed limit still showed; WhatsApp named to a business without it | Each fixed | `live-messages-whatsapp.test.tsx`, the routes' tests, `reply.integration.test.ts` |
| Script, evaluation, guide | Minor | What still arrives after `link`; replies the judge let pass or failed wrongly; when it's safe to roll back; rules no test held | Each fixed | `scripts/whatsapp-sender.test.ts`, `whatsapp-scenarios.test.ts`; read |

The third round, on the second's fixes:

| Area | Severity | What the review found | What changed | Test or check |
| --- | --- | --- | --- | --- |
| What it says | Important, rare | "I'm the AI assistant, not a human" counted as an offer of a person | A denial offers none | `whatsappReplies.test.ts` |
| What it says | Minor | Correct introductions in other words got a second one; "I'm happy to help" passed for one | More ways to say it are known, and that one isn't | `whatsappReplies.test.ts` |
| Links | Minor | A made-up link to a site whose name is in Chinese, Japanese or Korean letters stayed | It goes, on both channels, and the business's own is found on a call | `textReplies.test.ts`, `webAddresses.test.ts` |
| Alerts | Minor | A picture sent while the receptionist answered an earlier message could alert nobody, and the docs' list of alerts missed an exception | It alerts, and the list has it | `reply.integration.test.ts`; read |

Kept as they are, each a ruling the maintainer can change:

- **An unanswered WhatsApp chat alerts at most once an hour,** up to 24 times a day (`UNANSWERED_ALERT_EVERY_MS`). A text still alerts for each message.
- **A booking names a contact who had no name,** also one who called or texted, where only a call's summary did before. On a call, "Ana" replaces the profile's "Ana Lopez".
- **The block dialogs name WhatsApp on every deployment,** since a block there holds as soon as WhatsApp is on.
- **When in doubt, the first reply says it twice.** Rarer ways to introduce itself, such as "Maple Dental's AI assistant here", still get the line in front: clumsy, where leaving it out would break Meta's rule.
- **An emptied contact stays.** When a customer who hid their number shows it, and it already belongs to a contact, their chats, a block and the name the team gave move to that one. The other stays without a number, since an appointment or a file may point to it.
- **A page whose own address holds Chinese, Japanese or Korean letters** is cut where they begin, unless it's percent-encoded, as browsers copy it: words written right after a link are far more common.

## Know how sure this is

- **The tests notice when a fix breaks.** The second round put 60 one-line mistakes into the code, one at a time and most of them into the fixes, and the tests caught 59; the last has a test now. The third took nine fixes out, one at a time, and a test failed each time.
- **Texts still work as before.** `develop/r3.2`'s own tests of texts ran on this code: 347 passed, and the 10 that didn't compare something changed on purpose, such as a record's new `channel` field.
- **Under load:** about 2,500 webhooks in 45 seconds, for three customers and with real deadlocks among them, and none failed. Ten messages at once from one customer sent one alert, and ten customers one each. The list of a business with 20,000 chats takes 0.19 to 0.24 s, where it took 0.18 s before.
- **Found sound by the reviewers:** taking in many messages at once, one business kept from another, migration `0194` and its indexes, a worker that dies in the middle, the allowance taken once a reply, statuses in any order, the prompts of texts, chats and calls (the same as before in 2,827 comparisons), a rollout in either order and the way back, accessibility, and the four languages.
- **What it can cost at most,** by the caps and the prices of the day: $0.81 a day for one customer, $4.80 for one business and $32 for a deployment, or $2.60, $15 and $103 if every message were of the greatest length.

## Know what's left

**Before a customer writes,** the maintainer's: a real number, first on Twilio's sandbox ([set it up](../features/whatsapp.md#set-it-up)), and `pnpm text:eval --channel whatsapp` with the deployment's text model.

**Only a real number can show:**

- what Twilio sends for a reaction, an edited or a deleted message, and for a PDF without words
- what happens to a customer's message over 1,600 characters, and to a reply between 1,024 and 1,600
- whether a customer who hides their number can be answered in Canada
- whether Twilio's price for a message includes Meta's fee
- how a locked number (error 63051) shows, and whether one message a month keeps it open
- whether a voice note plays once downloaded on an iPhone or a Mac
- where phones end a link, and the names of the fields in Twilio's console

**Older than the branch,** found on the way and left as they are, since each touches more than WhatsApp ([open items](../project/open-items.md#build-these-next)):

- Someone who joins a team by invitation sees an empty **Home**, **Messages** and **Calls**, and choosing the business in the switcher changes nothing. It matters most here: the team answers what the receptionist leaves to it.
- The alert emails name neither the customer nor the chat.
- **Home** shows a message taken in a chat as a call's callback, which nobody can open or clear.
- **Resume AI** leaves the question that is waiting unanswered until the customer writes again.
- A reply goes out twice when the save fails right after Twilio took it.
- A blocked contact's messages are still translated.
- A customer's number that arrives at the same instant on two channels fails one message, which the fallback address then saves.

**Rules to read before a pilot:** Meta keeps health information off WhatsApp where the law asks for more protection, Twilio's typing indicator is outside its HIPAA and PCI coverage, and Meta's terms on AI providers matter to a brand whose product is an AI. A lawyer should confirm how Canada's anti-spam law (CASL) reads a reply on WhatsApp: its text couldn't be opened from here.
