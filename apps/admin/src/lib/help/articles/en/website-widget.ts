import type { HelpArticle } from "../../types";

const article: HelpArticle = {
  slug: "website-widget",
  title: "Website widget",
  section: "manage",
  summary: "Put a chat with your AI receptionist on your website, or only a Talk button that calls it: create a widget, choose how it looks, what it asks and who answers it, copy its code, and choose your own alerts for website chats.",
  screenPaths: ["/settings/widget"],
  location: ["Sidebar", "Manage", "Website widget"],
  access: "Everyone on the team can open **Website widget**, open each widget and copy its code. Only owners and admins can create, change, pause, resume or revoke a widget: others see each widget's settings greyed out, and a note above the list says so. Each person sets their own alerts for website chats at the bottom of the screen.",
  purpose: [
    "The website widget puts a chat button on your website. Visitors select it to chat with your AI receptionist, which answers their questions and can book appointments the way it does on calls. The widget can also ask visitors for their contact details, offer a call from the browser, and bring someone from your team into the chat when a visitor asks for a person.",
    "Each widget has its own name, its own list of websites where it can run, its own look and its own chat options. You add a widget to your website by pasting its code, a short line, into your pages. Make one widget for each website, or for each part of a website that needs different settings. Each widget has two codes: the **Chat widget** code puts the chat on a page, and the **Talk button only** code puts only a **Talk to us** button there, which calls your AI receptionist from the visitor's browser, the way **Test Call** does on your dashboard. A page takes one code or the other, not both.",
    "When the business has several AI agents, each widget names the receptionist that answers its chats and calls, so a website for one location can reach that location's receptionist. A new widget starts with the default receptionist.",
    "The bottom of the screen holds your own alerts for website chats. Each person on the team chooses theirs, and your choices never change what anyone else gets.",
  ],
  areas: [
    { name: "Your widgets", description: "The business's widgets, one line each, newest first, with **New widget** at the top for owners and admins. The list says **No widgets yet.** until you create one. When creating new widgets isn't available for the business, owners and admins see a notice titled **New website widgets are not available yet** instead of **New widget**. Widgets you already have keep working, and you can still change or pause them." },
    { name: "A widget's line", description: "Each line shows the widget's color, its name or **Untitled widget**, its status, **Active** or **Paused**, its first website with how many more it lists, such as +2, and **Used** with the date a visitor last opened its chat, or **Never used**. Select a line to open the widget's settings under it, and select it again to fold them away. Several widgets can be open at once. A line with changes you haven't saved shows **Unsaved changes**." },
    { name: "Revoked widgets", description: "Revoked widgets are hidden from the list. When the business has some, a link under the list, such as **Show 2 revoked widgets**, shows them with the status **Revoked**, and **Hide revoked widgets** hides them again. A revoked widget opens to a note, without settings or code." },
    { name: "A widget's settings", description: "Shown under the widget's open line, in four parts: **General**, **Look**, **Chat options** and **Add to your website**. For owners and admins, **Save changes**, **Cancel**, **Pause** or **Resume**, and **Revoke…** sit above the settings and again below them. A reminder under **Look** says that color and position changes take about two minutes to reach your website." },
    { name: "Save changes and Cancel", description: "**Save changes** is greyed out until you change something, then saves all of the widget's changes at once, and **Saved** shows beside it. **Cancel** puts back what was last saved." },
    { name: "Pause, Resume and Revoke", description: "**Pause** turns a widget off for now, and a note under the buttons says so until you select **Resume**, which turns it back on. **Revoke…** turns it off for good, after you confirm with **Revoke widget**. **Keep widget** leaves it as it is." },
    { name: "New widget", description: "The window that **New widget** opens. It asks for the widget's name, its websites and, when the business has several AI agents, its receptionist, then **Create widget** creates it. It then shows **Your widget is ready** with the new widget's code, **Change look and options**, which opens the new widget's line in the list, and **Done**." },
    { name: "Your alerts for website chats", description: "At the bottom of the screen: your own **Channels** and **Communication** settings for website chats. Each person on the team picks their own, and changes save as soon as you make them." },
    { name: "Channels", description: "Your own **Email** and **SMS** switches, the same ones as on the **Notifications** screen. While a channel is off, its column disappears from the table below and you get nothing that way." },
    { name: "Communication", description: "Your alerts about website chats: **New website chat message**, **Website chat reached its daily limit** and **Visitor asking for a person**. Tick the box in the **Email** or **SMS** column to get an alert that way." },
  ],
  fields: [
    {
      title: "New widget",
      description: "The window that **New widget** opens. The new widget gets the default look and chat options, or another widget's, and you change them afterwards in its line.",
      fields: [
        { name: "Name", requirement: "optional", description: "A name your team sees here and in the widget list on the **Public profile** screen, such as `Main website`. Visitors never see it. Left empty, the widget is named after its first website, such as `example.com`. Up to 120 characters." },
        { name: "Allowed websites", requirement: "required", description: "The websites where this widget can run. Type an address, such as `example.com`, and press Enter: it becomes a tag in the box, with an × to remove it. You can also paste several addresses at once, separated by spaces or commas. The list may start with this dashboard's own address: add your website's, and remove the dashboard's with its × if you don't need it." },
        { name: "Receptionist", description: "Shown when the business has several AI agents. The receptionist that answers this widget's chats and calls. Left as it is, the default receptionist answers them." },
        { name: "Start from", description: "Shown when the business already has a widget. **The default look and options** gives the new widget the default color, position and chat options. Choosing another widget, such as **A copy of Main website**, copies its look and chat options, but not its name, websites or receptionist." },
      ],
    },
    {
      title: "General",
      description: "The first part of a widget's settings. Change them, then select **Save changes**.",
      fields: [
        { name: "Name", requirement: "optional", description: "The name your team sees. Emptying it and saving names the widget after its first website again, and a widget with no website shows as **Untitled widget**. Up to 120 characters." },
        { name: "Allowed websites", requirement: "conditional", description: "The websites where this widget can run, added and removed as in the **New widget** window. Each one covers every page of that website. You can remove every website and save, and then no website can run the widget." },
        { name: "Receptionist", description: "Shown when the business has several AI agents. The receptionist that answers this widget's chats and calls. While it's paused, the default receptionist answers them, and a note under the field says so. If the receptionist chosen was archived, the default receptionist answers, and a note asks you to pick another one." },
      ],
    },
    {
      title: "Look",
      fields: [
        { name: "Accent color", description: "The color of the chat button and of the chat's highlights. Select one of the ready-made colors, open the color box to pick any color, or type a color's code, such as `#0f766e`. It starts with a default color." },
        { name: "Position at the bottom of the page", description: "Where the chat button sits on your pages: **Left**, **Center** or **Right**, the default." },
        { name: "Title", requirement: "optional", description: "The name at the top of the chat, such as `Chat with us`. Left empty, the chat shows your business name. Up to 160 characters." },
        { name: "Subtitle", requirement: "optional", description: "A short line under the title, such as `We reply within a few minutes`. Left empty, no line shows. Up to 320 characters." },
        { name: "Greeting", requirement: "optional", description: "A first message the chat shows under its welcome line before the visitor writes, such as `Hi there. How can we help?` Left empty, the chat opens with the welcome line alone. Up to 400 characters." },
        { name: "Language", description: "The language of the chat's own words, such as its buttons and notices. **Visitor's language**, the default, uses the first of the visitor's browser languages that the chat comes in. If the chat comes in none of them, it uses the business's default language from the **AI settings** screen when the chat comes in that one, and English otherwise. Choose **English**, **French**, **Spanish** or **Serbian** to always use that one. The receptionist starts replying in the chat's language and switches when the visitor writes in another language or asks for one." },
      ],
    },
    {
      title: "Chat options",
      fields: [
        { name: "Ask visitors for their contact details", description: "Off to start with. When it's on, the chat shows a **Leave your details** button after the visitor's first message, which opens a form for their name, email and phone number. Turning it on shows **Also ask before the chat starts**, **Require email** and **Require phone**." },
        { name: "Also ask before the chat starts", description: "The contact form also shows as soon as the visitor opens the chat, before their first message. The visitor can fill it in, select **Skip**, or just send a message, which puts it away. While it shows, the welcome line and **Greeting** wait until the visitor sends the form or selects **Skip**." },
        { name: "Require email", description: "The contact form then needs a valid email address before the visitor can send it. Visitors can still select **Skip**." },
        { name: "Require phone", description: "The contact form then needs a valid phone number before the visitor can send it. Visitors can still select **Skip**." },
        { name: "Let visitors chat with your team", description: "Off to start with. During opening hours, a visitor who asks for a person gets someone from your team in the chat. Your team gets an alert and replies from **Messages**, and if nobody replies within 3 minutes, the receptionist offers to take a message." },
      ],
    },
    {
      title: "Add to your website",
      description: "The last part of a widget's settings, and the **Your widget is ready** window after you create one.",
      fields: [
        { name: "Chat widget", description: "Selected to start with. Shows the code that puts a chat button in the corner of each page where you paste it." },
        { name: "Talk button only", description: "Shows the code that puts only a **Talk to us** button on the page, which starts a call with your receptionist in the visitor's browser, without the chat." },
        { name: "Copy code", description: "Copies the code shown, and then reads **Code copied**. Paste it near the end of each page that should show it, just before the page's closing body tag, or where your website builder takes custom code." },
      ],
    },
    {
      title: "Channels",
      description: "At the bottom of the screen, under **Your alerts for website chats**. These are your own settings and save as soon as you change them. If a change can't be saved, you see \"Notification preferences were not saved.\" and can try again.",
      fields: [
        { name: "Email", description: "Receive your alerts by email, at the address you sign in with. It starts on." },
        { name: "SMS", description: "Receive your alerts by text message on your mobile phone. The first time you turn it on, it asks you to confirm your mobile number with a code or, if your number is already confirmed, to agree to alert texts. Once you've agreed in this business, it turns on and off without asking again, as long as your number stays the same. It is greyed out with \"Unavailable. This workspace has no alert SMS sender.\" when the business has no number that alert texts can be sent from." },
      ],
    },
    {
      title: "Communication",
      description: "Tick the box in the **Email** or **SMS** column to get an alert that way. Each column shows only while its channel is on. All three alerts start ticked in the **Email** column and not in the **SMS** column.",
      fields: [
        { name: "New website chat message", description: "When a visitor sends a message through your website widget. You get at most one alert per chat each day." },
        { name: "Website chat reached its daily limit", description: "When the AI receptionist has started as many new website chats as it may in one day. Until midnight UTC, new visitors' messages wait for your team in **Messages**. You get at most one alert each day." },
        { name: "Visitor asking for a person", description: "When a website visitor asks to talk with someone from your team. Reply from **Messages** within 3 minutes to join the chat." },
      ],
    },
  ],
  tasks: [
    {
      title: "Put a chat on your website",
      steps: [
        "Open **Website widget** in the sidebar.",
        "Select **New widget**.",
        "In **Name**, enter a name your team will know it by, such as the website's name, or leave it empty to name the widget after its website.",
        "In **Allowed websites**, type your website's address, such as `example.com`, and press Enter. Add every address the website uses, such as the one with www and the one without.",
        "Select **Create widget**.",
        "Under **Your widget is ready**, select **Copy code**, then **Done**. To change the widget's look and chat options first, select **Change look and options** instead.",
        "Paste the code into every page that should show the chat, or into the place your website builder takes custom code for all pages, and publish your website.",
        "Open your website, select the chat button and send a test message. The chat shows on the **Messages** screen.",
      ],
    },
    {
      title: "Put only a Talk button on your website",
      steps: [
        "Create a widget as in **Put a chat on your website**, or use one you already have. Its **Allowed websites** must list your website.",
        "Select the widget's line to open it, then under **Add to your website**, select **Talk button only**.",
        "Select **Copy code**. The button reads **Code copied**.",
        "Paste the code into every page that should show the button, in place of the chat code where a page has it, and publish your website.",
        "Open your website, select **Talk to us** and allow the microphone when your browser asks. Your receptionist answers, and the call shows on the **Calls** screen.",
      ],
    },
    {
      title: "Change a widget",
      steps: [
        "Select the widget's line under **Your widgets** to open its settings.",
        "Change what you need under **General**, **Look** and **Chat options**.",
        "Select **Save changes**, above or below the settings. **Saved** shows beside the button.",
        "Your website picks up the change with the code it already has. Color and position changes can take about two minutes to show.",
      ],
    },
    {
      title: "Make a widget that looks like another one",
      steps: [
        "Select **New widget**.",
        "Enter its **Name** and **Allowed websites**.",
        "In **Start from**, choose the widget to copy, such as **A copy of Main website**.",
        "Select **Create widget**. The new widget has the other widget's look and chat options, which you can change in its line.",
      ],
    },
    {
      title: "Copy a widget's code again",
      steps: [
        "Select the widget's line under **Your widgets**.",
        "Under **Add to your website**, select **Chat widget** or **Talk button only**.",
        "Select **Copy code**. The button reads **Code copied**.",
      ],
    },
    {
      title: "Ask visitors for their contact details",
      steps: [
        "Select the widget's line under **Your widgets**.",
        "Under **Chat options**, turn on **Ask visitors for their contact details**.",
        "Tick **Require email** or **Require phone** if the form must have them, and **Also ask before the chat starts** to show the form as soon as the chat opens.",
        "Select **Save changes**. Details that include an email address or phone number add the chat to a contact on the **Contacts** screen.",
      ],
    },
    {
      title: "Let visitors chat with your team",
      steps: [
        "Open the widget's line, turn on **Let visitors chat with your team** under **Chat options**, and select **Save changes**.",
        "At the bottom of the screen, under **Communication**, make sure **Visitor asking for a person** is ticked in the **Email** or **SMS** column. Each person on the team chooses their own.",
        "When the alert comes, open the chat on the **Messages** screen and reply within 3 minutes. Otherwise the receptionist offers to take a message.",
      ],
    },
    {
      title: "Pause or resume a widget",
      steps: [
        "Open the widget's line and select **Pause**. Its status changes to **Paused**, and its chat and Talk button stop working on your website.",
        "To turn it back on, select **Resume**.",
      ],
    },
    {
      title: "Revoke a widget",
      steps: [
        "Open the widget's line and select **Revoke…**.",
        "Select **Revoke widget** to confirm. The widget leaves the list, and websites that use its code stop showing a working chat.",
        "Remove its code from your website, or replace it with a new widget's code. A revoked widget can't be turned back on.",
      ],
    },
    {
      title: "Choose who answers a widget",
      steps: [
        "Open the widget's line. **Receptionist** shows under **General** only when the business has several AI agents.",
        "Choose the receptionist in **Receptionist**.",
        "Select **Save changes**.",
      ],
    },
    {
      title: "Get alerts for website chats",
      steps: [
        "At the bottom of the screen, under **Channels**, turn on **Email**, **SMS** or both.",
        "Under **Communication**, tick the alerts you want, **New website chat message**, **Website chat reached its daily limit** or **Visitor asking for a person**, in the **Email** or **SMS** column.",
        "Each change saves as soon as you make it.",
      ],
    },
  ],
  notes: [
    "Anyone can see a widget's code in your website's pages. That's expected: only the websites in **Allowed websites** can run the chat, and your public page can run the widget chosen for it on the **Public profile** screen while the page is published.",
    "A website has to match an entry in **Allowed websites** exactly. An address with www and one without it are different, and so are http and https, so list each one your website uses. An address typed without `https://` gets it, and a website on `http://` shows with it in the list.",
    "A page's whole address works in **Allowed websites** too: only the website part is kept, and it covers every page of that website.",
    "Changes you haven't saved stay in a widget's settings while you fold its line or work on another widget, and its line shows **Unsaved changes**. They're gone once you leave the screen, and your browser asks before you reload or close the page with them.",
    "On a website with the code of a paused or revoked widget, the chat button still shows, but the chat says the widget is not available.",
    "On a phone, the open chat covers the whole screen, and the **X** at its top closes it. On a computer, it opens above the chat button, with the same **X**. The chat and the Talk button keep their light colors when a visitor's phone is in dark mode.",
    "Changes reach your website without new code. Color and position take up to about two minutes, and the other settings apply the next time a page with the chat loads.",
    "Website chats show on the **Messages** screen, where your team can read them, reply and take over. A chat closes when the visitor writes again after a day without messages.",
    "Chatting with your team works during the opening hours set on the **AI settings** screen, or at any time when no hours are set. The visitor sees the first name of the person who joins. If your team goes quiet for 10 minutes, the receptionist answers the visitor's next message.",
    "When a visitor's contact details include an email address or phone number, the chat is added to a contact on the **Contacts** screen: a new one, or the contact that already has that email or phone number. An existing contact isn't changed by what the visitor typed. A name alone doesn't make a contact.",
    "The chat offers a call from the browser when calls from the browser are available for your account and the business has voice minutes left. The business doesn't need a phone number for it. These calls use voice minutes like phone calls do. A line under the call button says calls are answered by an AI assistant and are recorded and transcribed, unless **Tell callers about AI and recording** is turned off on the **AI settings** screen.",
    "When the business has used all the website chats its plan or packs include, chats the receptionist already answers keep getting replies, but it doesn't answer new ones, and those visitors are told your team will reply. Their messages still reach **Messages** and still send alerts.",
    "In one day, the receptionist starts at most a quarter of the website chats your plan or packs include, and never fewer than 10, so a program sending messages through your widget can't use them all at once. Past that, new visitors are told your team will reply, their messages still reach **Messages**, and chats the receptionist already answers keep getting replies. It starts again at midnight UTC.",
    "The Talk button uses the same widget as the chat: its color, position and language, its **Allowed websites** and its **Receptionist**. Its calls use voice minutes like the chat's calls do, and the business doesn't need a phone number for them.",
    "A Talk button call shows its card in the button's place, with the receptionist's aura and **Hang up**, but none of the call's words: the Talk button is only for talking. The call's whole transcript is on the **Calls** screen, as for any call. When the call ends, the button comes back.",
    "Before the receptionist answers, the chat quietly checks that the visitor is a person and not a program. Most visitors never notice it. Now and then it asks them to tick a box above the message field.",
    "With several AI agents, the widget's receptionist answers chats on your website. Your business page is answered by the default receptionist, and choosing another one under **You're talking to** opens that receptionist's own page, where it answers. A widget's **Greeting** shows only when the widget's own receptionist answers.",
    "This screen is also the **Website widget** tab in **Settings**.",
  ],
  troubleshooting: [
    {
      question: "The chat button doesn't show on my website. What can I check?",
      answer: "Check that the code is on the page and that your website builder published the change, then reload the live page rather than a preview. The button shows wherever the code is, even when the website isn't in **Allowed websites** or the widget is paused or revoked: those problems show inside the chat once it's opened.",
    },
    {
      question: "The chat says \"This website is not authorized to load this widget.\" Why?",
      answer: "The website's address isn't in the widget's **Allowed websites**, or it's listed differently, such as without www or with http instead of https. Add the exact address your browser shows, select **Save changes** and reload your website.",
    },
    {
      question: "The chat says \"This widget is not available.\" Why?",
      answer: "The widget is paused or revoked. Open a paused widget's line and select **Resume** to turn it back on. A revoked widget can't be turned back on, so create a new widget and replace the code on your website.",
    },
    {
      question: "The chat says \"The widget could not be loaded.\" or \"Your message couldn't be sent. Please try again.\" What can I check?",
      answer: "The chat couldn't start or send just then. Reload the page and try again in a moment. If it keeps happening, check that the widget's line says **Active**, and if the chat shows an **Error ID**, give it to support.",
    },
    {
      question: "Why don't I see New widget?",
      answer: "Only owners and admins can create widgets. For them, when creating new widgets isn't available for the business, a notice says so in its place. The widgets you already have keep working, and you can still change, pause or revoke them.",
    },
    {
      question: "Why are a widget's settings greyed out?",
      answer: "Only owners and admins can change widgets, and a note above the list says so. Ask an owner or admin of the business to make the change, or to change your role on the **Team** screen. You can still copy each widget's code.",
    },
    {
      question: "Allowed websites says an address isn't a website address. What do I type?",
      answer: "A website's address, such as `example.com` or `https://www.example.com`. Check for a typing mistake, such as a missing dot, and press Enter again. What wasn't added stays in the box until you correct it.",
    },
    {
      question: "Creating a widget says \"Add at least one website.\" Why?",
      answer: "A new widget needs at least one website in **Allowed websites**. Type its address, press Enter, and select **Create widget** again.",
    },
    {
      question: "Why doesn't the chat offer a call?",
      answer: "The call button shows only when calls from the browser are available for your account and the business has voice minutes left. Check your minutes on the **Usage** screen. The business doesn't need a phone number for it.",
    },
    {
      question: "The Talk button says \"Calls aren't available right now. Please try again later.\" Why?",
      answer: "Calls from the browser aren't available for your account just now, or the business has used its voice minutes. Check your minutes on the **Usage** screen. The button shows wherever its code is, so it can show even then.",
    },
    {
      question: "The Talk button says \"Microphone access was blocked. Allow it for this page to talk with us.\" What can visitors do?",
      answer: "The browser was told not to let the page use the microphone. The visitor allows it in the browser's settings for the website, usually from the icon beside its address, then selects **Call again**.",
    },
    {
      question: "A visitor asked for a person, but nobody from the team joined. Why?",
      answer: "Check that **Let visitors chat with your team** is on for the widget and that the visitor asked during your opening hours. Only people who ticked **Visitor asking for a person** get an alert, and they have 3 minutes to reply from **Messages** before the receptionist offers to take a message.",
    },
    {
      question: "Visitors see \"This month's chat session limit has been reached.\" What does it mean?",
      answer: "The business has used all the website chats its plan or packs include, so the receptionist isn't answering more of them. Visitors' messages still reach **Messages**, so reply from there. On a plan, website chats start again on the first day of each month, with the other allowances, and with packs they last until each pack ends. Neither the **Usage** screen nor **What's included** on the **Plan** screen lists website chats.",
    },
    {
      question: "Visitors see \"Today's chat limit has been reached.\" What does it mean?",
      answer: "The receptionist has started as many new website chats today as it may in one day, a quarter of the chats your plan or packs include, and at least 10. Visitors' messages still reach **Messages**, so reply from there, and people who ticked **Website chat reached its daily limit** got an alert. It starts again at midnight UTC. If today wasn't unusually busy, someone may be sending messages through your widget with a program.",
    },
    {
      question: "A visitor saw \"Your browser couldn't be checked, so the message wasn't sent.\" What can they do?",
      answer: "The chat couldn't finish its check that the visitor is a person, as can happen with some privacy extensions or a weak connection. Their message stays in the box, so they can send it again, or reload the page and try once more. If many visitors see it, contact support.",
    },
    {
      question: "A widget shows a note instead of its code. Why?",
      answer: "Widgets created before codes were kept can't show theirs. The code already on your website keeps working. To get a code you can copy at any time, create a new widget and use its code instead.",
    },
    {
      question: "Saving a widget says \"Request failed.\" What can I check?",
      answer: "The change couldn't be saved just then. Check your connection and select **Save changes** again. Your changes stay in the form until they're saved or you select **Cancel**.",
    },
    {
      question: "Saving says \"That receptionist was archived. Refresh the page and pick another one.\" What do I do?",
      answer: "Someone archived the receptionist you picked after the screen loaded. Reload the page, choose another one in **Receptionist** and select **Save changes**.",
    },
    {
      question: "The list says \"Your widgets can't be loaded right now. Refresh the page to try again.\" What can I do?",
      answer: "The widgets couldn't load. Reload the page. If it keeps happening, check your connection and try again later.",
    },
  ],
  related: ["public-profile", "qr-code", "messages", "notifications", "contacts", "ai-agents", "ai-settings", "phone-number", "usage", "plan"],
  keywords: ["chat widget", "website chat", "live chat", "web chat", "embed code", "embed snippet", "widget key", "chat button", "allowed websites", "allowed origins", "new widget", "copy code", "lead form", "contact form", "install chat on website", "talk to a person", "chat alerts", "pause widget", "revoke widget", "talk button", "call button", "call from website", "web call"],
};

export default article;
