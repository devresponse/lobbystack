# Take WhatsApp further

Stage 1 of [WhatsApp](../features/whatsapp.md), built on `develop/WhatsApp` on 2026-12-22, answers messages to a number the deployment's operator registers in its own Twilio account. Twilio allows one WhatsApp Business account for each Twilio account, so every number there shows under one company's name, such as the brand's. A business that wants WhatsApp under its own name, and messages that go out first, need stage 2, from the design of 2026-12-21. The efforts are the design's estimates for one developer.

- **Status:** waiting on the pilot of stage 1 and on Meta's approval, which takes weeks and can start any day.
- **Effort:** 12.5 to 18 days, or 15.5 to 23 where a business's own number moves to its Twilio subaccount instead of a second number for WhatsApp.

## Know what's left

| Part | What it gives | Effort |
| --- | --- | --- |
| A Twilio subaccount for each business | A WhatsApp Business account of the business's own. Its key is stored encrypted, and its webhooks are checked with that key | 3 to 4 days |
| Meta's sign-up in **Settings** | The owner connects WhatsApp from the dashboard with their own Meta login (Embedded Signup), in place of the operator's console steps and `pnpm whatsapp-sender`, and sees the number's status | 4 to 6 days |
| The numbers | A second number for WhatsApp in the subaccount, or the business's own number moved there with a SIP trunk of its own | 2 to 3 days, or 5 to 8 |
| Templates and voice notes | Messages Meta approved in advance, for the team after the 24-hour window and for appointment reminders, each to customers who opted in; and voice notes turned into text for the receptionist | 3.5 to 5 days |

## Know what it waits on

- **Meta's Tech Provider program:** the company that owns the deployment's Twilio account verifies its business with Meta, registers a Meta app and passes Meta's review, and Twilio links the app. Twilio puts its part at 3 to 4 weeks ([its program](https://www.twilio.com/docs/whatsapp/isv/tech-provider-program)). The maintainer agreed on 2026-12-22 that AlloPlace's company goes first.
- **The pace:** Meta lets an approved provider connect 10 new businesses in 7 days at first, then 200.
- **The opt-in's words** for reminders by WhatsApp, in the languages the texts have. Canada's anti-spam law covers offers by WhatsApp as it does texts.

## Know the smaller items

- **RealInfoBot's listings on WhatsApp,** which the maintainer put off on 2026-12-22. The code already sends a chat with a listing's code to that listing.
- **Customers outside Canada and the US,** whom the team answers today. Meta's fee for a reply depends on the customer's country.
- **Customers who hide their number,** also the team's today, since nothing says which country they write from.
- **The message a customer replies to.** Twilio names it (`OriginalRepliedMessageSid`), and nothing keeps it today, so a reply such as "this one, please" reaches the receptionist and the team without its quote. Putting the quoted words before the message would fix both.
- **Business verification for a number of stage 1:** without it a WhatsApp Business account holds two senders at most.
- **Calls over WhatsApp:** Twilio can take them, but can't pass one on to a phone number, so the receptionist couldn't transfer it.
