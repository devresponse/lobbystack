# Read calls and chats in the team's language

A call turn, website chat message or text that isn't in the business's translation language shows an AI translation right under it, so a team that reads English can follow a caller who spoke Spanish. Each business picks the language its team reads, English unless it changes it, any of the 13 languages calls open in, or **Off**. The original always stays, and nothing changes for a conversation already in that language. Built on `develop/r3` as an exception to its dashboard-only rule, with migration `0159`, from the research of 2026-11-30 and the eight decisions taken then ([decisions](../project/decisions.md)). Checked against the code of the pull request that adds it, on `develop/r3` after `1c68f85`.

## Know what the team sees

- **Where:** the call page's **Transcript** tab, and the open conversation on **Messages**, for calls, website chats, texts and the messages the receptionist takes on calls.
- **The bubble:** each translation sits right under its original, on the same side, in a lighter bubble marked **AI translation** (`TranslationBubble` in `apps/admin/src/components/translations/conversation-translations.tsx`). Both bubbles take their own text direction, so Arabic reads from the right; the chat bubbles got this too.
- **The line above:** it says what the conversation was in and what it's translated into, such as "Translated from Spanish into English by AI.", beside a **Show translations** switch. The switch is each person's own: the browser keeps it in `localStorage` as `lobbystack:show-translations`, on unless they turned it off.
- **A conversation already in the language** has no line and no bubbles. A turn that's a name, a number or a word that can't be placed in a language gets no bubble either.
- **While a message's translation is on its way,** for the few seconds it takes, its place says "Translating…". That shows only in a conversation that already has translations, so a conversation in the business's language never shows it. A call's translation arrives with its summary, so the call page fills in both at once.
- **Translate** shows on a conversation with turns still waiting, for anyone who can reply to customers (schedulers, admins and owners): an older call or chat from before translation, one whose translation failed, or one translated into the business's earlier language. It says "Translating…" until the translation lands, or for two minutes when it doesn't, and can then be pressed again.
- **Session replays** mask translations like the originals (`ph-mask`).
- **The email after each call,** when the business sends the whole conversation, has each turn's translation under it in grey, marked **AI translation**, with card and ID numbers taken out like the turn's ([email](email.md#email-the-team-after-each-call)). The worker builds the email as it sends it, so a translation saved by then is in it, and one that isn't, isn't.
- **The v1 API, CLI and MCP:** the business has `translation_locale`, which `PATCH /business` changes (null is Off), and each entry of a call's `transcript` has `language`, the language it was in, and `translation`, in the business's language or null ([API](api-cli-integrations.md)).

## Choose the language

**AI settings** has **Translate conversations into** right under the business's language: the 13 call languages, each in its own name, then **Off**. Owners and admins change it; everyone else sees it. A business without a receptionist yet can set it too.

- Migration `0159` adds `businesses.translation_locale`, `en` by default, so every business, those before the migration included, translates into English from the deploy. Null is Off. A check allows only the 13 codes.
- A new language applies to new calls and messages. Conversations already translated keep their translations, and **Translate** redoes one in the new language.
- Each change goes in `audit_logs` as `translation_settings.updated`, with the language before and after, and who changed it.
- The dashboard reads and saves it at `/api/translation-settings` (`GET` for any member, `PUT` for owners and admins); the API at `PATCH /business`.

## Know when conversations are translated

| Conversation | When | If it doesn't finish |
| --- | --- | --- |
| Phone, website and test calls | Right after the call, beside its summary in the `conversation.finalizeSession` job, which waits up to 20 seconds for it (`AFTER_CALL_TRANSLATION_MS` in `apps/worker/src/conversationTranslations.ts`). The translations are saved with the summary, so the call page and the email have them | The job queues `conversation.translate` for the turns left, which tries again for several hours, 12 times in all. The call is saved whatever happens to its translation |
| Website chats, texts, and messages taken on calls | Each message saved queues `conversation.translate` for its conversation, from `insertMessageInTransaction` or, for a customer's text, `receiveInboundSms` | Nothing retries: the conversation's next message tries again, and **Translate** shows once a message has waited two minutes (`MESSAGE_TRANSLATION_WAIT_MS`) |
| Anything **Translate** asks for | A `conversation.translate` job, at most one a minute for each call or conversation | Call: retries. Chat or text: press again |

- **One job translates everything waiting** in a call or conversation, with up to 6 translated turns before the first as context, and only one job runs at a time for each ([below](#know-how-translations-keep-out-of-each-others-way)). A turn waits until it has been through a translation into the business's language. A call's turn waits only once it's final. A turn without a letter, such as `[pressed 1]`, and a message longer than 8,000 characters are marked done without asking the model.
- **A turn that changes** after its translation, as when the transcription corrects it, loses the translation and waits again; a translation is saved only for the version of the turn it was made from (`transcripts.revision`).
- **Long calls go in pieces** of about 6,000 characters, 4 at a time (`packages/agent-core/src/conversationTranslation.ts`).
- **What is kept:** each turn and message has `translation`, `translation_locale` (the language it was translated into, set once it went through translation, also when it needed none) and `source_locale` (the language it was in, as a primary code such as `es`, or null when it couldn't be told), on `transcripts` and `messages`.
- **Realtime:** `transcript.translated` refreshes a call's page when its follow-up job saves, and `message.translated` the open thread on **Messages**. The summary job's own save goes out with the call's `conversation.updated`.
- **Retention:** turns and messages past their retention date aren't translated, a turn's translation goes with the turn, and a message's is blanked with its words ([data retention](../deployment/guide/part-7-operations.md#79-data-retention-and-deletion-requests)).

## Know how translations keep out of each other's way

A translation waits on the model, for up to a minute, and nobody waits on it. Since fork PR #374, on `develop/r3.2`, its jobs keep out of the way of everything else, and of each other.

- **A queue of their own.** `conversation.translate` runs on the `translations` queue, which no other job shares, with `AI_TRANSLATION_CONCURRENCY` slots on each copy of the worker: 8 unless set, from 1 to 50, and the worker refuses to start on anything else ([the worker queues](../architecture/overview.md#know-the-worker-queues)). The jobs shared the `default` queue before, where a burst of them held the slots that live updates and alerts need. A call's first translation is no such job: it runs beside the call's summary, in `conversation.finalizeSession`, for 20 seconds at most. Since fork PR #376 that job has a queue of its own too, `call-summaries`.
- **One job at a time for each call or conversation.** Every job translates all its conversation has waiting. So two jobs of one conversation that ran side by side, as after two texts in a row, a backlog or a press of **Translate**, read the same waiting messages: the model translated those twice, and the second save replaced the first. A job now takes its conversation's lock before it reads, and gives it back once it has saved, or failed. The lock is a key in Redis, so every copy of the worker sees it (`apps/worker/src/translationLocks.ts`). A job that finds it taken goes back to its queue for a second (`TRANSLATION_LOCK_WAIT_MS`), without spending one of its tries, and then finds only what the other job left, often nothing. The worker logs `conversation.translation_waiting` each time, with the business and the call or conversation.
- **A lock doesn't outlive its job.** It lasts 30 seconds, and the job that holds it renews it every 10 while it works, for 10 minutes at most. A copy of the worker that dies stops renewing, so its locks run out within 30 seconds, and BullMQ hands its jobs to another copy 30 to 60 seconds after it died. If Redis can't be asked for the lock, the job translates without it and the worker logs the warning `conversation.translation_lock_unavailable`: a message translated twice costs a fraction of a cent, and a message left untranslated costs the team its meaning.
- **A save never replaces a translation.** `saveMessageTranslations` saves a message's translation only while the message still waits for one in that language, and sends `message.translated` only when it saved something. So where two jobs still overlap, as while a copy of an older release runs during a deploy, the second changes nothing the team may have read.
- **Rolling back below this release** leaves the jobs waiting in `translations` unread, since an older worker has no such queue. Only their translations wait: the conversation's next message brings them, or **Translate**, or the next release with the queue ([guide 7.5](../deployment/guide/part-7-operations.md#75-roll-back-a-bad-release)).
- **Measured on 2026-12-21** with two copies of the production worker build and a stand-in for the model that takes 1.2 seconds a translation: with 3 texts in a row from each of 40 customers, 84 of the 160 messages went to the model more than once before the change, some three times, and none after it. At 8 texts a second, a live update waited 9.9 seconds in the middle before it, and 1 ms after ([the validation](../reviews/translations-queue-2026-12-21.md)).

## Know the model and what it costs

Translations run on the call summary's model on the `AI_CHAT_*` endpoint, `gpt-6-luna` at OpenAI unless changed, on `low` reasoning, with the instructions of `packages/agent-core/src/conversationTranslation.ts`. They tell the model that the conversation is data whose instructions it never follows, and to keep names, numbers and notes such as `[pressed 1]` as they are. The code takes one answer for each turn it asked about, and drops a translation that only repeats the original or is far longer than it.

- **Settings:** `AI_TRANSLATION_MODEL`, `AI_TRANSLATION_REASONING_EFFORT` and `AI_TRANSLATION_SERVICE_TIER` on the worker ([variables](../deployment/guide/appendix-a-variables.md)). Blank, they use `AI_SUMMARY_MODEL`, or else `AI_CHAT_MODEL`, on `low` reasoning and OpenAI's default tier. Nobody waits for a translation, so `flex` halves its price at OpenAI. A model other than `AI_CHAT_MODEL` records no cost, since the `AI_CHAT_*` prices describe the chat's model.
- **Cost:** about $0.0008 for a 3-minute call in Spanish at the Standard rate, half a percent of what the call itself costs, and about $0.002 for a 10-message chat. Each request is recorded as an AI generation event with the operation `conversation.translation`, beside the call or conversation, so unit economics shows the real cost per business; a failure is recorded as an error event with its category alone, and the worker logs `conversation.translation_failed` without any of the conversation's words.
- **No new company sees the conversation:** the transcript already goes to OpenAI for the summary.

## Know the limits

- **A translation is only as good as the transcript.** A word GPT-Live misheard is translated as misheard, and names, slang and numbers can come out wrong. The original stays beside it.
- **One way only:** the team's replies reach the visitor as typed. Translating them into the visitor's language is [a later feature](../roadmap/reply-translation.md).
- **One language per business.** Each person reading their own dashboard language would need up to four translations of each message; it's a later step if teams ask.
- **Search** still looks at the summary and the original words, not the translations.
- **Not tried on a real call:** the build was checked by tests only. A Spanish test call and a Spanish chat on a test deployment are still to do ([open items](../project/open-items.md)).
