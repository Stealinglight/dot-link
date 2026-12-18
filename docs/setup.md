# User guide

[Quickstart](https://github.com/YusukeIt0/dot-link#quickstart) · [Installation](#manual-installation) · [Dot connection](#dot-connection) · [Speech](#speech) · [Notifications](#mac-notifications) · [Location](#location-sharing) · [Updates](#updates) · [Troubleshooting](#troubleshooting)

## At a glance

Dot Link connects four things. Each connection is set up once and reused.

```mermaid
flowchart LR
  G2["Even G2"] <-->|Bluetooth| Phone["iPhone<br/>Dot Link in the Even app"]
  Phone <-->|"Tailscale + pairing code"| Mac["Mac<br/>Dot Link app"]
  Mac <-->|"OpenAI tunnel + API key"| Dot["Your Dot<br/>in ChatGPT"]
```

Set them up in this order:

| Step | What you do | Guide |
| --- | --- | --- |
| 1. Install | Install Dot Link on the Mac and choose **Prepare this Mac** | [Installation](#manual-installation) |
| 2. Tailscale | Connect the Mac and iPhone to the same Tailscale network, with HTTPS enabled | [Tailscale HTTPS setup](#tailscale-https-setup) |
| 3. Dot | Enter a tunnel ID and API key in the Mac app, then add the Dot Link plugin in ChatGPT | [Dot connection](#dot-connection) |
| 4. Even | Enter a one-time pairing code from the Mac in the Even companion | [Pair Even](https://github.com/YusukeIt0/dot-link#3-pair-even) |

After setup, you choose what Dot can use. Each option can be turned off again at any time.

| Option | What Dot can use | Where to turn it on | Guide |
| --- | --- | --- | --- |
| Location | Your current location, with nearby streets, areas and terrain | Even: **Sharing settings → Share my location** | [Location sharing](#location-sharing) |
| Walking and terrain | Walking routes and terrain to a destination you ask about | Even: **Sharing settings → Walking and terrain information** | [Location sharing](#location-sharing) |
| Recent places | Up to seven days of places and movement | Even: **Sharing settings → Remember recent places** | [Remember recent places](#remember-recent-places) |
| History | Saved records to look back on, for the period you choose | Even: **Sharing settings → History** | [Looking back with Dot](#looking-back-with-dot) |
| Weather | Forecasts and nearby rain estimates | Even: **Sharing settings → Weather context** | [Weather](#optional-weather-context) |
| Mac notifications | New notifications on your Mac | Mac: **Share all Mac notifications with Dot** and allow Accessibility if prompted | [Mac notifications](#mac-notifications) |
| SwitchBot | Readings from your SwitchBot devices, and control of supported ones | Mac: **Connections → SwitchBot**, then Even: **Sharing settings → SwitchBot** | [SwitchBot](#optional-switchbot-context) |
| Polar health | Sleep, activity, heart rate and recovery from Polar | Mac: **Healthcare settings → Connect Polar**, then Even: **Sharing settings → Health context** | [Polar health](#polar-health-context) |

## Setup and recovery with your assistant

Give your assistant the [Dot Link repository](https://github.com/YusukeIt0/dot-link) and describe what you want to do. It can use the terminal, browser and Mac controls already available to it. A browser-only assistant can guide you through the same screens. You choose when to share the status with it. This works with your existing account and requires no assistant plugin registration.

### Start on the Mac

- **First install.** Check the [Mac, iPhone, account and glasses requirements](https://github.com/YusukeIt0/dot-link#requirements). Use the [official Mac installer](https://github.com/YusukeIt0/dot-link#1-install-on-your-mac) or [manual ZIP installation](#manual-installation). Choose **Prepare this Mac** to download the local speech model. An assistant with access to your Mac can carry out the installer and operate the setup window within your request.
- **Already installed or recovering.** Start with the installed copy and its own setup guide. Finder's **Go → Go to Folder** accepts `~/Applications/Dot Link.app/Contents/Resources/payload/docs`. The setup and privacy guides in that folder describe the installed version. In the setup window, choose **Refresh status** after each change. An existing tunnel, Dot plugin or saved Even connection can be reused.
- **Trying a second Mac.** `savedTunnel: absent` and `savedEvenPairing: absent` describe the Mac you inspected. For a rehearsal, prepare the second Mac and leave its tunnel fields empty. Use the working Mac, its existing Dot plugin and the already-paired Even companion for a live check. Before a temporary switch, agree on how to restore the original tunnel, the plugin selection and subscription in the same Dot, and the original Even pairing. Afterward, verify that the connection works and the original pairing can still open its earlier conversation history.
- **App closed or relay offline.** Builds that include the read-only support command can check saved setup without opening the app or resuming a paused relay. The following checks the expected signed app and the presence of the command before running it. With an older official build, use its bundled guide and the ordinary Mac window. If verification fails, use the [official app replacement guidance](#manual-installation) and preserve the saved data.

```sh
app="$HOME/Applications/Dot Link.app"
if /usr/bin/codesign --verify --deep --strict -R '=anchor apple generic and identifier "app.tripsurf.dotlink.mac" and certificate leaf[subject.OU] = "27K9A27SGR" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$app" &&
   test -f "$app/Contents/Resources/payload/scripts/support-status.mjs"; then
  "$app/Contents/MacOS/DotLink" --support-status
fi
```

### Read the result and continue

In the Mac setup window, choose the gear at the bottom (**Advanced settings**), then **Setup support status**. The **Dot Link menu bar icon → Setup support status** also works during a setup operation. **Copy** copies exactly the text shown. In a browser-only conversation, you choose whether to share this snapshot and use the indicated Mac control yourself. Make changes in the setup window so it can coordinate them with any operation or update in progress. If your installed version has no support status item, use its ordinary setup window and any error code it shows.

For the exact button names, open the [English](../localization/en.json), [German](../localization/de.json), [French](../localization/fr.json), [Italian](../localization/it.json), [Japanese](../localization/ja.json), [Korean](../localization/ko.json), [Spanish](../localization/es.json), [Simplified Chinese](../localization/zh-Hans.json) or [Traditional Chinese](../localization/zh-Hant.json) file that matches the Mac app's selected language. Use the values of `mac.advanced_settings` → `mac.setup_support_status` for the path above. On the startup timeout screen, use `mac.check_again` and `mac.copy_report_code`. The bundled guide links to the files shipped in that app.

| What the report can establish | How to continue |
| --- | --- |
| `source: saved-on-mac` reports the saved tunnel configuration and Even pairing. `installation: detected` means the Mac found an existing installation. `relayIntent` distinguishes **Pause** (`paused`) and **Quit** (`quit`). | Confirm before resuming a paused relay. After a normal quit, open the Mac window to see the current setup step. Reopening a configured Mac can resume its services. |
| The Mac window reports `installation: incomplete` when required components are missing, including after an interrupted speech model download. It reports `prepared` once it finds the components. | Use the indicated preparation control and check the status again. Keep the existing settings and pairing. |
| `source: mac-window` reports the last Mac check. `failed` records a response that failed the check. `unknown` means the app could not establish that fact. | Read `next` and the localized `macControl` when present. After a change, refresh the window and read a new snapshot. An update in progress or conflicting installations need attention in the Mac app first. |
| The local relay or tunnel responds, or the Mac can reach its own private route. | Continue to the existing Dot in ChatGPT and choose **Check connection to Dot** on the Mac. Check the iPhone's connection separately. |
| Dot has an active subscription. Even pairing is `saved`, `absent` or `unknown`. | For **saved**, use the existing companion. For **absent**, the owner can connect Even. For **unknown**, refresh the status and review **Even connection settings** before considering a new pairing. |

The conversation can use any language. `macControl` uses the Mac app's selected language. The iPhone can use a different language. Its actual control labels are in the signed app's `payload/localization/<language>.json` under `even.*`, for example `even.send_to_dot`. Check the language selected on each device. Where local controls are unavailable, identify the screen, its actual button and what the person should see after pressing it.

### Verify a conversation or recover it

Keep the Mac awake. In ChatGPT, open the existing Dot you intend to use and confirm the plugin for this Mac is selected. The test word stays in that Dot's chat. A successful G2 exchange also saves the question and reply in the Mac's conversation history. If an assistant will run the check for you, it should explain this and get your agreement before sending the word.

Give that Dot a fresh, harmless word in its chat. With Dot Link open on the paired glasses, ask **from G2** for the test word, leaving the word out of the question. Confirm that the chosen word appears in the reply **on those glasses**. That checks both the intended Dot and the return path. A saved pairing, a local health check and a reply in the browser each establish only their own step.

If an existing setup fails, follow the first observed failure in [Troubleshooting](#troubleshooting). Use the app's **Check connection to Dot** for a returning Dot or **Retry recovery** when offered for an interrupted update. Check the same state again and repeat the G2 message after recovery. Keep the existing pairing, history and sharing choices. Mac notification access is optional for conversation.

Enter keys in the trusted app or service yourself and transfer pairing codes directly from the Mac app to Even. Pause screen sharing or assistant observation while either is visible. Review account sign-in, network or permission changes and any costs yourself. For a persistent problem, search [existing issues](https://github.com/YusukeIt0/dot-link/issues). A report draft can include the app version/build, the failed check or product error code, what you tried and the result. Review its exact text before authorizing a post. Keep conversation text, account details, keys and personal logs private.

## Manual installation

Mac releases using Node 26 require macOS 13.5 or later. On macOS 13.0–13.4,
update macOS first. The updater filters incompatible releases and leaves your
existing app and stored data in place.

For the recommended one-command install, use the [quickstart](https://github.com/YusukeIt0/dot-link#quickstart).

Download `Dot-Link-…-arm64.zip` from the [latest Mac release](https://github.com/YusukeIt0/dot-link/releases/latest), unzip it, and move **Dot Link.app** to `~/Applications`. Create that folder if needed. Choose the app ZIP, not GitHub's source-code archives. Open the app and continue at [Prepare this Mac](https://github.com/YusukeIt0/dot-link#1-install-on-your-mac).

The installer checks the release checksum, app signature and bundle identity, and that the app is signed by this project's developer (Team ID `27K9A27SGR`). From Mac 0.5.4, releases are signed with a Developer ID and notarized by Apple. You can [inspect the installer](https://github.com/YusukeIt0/dot-link/blob/main/install.sh).

From Mac 0.4.37, opening Dot Link elsewhere restores a missing app in `~/Applications`
and opens the installed copy before connecting. If an equal or newer verified copy
is already installed there, Dot Link opens it without replacing it. If the installed
copy is older or cannot be verified, follow the app's replacement guidance. Replace
only the app; keep your saved settings and do not use **Uninstall**. Finder may
display Applications in your language; **Go → Go to Folder → `~/Applications`**
opens the intended folder.

### First launch

From Mac 0.5.4, Dot Link is notarized by Apple. When you open a downloaded copy for the first time, macOS asks you to confirm opening an app from the internet; choose **Open**.

From Mac 0.5.6, a fresh installation shows **Prepare this Mac** before checking Tailscale. If you see `STARTUP_DISCOVERY_TIMEOUT` after a minute, choose **Check again** or quit and reopen Dot Link. In Mac 0.5.7 or later, **Copy report code** beside **Check again** copies the code and app version/build in one line. You can paste it into a support issue if the problem persists. In 0.5.6, you can select the code and include the app version yourself.

Earlier releases are not notarized. If macOS says it cannot verify the developer and you trust the download, dismiss the warning, then open **System Settings → Privacy & Security → Open Anyway**. Authenticate in the Mac dialog and choose **Open**. A warning that the app is damaged or will harm your computer is different; see [Apple's guidance](https://support.apple.com/en-us/102445).

This guide uses English labels. See [application language](#application-language)
to change the language in either app.

## Tailscale HTTPS setup

Connect the Mac and iPhone to the same Tailscale network. Before starting the relay, enable HTTPS for that network:

1. Open **DNS** in the [Tailscale admin console](https://login.tailscale.com/admin/dns).
2. Enable **MagicDNS** if it is off.
3. Under **HTTPS Certificates**, choose **Enable HTTPS** and review the confirmation that certificate names (including the machine name and tailnet DNS name) will be recorded in the public Certificate Transparency ledger. Ask your network administrator if you cannot change this setting.
4. Return to Dot Link and choose **Start relay** again.

Dot Link uses Tailscale Serve to provision the certificate automatically; you do not need to run `tailscale cert`. The connection stays within your Tailscale network; do not enable Funnel for Dot Link. See Tailscale's [HTTPS instructions](https://tailscale.com/docs/how-to/set-up-https-certificates) and [Serve documentation](https://tailscale.com/docs/features/tailscale-serve).

If Serve is waiting for permission, Dot Link shows `TAILSCALE_SERVE_APPROVAL_REQUIRED` with the steps above, including when the command reaches its timeout. If you run Serve manually and it prints a `https://login.tailscale.com/f/serve…` authorization link, you can also follow that link to grant permission. Dot Link does not include that device-specific link in copied diagnostics.

## Dot connection

Your account needs OpenAI tunnels and custom MCP connections in ChatGPT. Dot Link uses your existing Dot and does not provision access to these features. Setup on a fresh account is still being validated.

- Open **OpenAI connection settings** in the Mac app. Create a separate tunnel for this Mac; keep any tunnel used by another Mac.
- For the app's API key, choose **Restricted → Tunnels: Read and Use**. Creating the tunnel itself also requires **Read and Manage** on your account; the key used by Dot Link does not need Manage.
- Enter the **Tunnel ID** (`tunnel_…`) and **API key** in the Mac app, choose **Save and continue**, then **Start relay**.
- In ChatGPT, open **Plugins → Add → Add custom MCP server**. Enter a name, select **Connection: Tunnel** and this Mac’s tunnel, and choose **Authentication: No authentication**. Review and check **I understand and want to continue**, choose **Create as a plugin**, then connect it.
- Open **Home → Your dot**, choose **+** in the message box, and select the plugin you named. In the Mac app, choose **Copy setup message**, then paste and send it to your dot. When your dot confirms setup, return to the Mac app and choose **Check connection to Dot** before pairing Even.

The tunnel connects Dot to the Mac; Tailscale connects the iPhone to the Mac; the pairing code authorizes the Even companion. Keep API keys and pairing codes private. App updates need no GitHub token.

### If the connection does not return

While a configured Mac shows **Reconnecting**, it checks the relay automatically. If a service stays offline, **Resume** in the Dot Link menu can retry relay startup.

When the Mac recognizes an earlier conversation connection, it shows reconnection help first. First-time setup remains available if you removed the plugin. If a previously connected Mac returns to the ChatGPT connection screen, choose **Open ChatGPT**, sign in if needed, and ask your existing Dot: “Check the connection to Dot Link and resume the event subscription for receiving utterances from G2.” Then return to the Mac app and choose **Check connection to Dot**. This button checks the connection; it does not create a subscription. Reuse your existing plugin and pairing.

Dot Link retains subscriptions across restarts. On builds that include the 24-hour conversation lease, the longer lifetime takes effect at the next successful registration or renewal. Mac 0.4.40 (120) formal uses a one-hour default. If your Mac comes back online before that deadline, the same connection can resume. Restarting or logging out of macOS preserves the relay’s login settings. Choosing Quit in Dot Link still stops its services. A shorter requested lifetime still applies. [ChatGPT automatically refreshes subscriptions before their expiration](https://developers.openai.com/plugins/build/mcp-events#refresh-a-subscription), but the documented behavior does not specify how long it retries after a refresh fails while the Mac is offline. Use the recovery steps above if the connection remains unavailable; a restart alone does not mean the saved setup was erased.

## Conversation and display

The first answer is shown with its question. Follow-up answers appear on separate pages. Independent messages initiated by Dot appear without a question; they are not attached to a nearby conversation just because they arrived close together.

If **Could not send.** appears, your draft stays in the composer. Tap **Send** when you want to try again. The Mac automatically tries the available network addresses for your Dot.

With Even 0.4.7 and Mac 0.5.11 or later, the state that the connected G2 reports decides where a reply goes:

| G2 state | Where the reply goes |
| --- | --- |
| **Wearing**: the glasses are outside their case, including on a desk | G2, including after reopening Dot Link with the glasses already on |
| **In case** | Your existing Dot conversation in ChatGPT |
| **Unknown**, or the phone is switching networks | The Mac holds the reply for up to ten seconds and checks again. A fresh **Wearing** or **In case** reading selects the destination immediately. At the deadline the reply goes to your Dot chat once; reconnecting later does not repeat it on G2. |

A question asked in your Dot chat stays there.

The iPhone header shows the Even app version next to the connected Mac version. Below it are the Mac and Dot connections and the G2 state:

| Mark | Meaning |
| --- | --- |
| ✓ | Connected |
| × | Disconnected |
| — | Still unknown. An older Mac may also show a dash for its version. |

If your Mac updates first and you still have Even 0.4.2, you can keep asking questions from G2. Open your usual Dot chat for the answer. The glasses show a short cue in the question's history and finish waiting. Updating the companion enables G2 delivery when the glasses are available.

Keep Dot Link running in Even Hub to let it answer the Mac while you use another iPhone app. In ChatGPT, open **Plugins → your existing Dot Link plugin → Settings → Update tools**. Return to the same Dot conversation. When any current work has finished, open the Dot's action menu at the top and select **Restart**. The updated tools let Dot read an individual shared Mac notification and continue a G2 reply in your chat. Your existing pairing and sharing choices carry over.

| To | Do this |
| --- | --- |
| Record on G2 | Hold to record and release to stop |
| Record on the phone | Tap the microphone. Tap it again to stop and transcribe. |
| Discard a recording or transcription | Tap the trash button next to the microphone. Nothing is sent. |
| Review text before sending | Turn off **Send after transcription** (on by default), edit the text, then send with the up arrow |
| Browse conversation history | Use the left and right arrows |
| Turn read aloud on or off | Tap the speaker button |
| Change idle timeout, wake gestures and head-raise behavior | Open **Display settings** |

Recordings are limited to 30 seconds.

To delete a local conversation, use the arrows to select its question, answer or a follow-up on the paired phone. Choose **Delete from this Mac** and confirm. Deleting any part of that exchange removes the question, first answer and linked follow-ups. Deleting a standalone message from Dot removes that message. To forget a saved place, ask Dot in the paired conversation. ChatGPT manages its own copy of the conversation.

In **Operation settings**, **Disable hold-to-record** blocks manual recording on both G2 and the phone and discards any manual recording in progress. It does not enable wake listening; use separately enabled Hey dot or text input.

The companion's Mac connection section contains setup instructions, a copyable download URL, pairing-code entry and **Revoke this device**. If copying is unavailable, enter the displayed URL in your Mac browser. Older public companions may show these controls separately. Revoke stops this device immediately. If the Mac is unreachable, Dot Link saves the removal request and retries while running or when reopened. The existing connection section shows whether Mac removal is still pending. If saving fails, keep the app open; reopening may restore the connection. You can also remove connections from the Mac. Update both the Mac and Even companion to use persistent disconnect and cross-origin retry.

## Photos

In the phone composer, tap the camera icon to take a photo or the photo icon to choose one from your library. Allow the corresponding Even app permission when prompted. Add up to four photos, one selection at a time, and use the × on a preview to remove one. Add text by typing or dictating, or send photos on their own.

Selecting or taking a photo adds it to your draft. Tap **Send** when ready, or dictate your message: with automatic speech sending enabled, the completed dictation sends the text and attached photos together. With it disabled, both remain in the draft until you tap **Send**. Selecting a photo alone never sends it. A failed send keeps the draft so you can retry. Closing the app discards unsent photos. Conversation history shows the photo count; it does not retain a photo gallery. Photos require a Mac relay with photo-attachment support; the app asks you to update the Mac if it is too old. Camera and library availability depend on the installed Even host app. Photos waiting for Dot are kept for up to 24 hours. If they expire, select them again and resend. If temporary storage is full, retry later; your draft stays in place.

## Speech

Speech input requires Even 0.2.14 or later. Provider labels and detailed errors require 0.2.19; all six provider/model labels require 0.2.21. If these are missing, update the companion through Even Hub.

Choose the service in **Speech input** on the Mac:

| Service | Where recordings go | Cost | What you need |
| --- | --- | --- | --- |
| Local Whisper small | Stays on your Mac | Free | Nothing extra |
| Soniox, ElevenLabs, Microsoft, OpenAI or AssemblyAI | Directly from the Mac to the selected service | Your account's charges and limits | Your own service key, entered in the app. Microsoft also needs an Azure Speech resource endpoint; use **About the endpoint** for instructions. |

Changes apply to the next recording; there is no automatic fallback. Saving a key does not test provider access—try a recording. Typed messages do not use speech recognition. Your Mac checks recordings for speech before using any recognition service. A recording with no detected speech sends no message, even when automatic sending is enabled. The check uses the same policy for every language; it does not authenticate the speaker.

Keys are stored separately in macOS Keychain. Choose **Always Allow** when prompted; an app update may require permission again. To replace a key, delete it and save the new one. Deleting the active service key switches speech input back to Whisper.

Web addresses remain visible as plain text in the phone conversation and do not open when tapped. On the glasses, each address is replaced by a short localized placeholder indicating that the link is shown on the phone. Read-aloud skips both web addresses and these placeholders.

For **read-aloud**, use the switch in the Even companion. It starts OFF on first use and remembers your ON/OFF choice when you reopen the app. Selecting a different interface language turns read-aloud OFF; turn it on again when you want to listen. Reopening does not replay earlier replies. **Speech output** on the Mac identifies the current method as iPhone; external speech-output services are not yet available.

## Mac notifications

If Dot chooses to tell you about a shared notification, it uses the same G2 or Dot chat destination as a conversation message. A notification Dot marks silent stays silent. A deferred notification can be reconsidered later.

In the Mac app, turn on **Share all Mac notifications with Dot**. If **Accessibility access needed** appears, choose **Permissions** and enable Dot Link under macOS **Accessibility**. Add the installed Dot Link.app if it is missing. New installations start monitoring when you enable sharing and access is available. If you previously paused notifications, **Start notifications** resumes them. Dot Link uses your existing connection to Dot. You can tell Dot which notifications you want to hear about. There is no separate notification task to set up or renew.

**Known limitation for existing connections.** Some saved instructions tell Dot to finish when there are no unanswered questions. Dot can receive a signal and stop before reading the notification, even if notifications worked before the update. Updating the Mac app does not rewrite those instructions. Leave working Accessibility access in place.

When the Mac recognizes a previous notification registration but cannot confirm that the same Dot has handled a notification through the conversation, it shows an **unconfirmed** update status. Sharing stays on. A new item or a shared test notification lets the Mac check this automatically. Only a read followed by a decision clears the warning. The latest item has its own status, so an earlier decision cannot confirm a new notification.

Sharing starts off. When enabled, Dot can read visible sender names, headings and text from new notifications. Some formats are unreadable. Dot Link does not open the source chat or email or reply in the source app.

Leave sharing on during normal updates and restarts. Dot Link checks that the same Dot is connected before sharing. A disconnected Mac may miss notifications. Missed items are not replayed.

**Can’t verify this is the same Dot as before** means delivery is blocked. The connected Dot may have changed, or an older installation may lack the record needed to verify it. Check which Dot is connected first. If you recognize that Dot and want it to receive new Mac notifications, turn **Share all Mac notifications with Dot** off and back on once. This gives the current Dot fresh permission. If you are unsure, leave sharing blocked. You do not need to pair devices again or reset Accessibility. This step applies only to this warning.

The Mac menu and settings show whether sharing is off, monitoring is paused, access is missing or the connection cannot be verified. The current sharing state appears separately from Dot’s decision on the latest notification. After a restart the Mac waits for a new notification. A forwarded item stays unconfirmed until Dot reads it and chooses to announce, defer or stay silent. A confirmed decision does not prove an announcement appeared in chat or on your glasses.

If sharing is on hold because the Mac cannot keep track of notifications, check available storage and reopen Dot Link. If the warning persists, keep the saved data intact and report the problem. Changing Accessibility access or reconnecting Dot will not repair notification storage.

**Send test notification** checks whether this Mac detects the example. It requires permission for Dot Link to show notifications in macOS. When sharing is active, the test also shows whether Dot handled that example. Local detection alone does not confirm Dot received it. The test never turns sharing on.

Turning sharing off, pausing collection or removing Accessibility access stops new sharing. An unexpected app exit ends intake within 30 seconds. Stopping notifications leaves conversation and other sharing choices alone. Dot Link preserves an explicit reception stop from an earlier version until you choose to enable sharing again.

## Location sharing

Requires Mac 0.4.0 or later and Even 0.2.23 or later.

In ChatGPT **Settings → Plugins → your Dot Link connection**, choose **Update tools** if location tools are missing. The connection may still have the name you chose when creating it. The tools include `get_location_context`, `get_mobility_context`, `respond_to_location` and `respond_to_context`, with the `location.updated` event. The combined response tool lets Dot use relevant shared sources in one answer; no additional sharing switch is needed.

For automatic context reception, update to Mac 0.4.34 or later. Turn on **Share my location** under **Sharing settings** in the Even companion and grant the phone's location permission. Dot Link connects that choice to your existing Dot's context reception. There is no separate monitoring switch or follow-up setup request. Dot decides whether useful information warrants an announcement, and can remain silent. The status shows when Dot is ready. With **Weather context** enabled, weather for the shared current location joins those same decisions.

With Mac 0.4.23 or later, nearby streets, paths, areas and terrain references are added automatically while Dot is subscribed. Coordinates remain available during map loading or failure; a first area can take several minutes, while cached areas are faster. No region-download step is needed. References are not navigation or evidence that you entered a venue.

Sharing starts off. Turning it off stops new sharing and clears the relay's current location. If the Mac cannot receive the stop, sharing expires 90 seconds after the last relay update. The subscription stays available for later use but cannot read a location while sharing is off. Stopping does not delete locations already read by Dot, saved announcements or cached map data. The Mac removes map entries after 30 days without use; their contents and use days can reveal approximate past areas. Background updates and battery impact depend on the phone and OS. See [data handling](privacy.md#location-sharing).

For walking and terrain evidence, also enable **Walking and terrain information**.
This separately permits the external queries explained beside the switch. It is off
by default and requires Dot Link for Mac v0.4.27 or later and Even v0.3.50 or later. If the Mac does
not support it, the option is unavailable with an update note; ordinary location
sharing continues. Ask Dot a normal
walking or hill question with a known destination; no route-mode or account setup
is needed. Public-transport data is not included. Dot interprets the evidence and
its limits; model time, slope and endpoints do not establish safe access. Turning
the option off stops pending queries when the Mac receives the stop. The saved
choice belongs to the selected Mac. Open **Data sources and privacy** for the
bundled English disclosure, support contact and full attribution.

### Remember recent places

On compatible versions that offer **Remember recent places** (starting with
Mac 0.4.30 and Even 0.3.53), open **Sharing settings** and turn it on separately
from **Share my location**. This lets Dot
refer to up to seven days of recorded places and movement. Collection needs both
options; old companions keep ordinary location sharing and do not upload history.
Refresh your existing ChatGPT connection's tools after updating the Mac relay.
Dot can use shared history to answer a question or suggest something during an
existing activity. You can ask Dot for fewer suggestions in conversation.

Turning current-location sharing off leaves existing history readable. Turn
**Remember recent places** off to stop collection and historical access, or choose
**Delete history** to erase the local history too. A failed control must be retried
when the Mac is reachable. See [retention and deletion](privacy.md#recent-places).

### Looking back with Dot

With Mac 0.5.0 and an Even companion that includes **Sharing settings → History**,
open that panel on the phone. Choose what the paired Mac can
save for your existing Dot and how long it can keep new records. The default
period is seven days. You can also choose one month, six months or one year.
Changing the period leaves each existing record’s original expiry in place.
Reopening the app or reconnecting restores the selected Mac’s choices.

| Source | What Dot can look back on |
| --- | --- |
| Phone locations and nearby places | Shared phone fixes, accuracy, available motion and phone time, and nearby map references. Recording requires current-location sharing. |
| Polar health observations | Shared sleep, activity, synced heart rate, recovery and exercise observations. The latest registered profile stays under **Health context**. |
| Weather forecasts and their revisions | Forecasts already obtained for a shared location or a place you asked about, including which forecast was available at the time. |
| Planned walks and model terrain | Requested routes, their endpoints, steps, geometry and available terrain estimates. A saved plan does not establish where you walked. |

Turn a history source off to stop recording and block Dot’s access to that
archive. Previously saved records continue to expire. **Delete** also erases that
source’s saved history on this Mac. Deleting Polar history clears both the
seven-day observations and extended history while keeping the latest profile.
With **Health context** still on, your Mac can collect new seven-day observations.
Stopping ordinary health sharing also stops extended Polar recording. Authorizing
a different Polar connection or using an older app that rewrites its health vault
requires a new choice before that archive can record again.
Existing seven-day location and health sharing keep their original scope until
you choose a source in **History**. Weather and walking history each need their
own opt-in in addition to permission to obtain the live evidence.

In your normal conversation, you might ask “How did my activity compare on those
two afternoons?” or “What rain was forecast for Saturday when we planned the
walk on Thursday?” Dot selects relevant fields from available local records.
Reading history makes no new provider request. [Storage, access and deletion](privacy.md#history-settings).

## Remember a place for a particular purpose

Talk to Dot as usual. A question about today’s meeting place needs no setup. If Dot asks, “Use the south entrance next time?” and you reply, “Yes, same place next time,” that reply can save the designation. You can also tell Dot to change the meeting entrance or forget it. A correction applies to the specified entrance. The other places you use keep their own meanings.

On a compatible paired companion, Dot Link can match your reply to the question you were answering. If a change needs on-screen confirmation, the conversation shows the specific proposal. You can confirm it or skip it. A chat without a verified link to the paired participant can still use the place for that conversation. Its messages alone cannot change the Mac’s saved designations.

An independently specified point stays until you change or forget it or remove its owner pairing. A designated plan depends on access to the original plan. A link to a saved place follows your corrections to that place. Forgetting a designation stops future local use and leaves past replies available to read. A fresh designation and confirmation are required to remember it again. Your Mac cannot erase a conversation or memory already held by the external Dot.

## Updates

Use **Check for updates** in the Mac app. Automatic updates are currently paused. No GitHub account or token is required. Starting a manual update interrupts the active conversation while the Mac app restarts. After you choose **Update**, Dot Link first refreshes the running app and continues the approved update automatically; you do not need to quit, reopen it, or approve the same update again. A progress window shows download, verification, preparation and installation; after restart it shows connection recovery, then automatically opens Dot Link and closes the progress window. A paused connection stays paused. Percentages are shown only when progress is measured. Closing the progress window does not cancel the update. If the app says **Finish the current settings operation, then click Retry update**, finish that operation and choose **Retry update**.

Updates preserve connection settings, pairing and history. After recovery succeeds, obsolete app backups are automatically removed, keeping one verified rollback generation; older accumulated backups are also cleaned up. No manual storage cleanup or extra setting is required. You do not need to recreate your tunnel or pairing. Update the Even companion through Even Hub separately. For conversational place and Home assignments and individual conversation deletion, use Mac 0.6.0 or later with Even 0.5.3 or later. You can update either one first. The command-line installer stops if an app already exists in `~/Applications`; it is for installation, not replacement.

If you remove a pairing and create a new one, the Mac keeps the questions, replies and announcements addressed to the former pairing under its usual history limit. The new pairing can see its own messages and older history that predates pairing-specific delivery.

When an update changes Dot's tools:

1. In ChatGPT, open **Plugins** and select the installed Dot Link plugin.
2. Choose **Settings → Update tools**.
3. Go back to your usual Dot conversation and finish any work in progress.
4. Select **Restart** in its top action menu.

If a new tool is still missing after the restart, ask that Dot to rediscover the tools on its existing Dot Link connection.

## Troubleshooting

If you can still chat with your usual Dot, ask it to check the Mac connection. A successful `get_status` call confirms that Dot can reach the Mac at that moment. Dot can also check whether it is registered to receive questions and, where available, whether notifications are ready or the last location measurement is fresh.

For a missing reply, tell Dot roughly when you asked the question. Dot can check the progress of a question received by the Mac in the past 30 minutes, without opening the question or marking it as read. If several questions match, Dot can ask which time you meant. Dot can check when the Mac received your question, when Dot’s service acknowledged the notification, and when Dot first retrieved your question. Each time is available only if the Mac recorded it.

When the Mac still has the routing decision for that first reply, Dot can tell you when and why the Mac chose the glasses or your ChatGPT conversation. For example, the companion may have reported that the glasses were in their case, or the Mac may have reached its deadline waiting for an answer. A reply saved for the glasses still needs confirmation on the glasses themselves. **Connection details** in the Even companion shows the available device readings. If Dot cannot reach the Mac, use [Setup support status](#read-the-result-and-continue).

| Problem | What to check |
| --- | --- |
| Start relay fails | Follow the failed step and guidance shown in the Mac app. For Tailscale errors, check that Tailscale is connected and review MagicDNS, HTTPS Certificates and Serve access in the Tailscale admin console. An existing Serve/Funnel configuration is not replaced automatically. If it still fails, choose **Copy diagnostics** and include that text in your issue. |
| A previous setup or update is unfinished | Choose **Retry recovery**. Dot Link completes the interrupted change using the installed app and keeps your connection settings, keys, pairing and history. Do not delete recovery files or uninstall. If the app reports that it cannot verify itself, replace only the app with an official download, keeping Application Support data, then reopen it. |
| The app asks you to check its location | Quit Dot Link and follow the replacement guidance for `~/Applications/Dot Link.app`. This location requires a regular Applications folder and a full app copy; replace a link at either path rather than replacing files at its destination. Keep Application Support data and update records. Open the installed app afterward; you do not need to recreate your tunnel, keys or pairing. |
| Mac cannot reach Dot | Confirm tunnel ID, API-key permissions and the connection selected in your existing Dot. Send the Mac app's setup message and choose **Check connection to Dot**. |
| Phone offline | Check the phone’s internet connection. Dot Link retries automatically. |
| Mac connection error | The paired address responded, but the connection could not be completed. Check Dot Link on the Mac. |
| Mac unreachable | Check Tailscale on the phone and that the Mac is awake, connected to Tailscale and running Dot Link. The app cannot distinguish a missing phone VPN from an unreachable Mac. It reconnects automatically; keep the existing pairing. |
| Even cannot pair | Keep the Mac awake, resume Dot Link, and connect Mac and iPhone to the same Tailscale network. Generate a fresh code and paste it in full within two minutes. |
| Notifications stop after an update | Open **Mac notifications** to check the current status. If Dot Link reports **Accessibility access needed**, enable it in **Permissions**. Only if the switch is already on and that warning persists, remove Dot Link from the Accessibility list with **−**, add the installed Dot Link.app again with **+** and turn it on. If Dot Link has access, leave it enabled. Changing Accessibility settings cannot restore a disconnected Dot. |
| Speech service rejects a recording | Check the selected service, key, account access and billing; for Microsoft also check the endpoint. Saving a key alone does not verify it. |
| Mac 0.3.0 or 0.3.1 waits for Even to close before Dot was ever connected | Quit Dot Link and replace only the app in `~/Applications` with the latest ZIP. Keep Application Support data; do not uninstall. |

If you see **Continue in your Dot chat**, open your existing Dot conversation for the answer. Find the matching time in **Connection details**. For a connected G2, `isInCase` marked `other` means the phone returned a value other than true or false. `absent` means the field was missing. Neither establishes case position, even when charging is false. **No response to the check** describes only the last check. Earlier checks may have received a response.

Use **Connection details** in the Even companion to inspect connection status. With Even 0.4.9 and Mac 0.5.13 or later, it also shows where recent replies went and why. From Even 0.4.11 and Mac 0.5.14, each entry also shows what the glasses reported for that reply. Times are in UTC. A dash means that timing or version was unavailable. If the Mac is unreachable, the panel labels the last data received. For unresolved problems, [open an issue](https://github.com/YusukeIt0/dot-link/issues) with the time, versions and symptoms. Exclude credentials, pairing codes, private conversations and unreviewed diagnostic files.

**Copy diagnostics** appears after a Start relay setup failure. The failure guidance and copy button remain available after refreshing the status or returning from Advanced settings. They clear when you start another setup operation, including retrying Start relay. It copies only the failed step, a known error code, available command exit/signal information, and the Mac app version/build. It does not copy keys, hostnames, paths, command output or conversations. The last activation failure is also saved locally in `~/Library/Application Support/Dot Link/.runtime/setup-failure.json` when the installation has been located and that folder is writable; it includes the failure time. Dot Link removes it after activation completes without an error when file permissions allow. This is separate from connection-status checks and is not uploaded automatically. A failed step can have made partial progress, so check the current status before retrying.

Mac 0.4.7 may show only `SETUP_FAILED` and does not provide this diagnostic record. That code alone does not identify Tailscale, API-key permissions or any other specific cause. Avoid deleting settings or repeatedly reinstalling based on that code alone.

## Pause, quit and uninstall

| Action | What stops | What is kept |
| --- | --- | --- |
| Close the Mac window | Nothing; Dot Link keeps running | Everything |
| **Pause** | The relay and notification collection | Settings and history. Reopen the app to resume. |
| **Quit** | The app and its services | Settings and history. Reopen the app to resume. |
| **Uninstall Dot Link…** | Everything | Nothing. See below. |

From Mac 0.4.38, if the running app is moved or removed, Quit may be unable to start its stop
helper. Dot Link stays open and shows the original app location. Restore the
complete app there, keeping your saved settings, then choose **Retry Quit**.
Sharing is not confirmed stopped until Quit succeeds. If the helper never
started, notification forwarding returns to its previous state. If a stop began
but could not be confirmed, notification forwarding stays paused while other
sharing may still be running. Force-quitting the window does not confirm that
the background services stopped.

**Uninstall Dot Link…** moves the app, runtime, speech model, connection settings and conversation history to Trash and removes speech-service keys from Keychain. There is no option to retain settings; setup is required to use the app again. See [data handling](privacy.md#disconnecting-and-deleting) for removal limits and external-service data.

### Application language

See the README for [supported interface languages](../README.md#make-it-yours).
Each app initially follows its device language, with English as the fallback,
and lets you select another supported language. The choice does not translate
conversations or change pairing, notification sharing, speech-service
configuration, or the wake phrase.

## Optional weather context

With current location and weather sharing enabled, Dot can use a location it
has just read to discover the corresponding forecast reader. This works with
your existing sharing choices and requires no additional setup.

Open **Sharing settings → Weather context** on the companion for your selected Mac.
Read the disclosure and the MET Norway service terms. With Even 0.4.1 and Mac
0.5.0, turning Weather on shares both forecasts and satellite estimates of recent
rainfall nearby. Weather starts off.

If you were already sharing forecasts only, forecasts continue. The first time
you use the updated companion in the foreground and it can confirm that setting
with your paired Mac, choose **Use nearby rain estimates** or **Keep forecasts
only** in the prompt. If you keep forecasts only or leave the prompt, you can add
nearby rain later in **Sharing settings → Weather context**. Choose **Forecasts
and nearby rain** and confirm. Your forecasts stay on while you make this change.
If you already share both, or have Weather off, the companion keeps your setting.
Earlier versions that support forecasts continue to work with their existing
Weather settings.

Your Mac sends rounded coordinates to MET Norway. It downloads a global NOAA
file from Amazon S3 and estimates nearby rain locally. Both services see the
Mac's outgoing IP address. Current-location weather needs fresh phone location
sharing. You can also ask about a particular place. Ordinary weather requests
work with the existing Dot. A cold satellite lookup can finish after the forecast
arrives. The Mac reuses the downloaded file for other places. If the Weather
tool itself is missing from an older ChatGPT connection, see the connector
setup instructions for refreshing that connection.

Turning Weather off stops live weather after the Mac acknowledges the change.
Turning location sharing off stops current-location weather. **Sharing settings
→ History** controls saved weather separately, including retention and deletion.
If you previously enabled weather history, adding NOAA allows newly acquired
nearby summaries to be saved for the selected period. [Weather sources and privacy](../public/weather-sources.html).

## Optional SwitchBot context

SwitchBot’s OpenAPI is for personal use with your own account. For a commercial
application or large-scale deployment, contact SwitchBot first. [SwitchBot’s API usage policy and contact information](https://github.com/OpenWonderLabs/SwitchBotAPI#introduction)

In the Mac app, open **Connections → SwitchBot**. Enter the values from the
developer options in your SwitchBot app in the **Token** and **Secret Key**
fields, then choose **Save**. Saving or replacing credentials leaves sharing
off. With credentials saved, the Mac requests the device list directly from
SwitchBot when you open this page, save credentials or choose **Check access**.
The page shows **Not connected** before setup, **Connected** after a successful
check, and **Couldn’t verify the connection** if the Mac cannot confirm access.
The check does not share the list with Dot or change the Even companion’s
sharing setting.
If a credential change is interrupted, choose **Check access** to recover the
saved credentials.
Use **Back to connection** to return to the connection settings.
[SwitchBot credential guide](https://support.switch-bot.com/hc/en-us/articles/12822710195351)

In the paired companion, turn on **SwitchBot** in **Sharing settings**. This
lets Dot read linked device names and available states, and operate supported
devices when you ask, accept a suggestion, or give a standing instruction.
You can change those instructions in the conversation. Turn SwitchBot off to
stop new reads and commands once the Mac confirms the change.

You can tell Dot which device to use for a room. In the paired conversation,
say or type “From now on, use the hall meter for my study.” Later you can ask
“How warm is the study?” The Mac looks up the same device even if you rename
it. If you move the sensor, tell Dot which room to use from now on. To remove
the assignment, ask Dot to forget it. You can still ask for a one-time reading
without saving a room. If one instruction clearly assigns two rooms, Dot can
save both. If one room's device is unclear, the confirmed room stays saved
while Dot asks you to choose the other room's device by name.

When your wording leaves future use open, Dot can ask a short question in the
conversation. Answer it there. If a separate confirmation is needed, Dot can
offer one tap in that same paired conversation. The Mac checks the owner and
the selected device before saving. Turning sharing off or replacing the
connected account ends access to its saved assignments. Sharing again starts
a new grant.

If an earlier build shared device state only, updating the Mac turns SwitchBot
sharing off. Turn it on if you want to allow both reading and control. If the
Mac still runs the earlier build, the companion shows when that previous
state-only setting is active.

Available readings and operations depend on what your account exposes. An empty
list, a device without a status readout, and an offline device give Dot different
information. A command accepted by SwitchBot may still have an unknown physical
outcome. Direct infrared controls in particular can lack state feedback. Unknown
models appear in the device list with no available actions. Dot Link also omits
access-control commands, camera capture, and custom learned infrared commands.
If the tools are missing, refresh the existing Dot Link connection and restart
the same Dot.

## Polar health context

1. Open **Healthcare settings** in the Mac app, then **Open Polar registration**.
   Register an AccessLink client with redirect address
   `http://localhost:3464/polar/callback`.
2. Enter its **Client ID** and **Client Secret**, choose **Connect Polar**, and complete
   Polar login and consent in the browser. The callback stays on this Mac.
3. In the Even companion, open **Sharing settings → Health context** to enable sharing.
   Your Dot can take shared records into account in everyday conversations.
   For example, if you have plans later, it can suggest an easier way to get
   there without waiting for you to mention feeling tired. When something
   changes from your usual pattern, Dot can also check in if it would help
   right then. No extra switch or setup chat is needed. Tell Dot when you
   prefer quiet. Turn off **Health context** to stop sharing and further reads.

Keep Polar Flow synchronized. Acquisition runs about every 30 minutes while sharing
is on. Records can arrive late or have gaps. This feature provides no live
monitoring, diagnosis or emergency alerts. Profile values are registered information,
not measurements made by Loop. **Fetch profile again** updates height, weight and
date of birth after a successful Polar read. Sharing OFF also blocks profile refresh.

**Delete health data** stops sharing and removes the local profile and measurements.
Earlier measurements will not return if you enable sharing again. The profile can
be fetched again explicitly. Offline changes are not shown as completed: reconnect
to the Mac and retry. Local deletion does not erase context already delivered to Dot.

Use **Reconnect Polar** after authorization expires or is revoked. Saved application
credentials are reused. **Disconnect Polar** removes local health data and deregisters
the connection at Polar. A pending disconnect needs retrying or revocation in your
Polar account; local reset alone cannot confirm remote revocation. Encrypted data
cannot be recovered without its Keychain key. See [data handling](privacy.md#optional-polar-health-context).
