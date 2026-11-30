# Ryo

Ryo is the little flame that lives in Ryot. Ask it questions about your data, have it make changes or
let it build a custom page. Sending messages requires [Ryot Pro](./pro-key.md). You can read existing
conversations without Pro.

Open Ryo with **Ask Ryo** in the sidebar or with Cmd+J (Ctrl+J on Windows and Linux). It opens beside
the page you are on, or as a sheet on phones, so you never lose your place. In the command center,
type a question and choose **Ask Ryo** below the results. Ryo's face shows what it is doing: thinking,
working, waiting for your approval or stuck on an error.

## Connect a provider

With Pro and a server default provider, you can start chatting immediately. To use your own provider,
open **Settings → Ryo** and enter your OpenAI-compatible provider's base URL, model name and API key.
Your provider may charge for usage. Your personal settings override the server default.

When updating your settings, leave the API key empty to keep your saved key. **Remove my provider**
returns to the server default, if available. API keys are never displayed after saving.

## Chat and review changes

Choose **New chat** in Ryo's panel and type what you want, or pick a suggestion from one of your
installed apps.
Press Enter to send and Shift+Enter for a new line. Your first message starts the conversation and
names it; use the conversation menu to rename or delete it. Conversations stay in your account.
Choose **All conversations** in the panel to browse them full screen, where the list shows which
ones are working, need your approval or failed.

Each reply shows what Ryo did as a short list of steps. The list stays open while Ryo works and
collapses when it finishes; select it to see every step again. Choose **Stop** to end a reply early.

Ryo asks for approval before changing data or publishing a page. The request names the change, the
app that makes it and the values it will use; choose **Show raw input** to see the exact request.
Choose **Approve** or **Decline**. While Ryo waits, the message box is replaced by a reminder, and
a notice appears if you are elsewhere in Ryot. If a request changed elsewhere, refresh the
conversation before deciding.

## Build and share a page

Ask Ryo to build a page and describe what it should show. Ryo writes a private draft without
asking; nothing is published until you save it. Choose **Open preview** to see the draft read-only,
or open **Source** to read its files. Ask for changes until you are happy with the result.

Check the page name and address, then choose **Save page**. This publishes the page and creates its
saved view together. **Open page** opens that view. Pages start without write access; manage that
permission in **Settings → Pages**.

Choose **Share** after saving to publish the saved page. Enter a title and choose **Live** for current
data or **Snapshot** to freeze the page and the first page of each query. Manage links and refresh
snapshots in **Settings → Publications**. Anyone with a shared link can view it without an account.

Demo sessions cannot configure providers, approve changes or save pages.
