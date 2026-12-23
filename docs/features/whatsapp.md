# Answer customers on WhatsApp

A customer who writes to a business's WhatsApp number gets an answer from the same receptionist that answers its calls, website chats and texts, and the team sees the chat in **Messages**. WhatsApp comes through the deployment's own Twilio account, which carries it much as it carries texts, so almost everything here is the [texts'](sms.md) code with the channel passed through it. It is built on `develop/WhatsApp`, cut from `develop/r3.2` at `b2b3a322` on 2026-12-22 and merged back into it the same day by fork PR #379, and it is off unless the deployment sets `AI_WHATSAPP_REPLIES_ENABLED` and the business turns on **Answer WhatsApp**. It hasn't been tried with a real WhatsApp number yet ([open items](../project/open-items.md)).

This is stage 1: a number the deployment's operator registers in its Twilio account, such as the brand's own sales line, and links to one business. A WhatsApp number for each business under its own name, messages after the 24-hour window and voice notes are [stage 2](../roadmap/whatsapp-next.md).

## Know what it gives

- **The receptionist answers within about half a minute,** at any hour, in the customer's language, with the knowledge, services, hours, listings and booking rules it has everywhere else. The customer sees that their message was read and that a reply is being written.
- **The team has the same controls as for texts:** the receptionist's replies are marked, a reply from the team takes the chat over, and **Resume AI** gives it back. A customer who asks for a person gets one.
- **One number for everything:** the business's phone number can take calls, texts and WhatsApp at once. Each customer has one contact, with a conversation for texts and another for WhatsApp.
- **Nothing changes for a business without a WhatsApp number:** it sees none of the settings, filters or links on this page.

## Set it up

The operator does this once for each number. Twilio's labels are from its documentation on 2026-12-22 ([register a sender](https://www.twilio.com/docs/whatsapp/self-sign-up), [the sandbox](https://www.twilio.com/docs/whatsapp/sandbox)).

**The business needs AI SMS replies on its plan.** [Free includes none](../billing/README.md#know-the-plans), so there the team gets every message. Starter, Pro and prepaid packs include some, and a self-hosted business has no limit. To try WhatsApp with a business on Free, put it on Enterprise with `pnpm lobbystack billing managed-plan`.

### Try it on Twilio's sandbox first

The sandbox needs no approval from Meta: it lends a shared number, +1 415 523 8886, to people who join it.

1. Set `AI_WHATSAPP_REPLIES_ENABLED=true` on the admin and the worker of a test deployment, and let both redeploy.
2. Link the sandbox's number to your test business, as in step 4 below: `--number +14155238886`.
3. In Twilio's legacy console, open **Try WhatsApp**, accept the terms, and under **Sandbox settings** set **When a Message Comes in** to `https://<your address>/api/webhooks/twilio/whatsapp` with `POST`.
4. In the dashboard, open **AI settings** and turn on **Answer WhatsApp**. It saves at once.
5. From a Canadian or US phone that doesn't hide its number, since the sandbox knows no WhatsApp usernames, send `join <your sandbox code>` to the sandbox's number on WhatsApp, then a question. The sandbox forgets a phone after three days, takes one message every three seconds, and refuses to write to a phone that hasn't joined (error 63015). It can't show an [opt-out](#opt-out): `STOP` leaves the sandbox itself, so nothing reaches the phone after it. Try that on a registered number.

### Register the number

1. **A number that isn't on WhatsApp.** Use a number of the deployment's Twilio account, for a business your own company runs: Twilio has companies that register numbers for their customers join [Meta's program](https://www.twilio.com/docs/whatsapp/self-sign-up) first, which is [stage 2](../roadmap/whatsapp-next.md). One that is already on the WhatsApp or WhatsApp Business app has to leave it first. Use a spare number the first time, and check that calls and texts to it still work afterwards.
2. **A Meta business portfolio** you administer. Meta's business verification isn't needed to start, but without it the account holds two senders at most.
3. In Twilio's console, open the **WhatsApp** tab under **Phone numbers & senders** (in the legacy console, **Messaging** > **Senders** > **WhatsApp Senders**) and click **Create new sender**. Choose the number, click **Continue with Facebook**, sign in, pick the portfolio, and make a WhatsApp Business account with the display name customers will see. A Twilio number that takes texts gets its code by text, and the console shows it. Meta reviews the display name afterwards.
4. **Link the number to its business,** from a copy of the code with the database within reach ([how to reach it](../deployment/guide/part-7-operations.md#connect-a-whatsapp-number)):

   ```sh
   pnpm whatsapp-sender link --business <business ID> --number +16045550100 --display-name "Maple Dental"
   ```

   The business's ID is in its **Settings** > **API keys**. `pnpm whatsapp-sender show --business <ID>` says what a business has, and `unlink` takes its number away; messages to a number that is also the business's phone number still arrive, for the team to answer by phone or text, until its sender is deleted at Twilio. A business has one WhatsApp number, and a number belongs to one business. Only the operator can link one: a number tied to the wrong business would hand it someone else's customers.
5. **Point its messages at the admin.** With **Edit Sender**, set the webhook for incoming messages to `https://<your address>/api/webhooks/twilio/whatsapp` with `POST`, and its fallback to the same address *(the fields' names not confirmed)*. By itself Twilio tries again only when it couldn't connect; with the fallback, a message whose first request fails, as in a moment without the database, gets one more try, as a text does, and without it never reaches **Messages**. The address must have the same origin as `TWILIO_SMS_WEBHOOK_URL`, which the admin checks Twilio's signature against. Delivery statuses need nothing: each message names `TWILIO_STATUS_CALLBACK_URL` itself.
6. **Hear it first.** Run `pnpm text:eval --channel whatsapp` with the deployment's text model, and read the conversations that fail ([testing](sms-replies-testing.md)). Have the privacy policy say that WhatsApp messages are processed by an AI provider.
7. **Switch it on.** Set `AI_WHATSAPP_REPLIES_ENABLED=true` on the admin and the worker. Then an owner or admin turns on **Answer WhatsApp** in **AI settings**.

**Keep the number in use.** Meta locks a number with no traffic for about 30 days, and then nothing goes in or out of it ([Twilio's error 63051](https://www.twilio.com/docs/api/errors/63051)). LobbyStack only ever answers on WhatsApp, so a number nobody writes to stays silent. Register one shortly before you switch answers on, and write to it from your own phone at least once a month, so that it answers. A locked number has to be registered again, from step 3.

**When a number goes back to Twilio,** its link has to go with it, since whoever gets it next could be another business. A number LobbyStack gives back itself, after a change, a release or a plan's end, is unlinked as it goes, and the worker's log warns you to delete its sender in Twilio's console. An owner who changes the number reads before the change that the new one won't be on WhatsApp. A deleted business takes its link with it, without that warning. Before you release one in Twilio's console by hand, unlink it ([release a number](../deployment/guide/part-7-operations.md#721-buy-change-and-release-numbers)).

## Who gets an answer

The reply job asks the same questions as for a text, in the same order (`decideTextReply`), with one rule of its own: the receptionist answers customers with a Canadian or US number, from any number the business has on WhatsApp. The texts' rule, Canadian local numbers only, comes from the carriers, which WhatsApp doesn't have.

The team gets **New message needs a reply** instead when:

- the deployment's switch, **Answer WhatsApp** or the receptionist's own **Answer its texts** is off
- the customer's number is outside Canada and the US, or they [hide it](#contacts)
- the message is only a voice note or a file, or only a picture where the receptionist doesn't [look at pictures](sms.md#let-the-receptionist-read-pictures). Twilio gives a document's file name as the message's words, which don't count as any
- the message came blank, as those of someone who has disappearing messages on do ([Twilio's list of what comes blank](https://help.twilio.com/articles/19191283763355-Why-Am-I-Receiving-Blank-Inbound-WhatsApp-Messages-)); **Messages** says so in place of the words
- the team has the chat, or the customer opted out and wrote again
- the message is more than 10 minutes old when its turn comes and nobody on the team has written there since, a cap is reached, the month's replies are used up, or the reply failed

**One alert a chat, not one a message.** Texts alert the team for each one the receptionist leaves. On WhatsApp a chat alerts once, then again after the team or the receptionist has answered in it and the customer writes once more. While nobody answers there, as when the team phoned the customer instead, it alerts at most once an hour. Anyone in the world can write there for free, so an alert for each message would let one person fill the team's inbox and use up the number that sends everyone's alerts.

With the deployment's switch off, messages still arrive in **Messages** and the team answers them there. With no number linked, a message to a business's phone number still finds the business, but nothing can go out until the number is linked.

The caps are the texts' and count both channels together: 20 replies an hour and 50 a day in a chat, 300 a day for a business, and `AI_TEXT_REPLIES_PER_DAY` for the deployment.

## What a reply looks like

- **One message,** at most 1,600 characters, in WhatsApp's own marks: *bold*, lists with hyphens, plain addresses. The model is asked to stay under 500 (`packages/agent-core/src/whatsappReplies.ts`).
- **The first reply of a chat says who is writing** and that a person is a message away: "You're chatting with Maple Dental's AI assistant. You can ask for a person at any time." Meta asks for a clear way to reach a person in any automated chat ([its policy](https://whatsappbusiness.com/policy/)). The model says both in the customer's language, and the line goes in front of a reply that leaves out either, such as one that only names an AI the business sells, or only says it isn't a person.
- **A customer who asks for a person** hears that someone from the team will write there soon, and that they can write again if they don't hear back, which starts another [24 hours](#the-24-hour-window). Outside opening hours nobody promises an answer in the chat, since the 24 hours may be over by Monday: the receptionist says someone will get back to them once the business is open, and that they can write there again then.
- **No card or ID numbers.** The same policy forbids asking for full payment card, bank account or ID card numbers, so the receptionist never does there, even when one of the business's rules says to. It also keeps health information off WhatsApp where the law asks for more protection than WhatsApp has: a clinic checks that before its number is linked.
- **Several messages in a row get one answer,** to the last: the job waits 8 seconds after each message, and an older message's job stays quiet once a newer one came.
- **Read, then typing.** As the job starts writing, it asks Twilio to mark the message read and show that a reply is being typed, for up to 25 seconds ([Twilio's typing indicator](https://www.twilio.com/docs/whatsapp/api/typing-indicators-resource)). Twilio still calls that a public beta, so the reply never waits for it, and a refusal only leaves the log line `text_reply.typing_unavailable`.
- **Pictures, files, a sign's code or an MLS® number, info packages and bookings** work as they do [for texts](sms.md). A place the customer shares arrives as a line with its name and coordinates. When a customer replies to one message in particular, WhatsApp shows them the quote, but neither the receptionist nor **Messages** has it, so "this one, please" may need a question back. The receptionist doesn't ask about appointment texts there: a booking made on WhatsApp promises none.

## The 24-hour window

WhatsApp lets a business write freely for 24 hours after a customer's last message. After that it takes only templates that Meta approved, which stage 1 doesn't have.

- The receptionist always answers inside the window, since its job drops a message older than 10 minutes.
- In **Messages**, a chat whose window closed says so in place of the reply box, an open one within a second or two of its end, and the customer's next message opens it again. The team's alerts about a chat end with the 24 hours too, since someone may read Friday's on Monday.
- The window belongs to the number the customer wrote to. After another number takes its place, a chat can't be answered until the customer writes to the new one, and **Messages** says the number isn't connected.
- A reply that was still waiting when the window closed fails with the reason instead of waiting (`whatsappReachInTransaction`), as does one Twilio refuses with error 63016.

## Contacts

WhatsApp gives each customer an ID for the business and, unless they hide it behind a username, their phone number. A contact is found by either (`packages/domain/src/server/whatsapp/contacts.ts`):

- **With a number,** the customer is the same contact as when they call or text. Until someone gives the contact a name, it goes by the customer's profile, as of their latest message. The name they give for a booking or on a call takes the profile's place, except on the website ([contacts](contacts.md#know-what-a-booking-changes)), and never that of a name given before, by them, the team or the API, even one the profile shares. A name set to blank characters counts as none.
- **Without one,** they are a contact known by their WhatsApp ID. The team answers them, and so can't call or text them. The v1 API refuses to put a phone number on such a contact (409): it would get the customer's replies, and pass for proof of who they are. A number they mention goes on a contact of its own. When a later message brings their number, it goes on that contact, or, when another contact has the number already, that one takes over the WhatsApp chats, a block and an opt-out, and the name the team gave if it had none. The audit row `contact.whatsapp_joined` says which contact they came from and whether it brought a block or an opt-out. The one left behind stays in **Contacts** without a number, since an appointment or a file may still point to it.
- **Blocking a contact** covers WhatsApp too: what they write is saved, nobody is alerted, and nothing goes out to them. Since fork PR #382, the dialogs that block and unblock, in **Contacts** and on a call's page, name WhatsApp only where the deployment has `AI_WHATSAPP_REPLIES_ENABLED` on, and there for every business.

## Opt out

WhatsApp has no carrier that stops messages, so LobbyStack does. An opt-out here is WhatsApp's alone: the contact's [consent to texts](sms.md#know-who-agreed-to-texts) stays as it is, and `STOP` to a text leaves WhatsApp alone.

- **A message that is only `STOP`, `STOPALL`, `UNSUBSCRIBE`, "opt out" or `ARRÊT`** opts the customer out, with one confirmation in English or French. `CANCEL`, `END`, `QUIT` and `HELP` are ordinary words in a chat, such as an appointment to cancel, so the receptionist answers them.
- **Asking in their own words,** such as "please stop messaging me", does the same through the receptionist.
- **`START`** from someone who opted out brings them back, with a confirmation.
- **Someone who opted out and writes again** gets a person, not the receptionist, so **Messages** doesn't call the AI active in their chat, and the team may answer. Nothing else goes to them. Another `STOP` closes the chat to the team too, without a second confirmation, until they write something else.

Each change leaves an audit row, `contact.whatsapp_opted_out` or `contact.whatsapp_opted_in`, with what asked for it. Someone who goes back and forth gets four confirmations a day at most, since each is a message the deployment pays for; every `STOP` and `START` still counts.

## Count and pay for it

- **Allowance:** a reply on WhatsApp takes one segment of the plan's **AI SMS replies**, whatever its length. Once they are used up the team answers, as for texts.
- **What it costs the deployment:** on 2026-12-21, Twilio charged US$0.005 for each message in either direction, and Meta US$0.0034 for each reply after the first 1,000 a month. Twilio's price is saved on each message like a text's. Meta's fee comes with Twilio's bill and isn't on the message *(not confirmed on a real one)*.
- **In the figures:** Analytics, **All businesses** and the control panel count WhatsApp chats. In unit economics the replies' AI cost and Twilio's price count with the texts' ([billing](../billing/README.md)).

## Find it elsewhere

- **Messages** marks WhatsApp chats and filters them, shows **Read** once the customer opened a reply, and names a voice note as one ([Messages](messages.md)). As for texts, a chat shows no **AI Active** where nobody answers: while the receptionist's replies have run out, for a customer who is blocked or opted out, and on a number the business no longer has. A message over 1,600 characters can't be sent.
- **Settings** > **Notifications** has no alerts of WhatsApp's own: the texts' cover both, and name both to a business with a WhatsApp number.
- **Public pages** get **Message us on WhatsApp**, and printed QR signs can say "Or text or WhatsApp us at …", both with the sign's code or the listing's number, while the business answers WhatsApp ([public page and QR code](public-profile-and-qr.md#invite-whatsapp-messages)).
- **The v1 API, webhooks, CLI and MCP server** carry WhatsApp messages as texts with `channel` `whatsapp`, and `whatsapp_mode` turns answering on or off ([API, CLI and integrations](api-cli-integrations.md#turn-answering-texts-on-or-off)).

## Follow a message through

| Step | Where |
| --- | --- |
| Twilio posts it, signed, to the admin | `apps/admin/app/api/webhooks/twilio/whatsapp/route.ts`, fields in `packages/contracts/src/twilioWhatsApp.ts` |
| The business is found by the number written to | `app.resolve_business_by_whatsapp_number`, migration `0194` |
| The message, its contact and its conversation are saved, and an opt-out is taken | `receiveInboundWhatsApp` in `packages/domain/src/server/whatsapp/receive.ts` |
| The reply job is queued 8 seconds later, or the team alerted | `prepareTextReplyInTransaction`, `sms.answer` on the worker's `text-replies` queue |
| The job decides, shows typing, writes and saves | `apps/worker/src/textReplies.ts`, `packages/domain/src/server/textReplies/`, `packages/agent-core/src/whatsappReplies.ts` |
| The reply goes out, and its statuses come back | `sms.send`, then `/api/webhooks/twilio/status` |

The numbers are in `whatsapp_senders`; `contacts` keeps the WhatsApp ID, profile name and opt-out; `text_reply_settings.whatsapp_mode` keeps **Answer WhatsApp**. Log lines about answering a WhatsApp message are the texts', `text_reply.*`, with `channel: "whatsapp"`. The admin adds two of WhatsApp's own, `ops.twilio.whatsapp_unlinked` and `ops.twilio.whatsapp_undelivered` ([when something goes wrong](#check-it-on-a-deployment)).

## Know how much it takes

WhatsApp replies share the texts' queue and its slots, `AI_TEXT_REPLIES_CONCURRENCY` on each copy of the worker, 8 unless set. In the [load test](../reviews/whatsapp-2026-12-22.md) of 2026-12-22, with a stand-in model that took 2.5 s a reply:

- One copy answered 185 WhatsApp messages a minute and two copies 373, as many as texts.
- With slots to spare, a customer got the reply 10.8 s after their message, 8 s of which wait for them to finish typing.
- WhatsApp messages and texts at 8 a second side by side, on two copies with 16 slots each, didn't slow each other down.
- Twilio's typing indicator hanging on every message slowed nothing.

The rule for more: a copy answers its slots times 60, divided by the seconds a reply takes ([scale up](../deployment/guide/part-7-operations.md#724-scale-up)). The queue is first come, first served for every business, so a burst to one of them makes all wait: 500 messages in a minute kept others' texts waiting about 2 minutes with 8 slots and 4 seconds a reply, and 13 seconds with 50. Before a campaign, or for several busy numbers, set `AI_TEXT_REPLIES_CONCURRENCY` to between 24 and 50, as the AI provider's limits allow. For one business that already sent thousands of replies this month, add a copy of the worker instead: each reply counts them under that business's lock. Twilio isn't the limit: it sends up to 80 messages a second from one WhatsApp number and queues the rest ([its FAQ](https://www.twilio.com/docs/whatsapp/best-practices-and-faqs)).

## Check it on a deployment

- **A message never reached Messages:** Twilio's **Debugger** shows what the admin answered. 401 means the signature didn't match: check that the sender's webhook and `TWILIO_SMS_WEBHOOK_URL` have the same origin, and `TWILIO_AUTH_TOKEN`. 400 means the admin couldn't read a field, such as the addresses of texts sent to WhatsApp's address by mistake, and its log's `ops.twilio.webhook_invalid` names the field. 503 means the admin failed, as without its database, and its log has the error under `twilio.whatsapp`; the sender's fallback address tries once more, where it's set. 200 with nothing in **Messages** means no active business has that number, which the admin's log says with `ops.twilio.whatsapp_unlinked` and the message's SID: link it, or see what a business has with `pnpm whatsapp-sender show`.
- **It arrived and nobody answered:** look for `text_reply.quiet` in the worker's log with the message's ID, whose `reason` is one of those under [who gets an answer](#who-gets-an-answer). `allowance_used` on a first message means the business is on Free.
- **A reply failed:** **Messages** says why when the customer can't get WhatsApp messages, the window closed, or the number they wrote to isn't connected. For the rest, find Twilio's code in the admin's log line `ops.twilio.whatsapp_undelivered`, or on the message's page in Twilio's **Monitor** > **Logs** > **Messaging**. When Twilio refused the message at once, the worker's `job.failed` says why in Twilio's words, without the code. 63007 means the number isn't an online sender, 63051 that Meta [locked it](#register-the-number), 63015 that the phone hasn't joined the sandbox, 63016 that the window closed, and 63003 or 63024 that the customer isn't on WhatsApp.
- `pnpm text:eval --channel whatsapp` plays the scripted customers over WhatsApp against the real text model ([testing](sms-replies-testing.md)).
