# Data handling

[Quickstart](https://github.com/YusukeIt0/dot-link#quickstart) · [User guide](setup.md)

Dot Link connects Even G2 to your existing ChatGPT Dot through a relay on a Mac you control. There is no shared conversation server operated by the developer. Your Mac and iPhone need your own Tailscale connection.

This page describes the versions listed in the [implementation baseline](#implementation-baseline).

## At a glance

This summary links to the sections below, which give the full details.

```mermaid
flowchart LR
  G2["Even G2"] <-->|Bluetooth| Phone["iPhone<br/>Dot Link in the Even app"]
  Phone <-->|Tailscale| Mac["Your Mac<br/>Dot Link relay"]
  Mac <-->|"OpenAI tunnel"| Dot["Your Dot<br/>in ChatGPT"]
  Mac -.->|"Only for features that need them"| Ext["Other services<br/>speech, maps, weather,<br/>SwitchBot, Polar, downloads"]
```

### What goes where

| Information | Who receives it | When | Details |
| --- | --- | --- | --- |
| Speech | Stays on your Mac with local Whisper, the default. If you select an external speech service, recordings go from your Mac to that service. | Each recording | [What is collected and sent](#what-is-collected-and-sent) |
| Messages and photos | Your Dot, through your Mac | When you send them | [What is collected and sent](#what-is-collected-and-sent) · [Photos](#photos) |
| Mac notifications | Your Dot | Only with **Share all Mac notifications with Dot** on. Off by default. | [What is collected and sent](#what-is-collected-and-sent) |
| Location | Your Mac and your Dot. The Mac also downloads nearby map data from Overture Maps, which can infer the area. | Only with **Share my location** on. Off by default. | [Location sharing](#location-sharing) |
| Walking and terrain | FOSSGIS OSRM receives exact start and end coordinates. Terrain requests to AWS S3 reveal the area. | Only with **Walking and terrain information** on, when Dot needs it. Off by default. | [Walking and terrain](#walking-and-terrain) |
| Weather | MET Norway receives coordinates rounded to 0.01 degrees. With nearby rain, the Mac downloads a global NOAA file from Amazon S3. | Only with **Weather context** on. Off by default. | [Weather context](#weather-context) |
| SwitchBot | SwitchBot receives your credentials, device identifiers and commands. Your Dot receives device names and states. | After you save credentials on the Mac. Dot has access only with **SwitchBot** sharing on, which is off by default. | [SwitchBot](#optional-switchbot-context) |
| Polar health | Your Mac reads from your Polar account. Your Dot receives the shared health context. | Only with **Health context** on. Off by default. | [Polar health](#optional-polar-health-context) |
| Downloads | Hugging Face (speech model) and GitHub (updates) receive ordinary connection information such as your IP address | First setup and updates | [Diagnostics and external services](#diagnostics-and-external-services) |

Dot Link has no app analytics. Diagnostic files are not sent to the developer automatically.

### What your Mac keeps

| Information | How long | How to remove it |
| --- | --- | --- |
| Conversations and shared notifications | The latest 100 conversations and 100 notifications, plus up to 1,000 messages from Dot. They are not deleted by age. | Delete a conversation from the paired phone. Uninstalling moves all history to Trash. |
| Photos | Until Dot replies, 24 hours pass, or the conversation leaves the latest 100 | Removed automatically |
| Recent places | Up to seven days | **Delete history** |
| Polar health | Measurements for up to seven days, encrypted. The latest profile stays until deleted. | **Delete health data** |
| History you choose to keep | Seven days, one month, six months or one year | **Sharing settings → History**, then **Delete** for that source |
| Map data cache | Removed after 30 days without use. At most 256 MiB. | Uninstall |
| Saved places and Home devices | Until you change or forget them | Ask Dot to forget them |
| Keys and connection settings | Until you uninstall. Speech service keys and SwitchBot credentials are in macOS Keychain. Other credentials, such as the tunnel's, are in owner-only files. | **Uninstall Dot Link…** |

Deleting information on your Mac cannot remove what was already sent to Dot or other services. Their own settings and policies apply.

## What is collected and sent

**Optional setup support.** The read-only Mac support command checks saved installation state locally. **Setup support status**, available in the Mac setup window's **Advanced settings** and the menu bar, displays selected results from the app's existing connection checks, including a saved pairing and the last observed Dot subscription. The report contains fixed status values, the app version, localized control names and, when available, the observation time and a product error code. Opening the report displays it locally. **Copy** puts the displayed text on your Mac clipboard. You choose whether to share it with your own assistant or include selected details in a support issue. Dot Link sends no support telemetry and creates no assistant registration.

While Dot Link runs in Even Hub, the companion can answer the paired Mac while you use another iPhone app. Case and connection readings are evaluated on the phone. Exiting Dot Link stops those checks.

- **Audio and conversations:** Hold-to-talk captures G2 audio until release or a stop action, with a 30-second limit. “Disable hold-to-record” blocks manual recording from the glasses and phone; enabling it discards an active manual recording without sending it for transcription. Text and separately enabled wake input remain available. Optional Hey dot input (default off) keeps the G2 microphone open while Dot Link is active and detects the cue locally on the phone. The Even SDK's speaker-role classification is used locally to suppress wake cues classified entirely as other speech. It is not speaker authentication; unknown or mixed classifications preserve activation. Role metadata stays in a bounded two-second memory buffer, is cleared when listening stops or capture begins, and is not stored or sent to a service. Waiting audio stays in bounded memory and is not sent to a service or written to a recording file. Following speech is captured for up to 30 seconds and ends on silence. OFF, unpairing and app exit stop listening; a transient connection failure pauses new activation without discarding an active utterance; read-aloud and processing pause it. See [wake-word behavior and validation limits](wake-word.md). Audio goes over HTTPS to your Mac. Before transcription, the Mac checks every recording for speech locally using the bundled Silero model, regardless of recording method, interface language or selected speech service. Recordings with no detected speech produce no transcript and are not sent to a speech service or Dot. This check stays in memory and does not identify who is speaking. Free local Whisper transcription is the default. If you explicitly select an external service (Soniox, ElevenLabs, Microsoft, OpenAI or AssemblyAI) in Speech input on your Mac, subsequent recordings go directly from your Mac to that service using your API key. Your service account charges and limits apply. Unselected services are not contacted, and failures do not trigger an automatic provider switch. Selecting OpenAI transcription is separate from connecting your existing Dot. Transcribed or manually submitted text goes to your existing Dot through your personal ChatGPT connection. Replies and proactive messages return through the Mac to G2.
- **Pairing and camera:** The current pairing flow pastes a code generated on the Mac. It does not use the camera. Legacy Even packages (0.2.13 and below) and the web UI bundled with Mac 0.2.21 contain hidden QR/camera code. Pairing codes are credentials; do not share them.
- **Head movement:** With “Show when I raise my head” enabled, G2 motion sensor values are used locally to decide when to restore the display. This setting defaults to on and can be disabled in display settings. Dot Link has no code to send these sensor values to the Mac or Dot, or store a movement history. Settings such as the calibrated forward angle are saved.
- **Mac notifications:** This optional prototype reads Notification Center title, description and value strings through macOS Accessibility while monitoring is active. Ordinary application notification strings may be read into memory for classification. With “Share all Mac notifications with Dot” enabled, visible sender names, headings and text from readable new notifications go through the Mac relay to your existing Dot. Sharing defaults to off. Notifications may be shared without an identified source; unknown sources and senders are not inferred. Chats and emails are not opened to retrieve content beyond the notification. Dot decides whether and when to announce it. Not every notification format or immediate arrival is guaranteed, and replying in the source app is not supported. The Mac uses the same verified connection as conversation. It sends a content-free notification signal and checks access for each read and decision. Turning sharing off, pausing collection or removing Accessibility access stops new sharing. If the app stops unexpectedly, new relay intake expires within 30 seconds. Previously shared notifications and Dot’s own history are not erased. A test notification follows the normal sharing choice. When sharing is off or the old notification helper is being replaced, the app checks the test locally without forwarding it to Dot. A test does not enable sharing. Pausing notifications alone does not stop the conversation relay.
- **Read aloud:** When enabled, Dot replies with web URLs omitted are passed to the device's Web Speech API. Whether speech processing stays on the device depends on the device and voice engine.

Web addresses in conversation messages remain plain text on the phone. Dot Link does not open their destinations or fetch previews. Original URL text remains in the Mac conversation history.

On a verified conversation subscription or renewal, the relay grants up to 24 hours (one hour by default in formal Mac 0.4.40) to the same callback. A shorter requested lifetime is honored. Startup preserves the previously granted deadline. Unsubscribing or receiving a terminal callback response ends the grant. Optional sharing subscriptions keep their own lifetimes and consent controls.

The local conversation relay retains its latest 16 subscription changes or failed renewals for restart diagnostics. Each entry contains the change type, time, granted expiry and, when supplied, requested lifetime. The entries omit callback addresses, signing secrets and conversation content.

Notification sharing has its own consent and stop controls. The Mac stores an opaque identifier for the verified conversation recipient with the sharing choice. This identifier survives renewals of that connection. The Mac does not transfer an existing choice to a replacement recipient. During an upgrade, it checks earlier registration and activation records and connection history. If older connection records have rolled off, the Mac can check the recipient ID and date on an earlier conversation record without inspecting message text. Sharing stays blocked if the Mac cannot verify the recipient. Old registration records can remain locally for compatibility and to honor an explicit stop. The relay does not request a separate notification task or send new notifications to the old callback. Even synthetic diagnostic notifications require active sharing to reach Dot.

The Mac checks retained decisions for the same sharing choice and Dot to show whether notification handling has been verified after an upgrade. This check uses local receipt and decision records, reads no notification text and sends nothing to Dot. A decision from an earlier session does not grant access to an earlier notification.

## Choosing where Dot replies

When a message is ready, the Mac asks the paired companion whether G2 can receive it. The phone checks the connected glasses’ case state and uses it for both the header and delivery. It compares accessory identifiers locally to distinguish the G2 from other devices. The availability response contains the request ID and a short-lived result. If the state or connection is uncertain, the Mac keeps the reply in memory and rechecks for up to ten seconds before handing it to the existing Dot chat. Dot Link records the availability used for each new routing decision. It does not collect a continuous history of wearing, gestures or case changes.

If the message belongs in the existing Dot chat, the Mac briefly holds its approved text and rechecks the source before authorizing a single native chat send. The Mac separately retains up to 1,000 routing records each for questions, independent or follow-up messages, and notification announcements. A record contains opaque IDs, a digest and whether the handoff was claimed. The chat-only answer does not enter the glasses history. OpenAI handles the resulting chat message. A claim does not confirm that a native message was sent, displayed or read.

For each new shared notification the Mac sends an app signal without the source app, title or body. It does not enter question history. For up to five minutes the existing pending input tool can show that a notification action needs attention. It shows only the type of action, without a message, ID, time, count or read permission. The Mac stores an opaque signal ID, a binding to the conversation and sharing choice, and an item-specific receipt. If the receiver cannot see the extra event fields, it can use the signal ID to look up the notification ID and receipt. This lookup does not read the notification. Reading it requires both fields. The Mac checks that sharing is still enabled, the same connection is active and the item belongs to this sharing interval. It does not expose a list of receipts or create a second archive.

A G2 notification receipt records that the same paired companion returned a token from the response containing that announcement. It does not record whether the wearer looked at it. Existing saved notification and conversation history retains its original records.

## Optional SwitchBot context

Sharing starts off. The Mac stores the household’s SwitchBot Token and Secret
in Keychain. The paired companion controls sharing. The Mac signs requests
and connects directly to the SwitchBot cloud. SwitchBot receives the account
credentials needed for authentication (the token and a per-request signature),
the Mac’s outgoing IP address, the requested device identifier when applicable,
and the command and parameters when operating a device. The signing secret
stays on the Mac. With saved credentials, the Mac checks the connection by
requesting the device list when the SwitchBot settings page opens, credentials
are saved or **Check access** is selected. This check can run while sharing is
off. It neither sends the list to Dot nor changes the companion’s sharing setting.

Turning SwitchBot sharing on lets the existing Dot retrieve device names,
types, supported capabilities and permitted status fields. It also permits
supported operations when the owner requests them, accepts a suggestion or
gives a standing instruction. Dot interprets those instructions in its existing
conversation. Dot Link keeps no separate history of SwitchBot observations.
An earlier state-only grant is turned off when the Mac updates.
Switching off stops subsequent access after the Mac acknowledges the change.
An operation already sent can still take effect, and earlier conversations can
retain information already shared. Replacing or removing the credentials ends
the old grant.

If you explicitly remember a Home device for a room, the Mac encrypts your
room label, description, device name at confirmation and provider-specific
device identity in the Home source's local store. Dot receives a short-lived
device reference. Each lookup checks the same paired owner, account and
uninterrupted sharing grant. Two devices with identical display names keep
separate identities. The assignment records where you told Dot the device
belonged. A new reading describes the sensor, and does not locate any person
or pet.

Correcting a designation immediately invalidates evidence for its old version.
Forgetting one removes that assignment from future lookup. Ending its source
grant blocks reuse immediately and local maintenance retires the encrypted
entry. The new grant after sharing is turned on requires a new owner designation.
Earlier messages already delivered remain governed by the conversation and
service where you received them. Saving or changing an assignment sends no
device command.

When you explicitly give an ongoing instruction about a designated device, the
running Mac relay can keep temporary evidence of the original paired turn and
comparison hashes for the exact action, purpose, conditions and instruction. This evidence can outlive a five-minute
device reference. A later turn from you ends its use because that turn may
change your instruction. Closing the relay, changing the device assignment,
ending the pairing or turning off sharing also ends its use.

## Optional Polar health context

Health sharing starts off. In **Healthcare settings** on the Mac, each user registers
an AccessLink client and authorizes their Polar account in a browser. Client secrets
and bearer tokens never pass through Even or AI tools. OAuth registration alone does
not start health acquisition. In Even, **Sharing settings → Health context** enables
Mac acquisition and access by the existing connected AI. The Mac polls about every
30 minutes while sharing is on; Polar Flow synchronization and API availability
can add delay. The data is not live physiology.

Product instructions invite the connected AI to interpret possible fatigue, tension
and energy from relevant shared evidence and conversation, and adapt its engagement.
Dot Link does not calculate or store inferred state labels or a new fatigue score;
the instructions do not add collection, permissions or retention.

The Mac allowlists sleep, steps/activity intensity, synced heart rate, nighttime
HRV/recovery/breathing, exercise summaries without routes, and the latest registered
height, weight and date of birth. Names, gender, calories, raw GPS routes and arbitrary
extra profile fields are not retained. API envelopes are processed in memory and
are not saved. Ordinary health sharing keeps measurements for up to 168 hours
from their source-time boundary. Offset-free dates use the earliest possible UTC
boundary, which can shorten retention.
The latest profile is retained until deletion/disconnection, without historical
versions. A profile edit timestamp is not a weight measurement timestamp.

Both recent and historical reads can include an entire retained sleep record
when part of that night overlaps the requested time. The record can start
before the requested period. Its original storage deadline still applies.
On a sleep read, the Mac can sum the light, deep and REM durations already
included in the response. It computes that total for the read only. A
field-selected history request must select all three stages to receive the sum.

For activity intensity, the Mac retains provider classifications and source sample
timestamps (up to 2,500 per day), plus counts across all valid distinct returned
samples. Tool responses share a 96-sample detail budget across returned days and mark
reduction. When storage retained the full sample list, the Mac counts selected
samples by source hour and activity class at read time. History returns these counts only when
activity zone samples are requested. Counts do not establish durations. Old count-only records cannot
recover timestamps. The same health sharing, encryption and expiry rules apply.

For synced heart rate, the Mac calculates day/hour summaries from all valid samples
in each returned day, then retains at most 96 time-spread detail samples. Summaries
include observed clock spans, sample counts, ranges, sample means and the largest
gap between samples. They do not establish complete-day coverage or infer a health
condition. Original device clock times are retained without inventing a UTC offset.
Older saved records are identified as partial until replaced by a new acquisition.

When recent-place history is also shared by the same paired owner, heart-rate and activity reads
include dated phone timezone/UTC-offset evidence from those existing uploads, without
coordinates or place labels. This adds no collection or storage. The original phone
metadata remains in the existing history store under its retention and deletion rules;
it is not copied into the encrypted health snapshot. History OFF, deletion, revocation
and evidence expiry also fence pending combined health responses. Health remains usable
without history. A resolved record-date phone reference is the default interpretation
for offset-free health times; original Polar timestamps remain intact. This convention
does not certify the Polar clock. Conflicting or missing historical references remain
explicit, and the current timezone is not silently applied to older records.

The complete health snapshot, including profile, timestamps, credentials and
subscription metadata, uses AES-256-GCM authenticated encryption. A separate random
256-bit key is held by macOS Keychain through the app. Atomic temporary snapshots
are encrypted too; there is no plaintext database journal, index or fallback.
Only the format version, nonce, authentication tag and ciphertext length are visible.
With a separate Polar history grant, new observations can also enter a protected
archive for seven days, one month, six months or one year. The chosen duration
applies when a record is first admitted. Corrections and repeat downloads keep
its original deadline. The existing profile remains in its original vault.
Historical reads disclose only the requested fields to the same connected Dot.

The extended archive uses a random generation key protected by the health
Keychain key. Its index and fixed-size data pages are encrypted. Dates, categories
and counts stay inside those pages. The file uses about 81 MiB when enrolled.
Comparing snapshots can reveal which encrypted pages changed and when. The tool
reports capacity losses for affected categories and periods. Turning off the
archive blocks its writes and reads. Health sharing can still provide the
ordinary seven-day context. Deleting Polar history clears both stored observation
histories and preserves the latest profile. Disconnecting the account or deleting
health data also removes the archive. A full external backup with the original
keys and policy can still contain older records.

While sharing is on, the Mac can tell the same connected Dot which categories
of Polar records were added or revised, such as sleep or activity. These names
can reveal the type of data available. The event includes no measurement values,
profile fields, observation times or health assessment. Dot can then read relevant
records under the existing sharing permission. It may use them for everyday
suggestions or a timely check-in.

The Mac keeps an encrypted local record of its request for Polar event updates.
It stores the request identifier, delivery status and retry timing so a restart
can resume the same request. The record contains no health measurements.
Missing keys or authentication failure block access. Local reset deletes the
snapshot and its Keychain key. Sharing and access stop as soon as reset starts,
even while macOS is still removing the key; if removal fails, the error is shown
and sharing stays off. A new connection creates a new key.
Local deletion does not erase existing encrypted filesystem backups. Cloud storage,
key recovery and device migration are not implemented, and this is not end-to-end
encryption.

OFF stops acquisition and AI reads; saved measurements still expire. **Delete health
data** turns sharing off, deletes measurements/profile and prevents earlier measurements
from returning after re-enabling. **Fetch profile again** can restore only the latest
profile while sharing is enabled. Unpairing/revocation also removes retained health
context. Disconnect removes local health data and attempts Polar deregistration; a
failed remote request is shown as pending. If local access cannot be restored, revoke
the client in the Polar account before deleting local connection data.

Already delivered context remains subject to the connected AI's own storage and
policies. Health-based conversation replies follow ordinary conversation storage
on the Mac and presentation on the phone; the encrypted health snapshot is separate
from that conversation history. Local health deletion does not erase previously
shared conversations. Dot is instructed to identify Polar naturally within an answer
when Polar information contributes to that answer. Dot Link does not append a fixed
credit. A source mention in the answer is also spoken when read-aloud is enabled.
Actual model behavior and conformity with the detailed brand requirements remain
pending verification. See the [Polar API agreement](https://www.polar.com/en/legal/polar-api-agreement).

## Responses using several context sources

Dot can request a list of supported connections between readers. The list
contains public capability descriptions. To follow one from a previous read,
the relay checks the source-issued identifier against the current source and
sharing state. This lookup runs locally, returns only reader descriptions and
creates no stored associations. Reading a suggested source still requires its
normal consent. The lookup does not contact weather or map providers.

When a selected walking-history entry includes its requested destination, the
relay can issue a temporary reference to that plan. Looking up a forecast
through it requires both walking-history and weather-history access for the
same owner. The Mac reads the retained records locally and checks their versions
and expiry. The reference expires within five minutes and is lost on restart.
No separate copy of the destination or forecast is written to a relationship
database.

The connected AI can select relevant permitted location, weather, walking/terrain,
recent-place and health evidence for a reply or an unprompted suggestion. The Mac rechecks every submitted
source receipt before saving that message, including sharing stops, deletion,
revocation and expiry. This includes history that influenced a suggestion even
when the text mentions only the present. Silent decisions save no conversation message. Receipts and their bounded
retry decisions stay in memory and do not create a combined sensor history or new
data collection. When a new reader registers its own receipts, the relay verifies
the issuing reader and its owner at commit. Dot's recent-announcement view also
checks the original reader's recall permission. An answer that exceeds the
per-source receipt limit is rejected before storage. Accepted answers use the ordinary conversation storage described
above; stopping a source does not erase previously shared conversations. These
checks depend on the AI submitting every source used in its reasoning or text;
they do not infer provenance by inspecting generated prose.

During a verified conversation subscription, Dot can check up to five recent
unprompted messages and their storage times, including when location is off.
The relay uses references to newly stored outbound messages and rechecks their
source access. A verified renewal at the same callback can resume after a lease
lapse. A different conversation callback or relay restart starts with an empty
conversation view. During a conversation gap, an active location subscriber
can still read its own earlier location-informed announcements through the location tool.
Saved conversations from before the update are never imported into this view.
This adds no separate message archive, collection, permission or display receipt.

On Mac 0.5.0, the history tool lets the connected AI request selected fields
from the same paired owner's recent-place, Polar, weather and walking/terrain
records. Each request covers up to seven days. The Mac reads local records and
does not contact any provider or request another phone fix. Each source has its
own consent, expiry and deletion rules. The latest registered Polar profile
remains outside historical queries.

Forecast and walking/terrain history each start off. With a separate history grant,
the Mac encrypts newly acquired evidence for that source on this Mac. A forecast
can include a specified place and its reference, the rounded model point, model
values and the time each revision became available. Walking/terrain history can
include precise endpoints, destination provenance, route geometry, steps and model
elevations. These records can reveal places you asked about. A walking plan does
not establish that you took the route. A forecast does not establish what weather
occurred. When your Weather choice includes nearby rain, a NOAA lookup can add an encrypted local
summary of estimated rain within 20 km of the selected place. Each summary
keeps its observation window, public edition and first local availability for
that place. History queries do not contact either weather provider.

The initial retention period is seven days. Changes to seven days, one month, six
months or one year set deadlines for newly admitted records only. Stopping a
source's history blocks subsequent recording and access while existing records age
out. Deleting that source's history also discards its encryption key. A restored
copy of the evidence file alone cannot recover the data. A full backup including
both the evidence and earlier key material on the same Mac may retain it. Changing
a live sharing setting stops the corresponding live acquisition. You can still
read previously retained evidence while its separate history permission is on.

## Photos

Camera and photo-library access occurs only when you tap the corresponding button in the phone composer. The Even SDK currently selects one image at a time; you can add up to four to a draft. Dot Link re-encodes the pixels as JPEG, with a maximum edge of 2,048 pixels and a limit of 512 KiB per photo. Original file names, device paths and EXIF metadata (including GPS) are not forwarded. Photos may still visibly contain private information.

Draft photos upload to your paired Mac when you tap **Send**, or when voice transcription completes with automatic speech sending enabled. Selecting or capturing a photo alone does not upload it. The Mac sends a text notification to your existing Dot; image bodies are available through the authenticated pending-message tool. Photo bodies are not included in webhook notifications, device history, status responses or timing logs. No separate image-analysis provider is used.

Draft photos remain in page memory, not Dot Link browser storage. Stopping or disconnecting clears them; reopening does not restore them. The Mac stores accepted photos in owner-only local files referenced by its conversation state until Dot replies, 24 hours have elapsed since sending, or the conversation is evicted from the latest 100 messages. Expired photos are marked unavailable; resend them if needed. The running relay cleans them up automatically, or on restart if it was stopped. Pending photos are limited to 64 MiB in total; a full queue rejects new photos until capacity is freed. After a reply, the retained conversation includes the photo count and digests for retry detection, not the photo bodies. This does not remove copies already received by Dot or included in system backups.

With Even 0.4.13 (also available in 0.4.12 Beta) and Mac 0.5.15, a message confirmed as unsent leaves Dot's pending list and the Mac discards its stored photos. Older companions retain pending pickup. The paired device can still see the failed attempt in its conversation history.

## What is stored

**On the Mac:** With Whisper, recordings and transcription output are temporary working files, removed on normal completion or processing errors. Automatic cleanup after power loss or forced termination is not implemented. Up to 100 conversations, 100 notifications and 1,000 outbound delivery records are stored, including proactive messages and explicitly linked answers/follow-ups. Linked records retain a question identifier; the first answer is also stored with the question. Proactive messages (including location announcements) rotate in acceptance order: each new message beyond 1,000 replaces the oldest stored message. Identical retries of retained IDs do not add a message or refresh its position; conflicting text or question references for a retained ID are rejected. Once a record is removed, its ID and text are no longer available for duplicate or conflict checks, so that ID can be accepted again as a new message. These histories are not automatically deleted by age. Mac history and Dot's own memory and history are separate.

External STT paths send audio and receive transcription in memory without creating recording files. The provider choice is stored in local Mac settings; each service API key is stored in macOS Keychain. You can save, replace and delete it in Speech input. Keychain permission dialogs are never shown during transcription. If access fails, you are directed to explicitly allow access in settings. App updates may require permission again.

The Mac also stores connection and tunnel settings, OpenAI tunnel credentials, relay authentication keys, and event delivery destinations and secrets. These are local files; files containing secrets are given owner-only read/write permissions. They are not all hashed or stored in Keychain. The all-notification sharing choice, paused state, language and update preferences are stored as Mac app settings. A local notification-sharing lease contains a random sharing identifier, enabled state and refresh time, but no notification content. The relay stores the sharing choice, its recipient binding and any explicit reception stop. Older installations may retain the earlier bounded activation record and up to 16 notification registration outcomes with timestamps, lifetimes and fixed reason codes. These records do not add an offline notification archive or change the 100-notification retention limit.

**On the Even side:** WebView storage and the Even SDK's app storage retain the relay address, session credential, expiry, app origin and update-recovery credential. The optional voice-activation choice, custom wake name, hold-to-record disablement and read-aloud choice are saved. Changing the name does not enable the microphone. Language and display preferences are also saved: idle time, wake gesture, head-raise enablement, angle and calibrated forward angle. Disconnecting retains a separate pending-revocation record containing the old relay address, credentials and expiry until acknowledgment or expiry. It is used only to remove access, never to restore a session, and survives a new pairing. Old origin-local caches can remain until revisited or cleared. Dot Link does not itself implement Keychain storage for these records.

An uncertain outgoing message has a saved ID and SHA-256 content digest (text and any attached photos) for duplicate prevention. This record does not contain the message text. Short-text hashes may be guessable and are not treated as anonymous data.

**Pairing expiry:** Codes last two minutes and can be used once. Sessions last at most 90 days; recovery does not extend the original expiry. Mac pairing records retain hashes of session and recovery credentials, origins and expiry times, without the original tokens. To prevent old app instances from taking over a reopened connection, Mac recovery records also store the current runtime ID, origin, ownership generation and a random nonce. These values do not grant access without the recovery credential. Individual revocation atomically marks the registration inactive; hashed revocation receipts remain until expiry and subsequent pruning so retries cannot restore access. The recovery credential can revoke only its own registration from a packaged app, without recovering a data session. This describes pairing records, not the separate tunnel and other credentials listed above.

## Diagnostics and external services

The Mac keeps its latest 32 delivery decisions in an owner-only local file. Entries expire after 48 hours while the relay runs and on its next start. Each records the dispatch time, chosen destination, reason, availability source, age of the last answer when known, wait duration and number of repeated checks. With Even 0.4.11 and Mac 0.5.14 or later, it also records the glasses values behind that one answer. These are fixed codes for whether the reading succeeded, the case, charging, wearing and connection flags as reported or absent, and a battery range. It also counts device status events and measures times since the plugin opened. They describe that delivery only. Dot Link does not keep a continuous wearing, case or battery history. The relay can record when it received an update request, saw one end early, or next heard from the companion. Those times describe contact with the relay. App versions are included when known. Entries exclude message and notification content, locations, credentials, accessory serials and message IDs. A one-way pairing digest limits access to the relevant entries.

**Connection details** shows the five latest decisions for the current pairing over its existing authorized connection. An unassigned decision stays on the Mac. The phone keeps the last received view and its most recent observed interruption and recovery in memory for that session. It labels a previous view when a current update is unavailable. These detailed routing records stay on the Mac and paired companion.

During troubleshooting, your connected Dot can request a question's delivery status from the Mac. The lookup uses existing records for the active Dot connection from devices that are still authorized, limited to questions the Mac received in the past 30 minutes. If several questions match, the Mac can return up to three receipt times so you can identify the question. The result contains times and delivery states. When the Mac receives a successful response to a question’s event notification, it saves the response time with that question. Your connected Dot can read this time separately from the first recorded retrieval of the question. When the Mac commits the first reply to the glasses or reserves its delivery to the owner chat, it can keep a fingerprint linking that reply to the pairing's routing decision. Dot can read the time and fixed reason code of the matching decision while it is available. The fingerprint, detailed device readings, question and reply text, photos, message and device identifiers, and raw logs stay out of the result. Looking up a question does not mark it as read, resend it or extend its retention.

If the Mac app times out while checking for an existing installation, **Copy report code** copies one line to the clipboard when you click it. The line contains only the app version, build number and fixed timeout code. You choose whether to share it.

A failed Mac relay activation can save its last failed step, a known error code, available command exit/signal information and time in an owner-only local diagnostic file. It is replaced by a later failure and removed after activation completes without an error when file permissions allow. **Copy diagnostics** copies the current error details and app version/build, excluding credentials, hostnames, paths, command output and conversations. Neither the file nor the copied text is uploaded automatically.

Timing logs contain processing IDs, stages, timestamps and durations. Notification diagnostics store permission and monitoring states, the sharing setting, legacy selected app names, counts, synthetic test notification bodies, and detection and forwarding results. Ordinary notification strings are handled in memory for classification and deduplication; their bodies are not stored in the notification diagnostic file or delivery ledger. The ledger stores up to 4,096 notification-identifier hashes, delivery IDs, timestamps, stages and attempt counts. At that limit the Mac replaces older records, protecting recent items, visible notifications and active sends, including pending retries. Older failed or unconfirmed records can be replaced without resending them. If it cannot safely replace a record, forwarding stops. Shared notification text is stored in the relay notification history and sent to Dot. These diagnostic files are not automatically sent to the developer. Review their contents before sharing them for support.

Dot Link has no app analytics or advertising SDK. The separate official website offers optional Google Analytics, described below. Initial speech-model downloads connect to Hugging Face; update feeds and signed archives come from GitHub. Those hosts receive ordinary connection information such as IP addresses. Dot Link does not attach conversations, recordings, pairing credentials or tunnel credentials to those download requests. Updates require no GitHub token, and Sparkle system-profile reporting is disabled. After a successful update and recovery, the Mac automatically removes obsolete app backups, retaining the latest verified rollback generation. Older accumulated generations are also cleaned up. Files needed by an active recovery are protected; incomplete cleanup is retried at a later app start or update. This housekeeping does not delete conversations, pairing, credentials, settings or speech models, and sends no data to a service. Manual-update progress saves only the target build number and start time in local Mac preferences so the status window can continue after restart. The marker is cleared after recovery or an installer error, or on a later launch if more than a day old.

Conversations sent to OpenAI, and information handled by the OS, Even and Tailscale, are also subject to those services' rules and settings. This document describes Dot Link's implementation; it does not guarantee storage or deletion behavior inside external services.

When Soniox is selected, its [data handling policy](https://soniox.com/docs/security-and-privacy) and your agreement apply. Dot Link cannot guarantee storage or deletion within Soniox.

The Microsoft endpoint is stored in local Mac settings. Review the official pricing and data handling links in Speech input and your agreement with the selected service. Dot Link does not guarantee provider-side retention or deletion.

## Disconnecting and deleting

A current paired companion can delete a conversation that the Mac can attribute to its owner. This removes the selected question, its first answer, linked follow-ups and photos no remaining message uses. A standalone message from Dot can be deleted individually. The Mac records identifiers without message text before cleaning up, so a delayed delivery or a retry with the old identifiers cannot put the conversation back. Notifications, other conversations and saved place designations have separate lifecycles. Older messages with no recorded owner remain available to browse. The individual delete control appears only where ownership can be verified. Copies already delivered to an external service and historical backups are managed separately.

- **“Revoke this device” on the Even side:** Immediately stops this device’s active connection and saves disconnect intent separately from ordinary pairing. While Dot Link is running, it retries Mac-side removal after network failures and again on reopening, without restoring the disconnected registration. A pending message distinguishes local stop from confirmed Mac removal. If native storage fails, the app reports that reopening may restore the connection; keep it open to retry or remove the connections on the Mac. It does not erase Mac conversation history or all Even-side language, display and duplicate-prevention records. Deletion through the Even SDK can also fail; Mac-side revocation is needed to reliably invalidate access.
- **Removing Even connections on the Mac:** Open **Even connection settings → Remove all Even connections…**. After confirmation, this invalidates all connections registered with this Mac's pairing codes, their recovery credentials, and unused codes. Location context from those connections is no longer usable. It works while the relay is paused or offline; each phone shows the change when it next reaches this Mac. Pair again with a new code to resume use. Saved-registration counts can include older registrations for the same phone and are not device counts. ChatGPT connection settings and conversation history are kept. The separate legacy development key is not a code-paired connection and is not rotated by this action. The maintenance command `node scripts/beta-pair.mjs revoke-all` uses the same revocation boundary.
- **Removing the Mac app:** Use “Uninstall Dot Link…” in the app. It stops the relay and notifications, removes login items, and moves the app, dedicated runtime, speech model, connection settings and conversation history to Trash. All service keys saved by Speech input are deleted from Keychain. If key deletion fails, removal does not proceed. There is no option to retain settings; using the app again requires setup. The older Mac 0.2.21 offered an option to retain settings and history.
- **Removal scope:** Files are moved to Trash, rather than immediately and permanently erased. Development installations remove known target files; custom files, previous backups and some older logs may remain. This does not erase device backups, Even-side storage, update credentials stored in Keychain by earlier development releases, or data held by external services. Mac display and notification preferences are removed after a backup is moved to Trash; if that backup fails, the completion dialog says the preferences were kept.

Stopping services alone does not delete history. Manage or delete information already sent to OpenAI or other services separately with those services.

If Quit cannot confirm that services stopped, the Mac app remains open and sharing
may continue. A missing app copy must be restored before retrying Quit. A helper
that never starts leaves notification forwarding in its previous state; a failed
stop after the helper starts leaves notification forwarding paused. See
[quit recovery](setup.md#pause-quit-and-uninstall). Closing or force-quitting the
window alone does not confirm that background sharing stopped.

## Location sharing

Location sharing starts off. When enabled in the Even app, the phone location, measurement time and accuracy (and speed/heading when available) are sent to your connected Mac. Your existing Dot can read the latest location and decide whether to offer useful information. Turning sharing off stops new location uploads and requests that the Mac clear its current location and block location-based announcements. If the stop cannot reach the Mac, that remote state is not cleared immediately: sharing expires 90 seconds after the last accepted relay update, and old measurements cannot be used as fresh location. Pending stop requests are saved and retried. A confirmed glasses-app exit also ends the live sharing session while retaining the saved choice for the next launch. Hiding the phone page alone does not stop sharing. You control the OS and Even app location permissions.

If your connected Dot is receiving conversation input but has not registered for context changes, enabling sharing sends one explicitly identified app-control request through that existing connection. It contains no coordinates and is not stored as a spoken message or answer in conversation history. The existing input list carries it with explicit app-action provenance so older connections can process it. If an older receiver attempts a control reply, the relay returns a non-delivery acknowledgement only after actual subscription; it does not store or display that reply. Dot registers the context subscription through its normal event mechanism; receipt of the request alone does not establish readiness. The Mac keeps only the latest activation identifier, hashed session/destination identity, creation time and bounded delivery-attempt state. Stopping sharing invalidates pending requests.

Saving an exact phone-coordinate trail requires a separate location-history opt-in. While sharing is active, the Mac uses up to 32 recent measurements spanning at most five minutes in memory to summarize movement and possible pauses or stays. Dot receives the summary with the current fix. These measurements are discarded when sharing stops, the pairing changes, or live data expire. The movement calculation reads and writes no saved location history. Short-lived decision context also remains in Mac memory. Preferences, subscriptions and revoked identifiers are saved. Optional history is described below. Dot's announcements enter ordinary conversation history and may contain place names. OpenAI's handling of locations read by Dot depends on your agreement and settings. Turning sharing off does not delete information already sent. Background operation, actual update intervals and battery impact depend on the device and OS.

While sharing has a fresh measurement and Dot has an active location subscription, the Mac automatically retrieves nearby geographic data from Overture Maps. Coordinates are available immediately; map references can arrive later, be incomplete, or be unavailable. Map proximity is not proof of a visit, road membership or safe passage. References include source attribution and are shared with Dot alongside the coordinates. No paid geocoding, places or search API is used by this component.

Requests go to `stac.overturemaps.org` and Overture’s Azure distribution at `overturemapswestus2.blob.core.windows.net`. Those hosts receive ordinary connection information, including the connecting IP address, and can infer requested areas from selected files and byte ranges. Dot Link sends no conversation, pairing credential or exact phone-fix payload to those hosts. Range selection is still location-dependent; these requests are not anonymous location processing.

Reusable public map bytes and normalized areas are stored in an owner-only cache on the Mac, limited to 256 MiB. Area cells are roughly two kilometres across with surrounding margins. Cache contents and last-use days can reveal approximate past areas even though filenames are hashed; hashes are not location anonymization. Use times are rounded to whole days. Entries unused for 30 days are removed, and older entries may be evicted sooner to meet capacity. Cleanup runs at relay startup and every six hours while it runs, including when sharing is off; if the relay is stopped, cleanup resumes on the next launch. Normalized areas refresh after seven days independently of their use age.

Stopping sharing, losing a fresh measurement, ending Dot’s subscription, revoking pairing or stopping the relay cancels acquisition and clears live geographic context. Already cached map files remain until expiry or capacity eviction. Uninstalling Dot Link moves this cache to Trash with the other app data, including for supported development installations. Stopping sharing does not delete that cache, backups or information already read by Dot.

## History settings

With Mac 0.5.0 and an Even companion that includes **Sharing settings → History**,
the paired owner can choose what the Mac saves for their connected Dot to read
through OpenAI. Each source needs its own recording choice. The phone restores those
choices from the selected Mac when it reconnects. Existing seven-day location
and health sharing retain their original scope and deadlines.

| Source | Information available for selected historical periods |
| --- | --- |
| Phone locations and nearby places | Precise fixes, available motion and phone clock evidence, plus nearby map references and their attribution. A reference near a phone fix does not establish a visit. |
| Polar health observations | Shared sleep, activity, heart rate, recovery and exercise data with their original units and source-time uncertainty. The latest registered profile stays outside historical queries. |
| Weather forecasts | Rounded model coordinates, a requested place and its reference, forecast fields and revisions. Each forecast has an issue time, a local retrieval time and a period it forecasts. |
| Planned walks and model terrain | Requested endpoints and destination references, route geometry and steps, and modeled elevations. These can reveal places considered for a walk. |

The common period applies to newly recorded evidence. Choose seven days, one
calendar month, six calendar months or one calendar year. Phone fixes expire
from measurement time. Polar records expire from the earlier of the source-time
boundary and first receipt. A forecast edition or plan expires from first local
retrieval. Stopping an archive blocks recording and historical access. Saved
records continue to age until expiry or deletion. Deleting a source cannot
retract information already delivered to Dot, provider logs or external
backups. [History controls, including Polar observation and profile deletion](setup.md#looking-back-with-dot).

## Recent places

**Remember recent places** is a separate choice under Location sharing, off by
default. It requires compatible Mac and Even versions. Enabling current-location
sharing does not enable history. When both are enabled, accepted phone measurements
are saved on the selected Mac: exact coordinates, measurement/receipt times,
accuracy, available speed/heading, timezone/UTC offset and recording-session
boundaries. Existing geographic references may be attached; history does not
start additional map requests. A separate history grant controls walking and terrain results.

The original seven-day, owner-only SQLite database is in the Mac runtime's `location-history`
directory (directory mode 0700, file mode 0600). It is not separately encrypted by
Dot Link. It retains at most 168 hours and 50,000 observations, evicting the oldest
when full; the database has a 256 MiB page limit. Expiry runs at startup, on access
and every minute while the relay runs. When stopped, cleanup resumes on launch.
App updates retain this data outside the bundle. Filesystem/device backups may
retain older copies; local deletion cannot erase those backups.

In the History panel, separately enabling phone location history
also protects newly saved fixes and attached references with a source-specific
encryption key on this Mac. Recent records may have a copy in the original
seven-day database under its existing limits. The protected archive’s keyed
indexes can reveal repeated time groups, file size and record counts. A full
backup of both the authority and evidence on the same Mac can restore records
that were subsequently deleted.

Your existing Dot can read bounded historical evidence through the normal
connection when history is enabled. Candidate stays and nearby road references
are uncertain evidence, not proof of visits or a continuous route. Turning
**Share my location** off stops new collection but leaves separately enabled
historical reads available. Turning **Remember recent places** off stops collection
and historical access; saved observations remain until expiry. **Delete history**
removes the stored observations and disables history. After deletion, another
paired phone can enable history with new consent; it inherits no observations.
A failed or offline control
shows an error rather than claiming the Mac has stopped. Reconnecting another Mac
does not inherit consent. Revoking the owning phone's pairing invalidates access
immediately and removes this history during the next maintenance/access pass
after confirmed revocation, pairing removal or expiry. A temporary authorization
lookup failure blocks access without deleting retained history.

Both unprompted suggestions and question-linked G2 replies that use this history
recheck short-lived access receipts, deletion and expiry before storage.
Deleting local history cannot retract information or conversations already sent
to Dot/OpenAI. Those services' retention and memory controls remain separate.
Uninstalling moves the runtime, including this database, to Trash.

Fictional movement controls are not included in the application. Upgrading from
the earlier Beta removes its separate test data while preserving real history
and the existing history consent.

## Walking and terrain

**Walking and terrain information** is a separate opt-in under Location sharing,
off by default, including after upgrading old settings. It is saved for the chosen
Mac. Location sharing alone never starts these queries. Your existing Dot can
request evidence when a conversation needs it, using a fresh location context and,
for a route, a known destination with provenance. No public-transport service is
queried and no user account, API key or paid fallback is required.

Your Mac sends exact origin/destination coordinates to FOSSGIS OSRM over HTTPS.
FOSSGIS states that route requests are logged; Dot Link does not control that log
retention. Terrain requests go to AWS S3's public Mapzen Terrain Tiles dataset and
reveal the requested area. Both hosts receive ordinary connection information,
including the connecting IP address. No conversation text, destination label,
pairing credential or Dot credential is sent to these providers.

Dot receives the requested evidence and its uncertainty through the existing
connection: route candidates, model times/distances, endpoint gaps, optional
terrain heights, ascent/descent and sampled steep sections. These are not verified
access, closures, building/bridge height, accessibility or personalized effort.
Ferry segments can appear in the walking graph, but ferry operation and schedules
are unknown. Missing data never proves there is no path or that terrain is flat.

One request runs at a time, with no queue. Identical calls can share a request or a
memory-only result for at most 30 seconds, bounded further by the original
location's freshness. Requests have a 40-second overall limit and provider limits.
Terrain rasters remain bounded in memory and are discarded at the end of the
request. Dot Link keeps queries and destinations out of logs. With walking/terrain
history on, the Mac encrypts the returned plan and model-terrain evidence for the
chosen period. Raw terrain rasters are discarded. An answer Dot sends may also
enter ordinary conversation history, and Dot's own data handling is separate.

Turning this option off rotates/revokes the location-sharing session and cancels
pending work on the Mac when the stop arrives. Turning location sharing off,
unpairing, app exit, loss of freshness, lease expiry or movement beyond 100 m also
prevents old-context results from being used. If the Mac is unreachable, the stop
is queued; already-received context can remain usable until the 90-second lease
or measurement expires. No stop can retract requests already received by a provider
or information already received by Dot. Preferences remain saved for the same Mac;
connecting another Mac does not inherit the opt-in.

Walking data: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
[ODbL](https://opendatacommons.org/licenses/odbl/), via
[FOSSGIS OSRM](https://routing.openstreetmap.de/about.html).
[Fix the map](https://www.openstreetmap.org/fixthemap).
Terrain: Mapzen Terrain Tiles; [full source notices](terrain-attribution.md).
Support: [yusuke.ito@tripsurf.app](mailto:yusuke.ito@tripsurf.app).

## Official website analytics

The [official website](https://yusukeit0.github.io/dot-link/) and its language versions offer optional Google Analytics 4 to understand visits and improve the introduction and installation links. This measures the website only. It does not add analytics to the Mac app, Even app, installer, conversations or relay.

**Your choice:** Google Analytics is off until you select **Allow analytics**. Rejecting or leaving the choice unanswered does not affect reading the site, watching its video or following installation links. Before consent, the website does not load Google's analytics script or send analytics events, including cookieless analytics pings. Actions taken before consent are not replayed later. Open **Analytics settings** in the footer to change your choice. Selecting **Reject analytics** stops future collection and removes this site's accessible analytics cookies; the page reloads if the Google tag was already loaded. It does not erase data previously received by Google.

**What is sent:** After consent, Google receives page views, visits and engagement, the page language, clicks on installation and other primary action links, language changes, and video start/end events. The site supplies fixed action/video identifiers and page language rather than conversation content or form input. An installation-link click means someone opened Even Hub, not that an app was installed. A video-end event means playback reached the end after a measured start, not proof that every second was watched.

The page URL sent by our configuration excludes its query string and fragment. Referral URLs are reduced to the referring origin, except for known official LP paths. Four public campaign labels (`utm_source`, `utm_medium`, `utm_campaign`, `utm_content`) are accepted only as short lowercase letters/digits/underscore/hyphen values. Do not put personal information or secrets in campaign links. Google's tag also receives ordinary connection and browser/device information, including the IP address used to connect. Google states that GA4 uses IP addresses to derive approximate location and does not log or store individual IP addresses. These statistics and cookie identifiers are not described as fully anonymous.

**Storage:** The site stores your allow/reject choice and its expiry in browser local storage for 180 days, shared across these language pages. If that choice cannot be saved, analytics stays off. After consent, GA4 uses first-party cookies with the `dotlink` prefix, scoped to `/dot-link/`, with a configured maximum lifetime of 180 days and no extension on each visit. Browsers may expire them sooner. Clearing site data removes your choice and cookies. GA4 is configured for 14-month user/event data retention; this setting does not determine retention of Google's standard aggregated reports or backups. See [Google's data-retention explanation](https://support.google.com/analytics/answer/7667196).

**Internal visits:** Analytics settings can mark a browser as internal using a local true/false preference, without an IP-based rule or a personal identifier. With analytics consent, that browser's events carry `traffic_type=internal` for exclusion by the property's internal-traffic filter. This preference applies only to that browser/profile, persists until changed or site data is cleared, and must be set separately on another device. Denied consent still prevents sending, even for internal visits.

Google signals, advertising personalization and user-provided-data collection are not enabled for this measurement, and no advertising accounts are linked. Search Console is linked for analysis of search discovery; this does not add another visitor-side tag. Google processes the analytics data under its applicable terms and policies. See [how Google uses information from partner sites](https://policies.google.com/technologies/partner-sites), [Google's privacy policy](https://policies.google.com/privacy), and [GA4's IP-address handling](https://support.google.com/analytics/answer/12017362). GitHub Pages also receives ordinary hosting requests regardless of the analytics choice.

## Contact

For non-sensitive reports, use [GitHub Issues](https://github.com/YusukeIt0/dot-link/issues) or [email support](mailto:yusuke.ito@tripsurf.app). Do not attach credentials, pairing codes, recordings, conversations or unreviewed diagnostic files.

## Weather context

**Weather context** is independently off by default. Enabling it on the selected
Mac requires reading and accepting the [MET Norway service terms](https://api.met.no/doc/TermsOfService).
Existing location, walking/terrain and history consent never enables it. The Mac
sends coordinates rounded to 0.01 degrees to `api.met.no`, plus an identifying
app/version/project User-Agent; the service also sees the outgoing IP address.
It receives no phone identifier, conversation, name or location history. Rounded
coordinates can still be sensitive and are not anonymous.

Dot may request a forecast at a fresh shared current location, an explicitly
requested place with coordinate provenance, or a selected phone measurement
from your retained location history. For the last option, the Mac rechecks
your history and weather permissions before and after the lookup and when
Dot uses its answer. Only the rounded point is needed for MET. The precise
measurement stays under location history retention and deletion controls,
with no copy in Weather History. Reading location history by itself makes
no weather request. Specified-place requests do not change or establish
current location. With a valid location subscription, fresh location and weather
consent, changes in the MET forecast can enrich the existing location event.
Dot decides whether to speak. Geography downloads never block weather acquisition.

With Even 0.4.1 and Mac 0.5.0, turning on **Weather context** authorizes MET
Norway forecasts and nearby NOAA Enterprise Rain Rate estimates together. If
the Mac already has permission for forecasts only, it continues to use only MET.
Once the updated companion confirms that setting with the paired Mac while the
app is in the foreground, it asks whether to include nearby rain or keep forecasts
only. Only choosing to include nearby rain authorizes the Mac to fetch NOAA
files. Once shown, the prompt is remembered for the same pairing and terms on
this companion installation. If you keep forecasts only or leave the prompt,
you can include nearby rain later in **Sharing settings → Weather context**.
Your Mac keeps forecast sharing active and records the additional permission
only when you choose to share nearby rain. Existing combined permissions and
Weather-off settings carry over.

When Dot requests weather and your permission includes nearby rain, the Mac can
download a global frame from the NOAA-managed Amazon S3 bucket. S3
receives the Mac's IP, User-Agent and the public UTC listing or file path. Requests
contain no user coordinates, place names, device identifiers or conversation.
The Mac summarizes cells locally around the selected rounded position. The disk
cache keeps up to three global files (8 MiB each) plus one temporary file. A
rolling 64 MiB daily transfer budget limits traffic across restarts. Up to eight
regional summaries remain in relay memory while Weather sharing permits use.
Stopping Weather cancels outstanding acquisition and clears those local summaries.
The public global files may remain for bounded reuse; expired frames cannot be
used as recent evidence. Weather history uses its own encryption, lifetime and
deletion controls. Later access cannot fill a gap in what was known at an earlier
cutoff. [NOAA source and attribution](https://registry.opendata.aws/noaa-ghe/).

The private Mac cache holds at most 16 coarse-position forecasts, which expire
after 24 hours and are removed at access/startup and hourly while active. Physical
cleanup can therefore lag expiry until the next maintenance pass or startup. Up
to 64 hashed query keys with retry timestamps remain until their service-specified
cooldown ends, potentially longer than 24 hours after extended backoff. Hashes of
coarse positions can be guessed and are not location anonymization. No raw phone
fixes, place labels or references enter this cache. The same query waits at least
three hours between attempts (including failures), and all queries share a
one-minute minimum; response expiry/backoff can extend these intervals. Cache
corruption resets it with a persisted 24-hour recovery pause. Off stops use and
cancels pending requests after the Mac receives the change; the bounded cache
remains until expiry to preserve service limits. Separately enabling forecast
history keeps the model values, selected place and revision times described above.
It does not increase the frequency of forecast requests.

Consent is retained only on the selected Mac for its paired owner. Revocation
invalidates access and late results; a restart requires fresh phone location for
current weather. Stopping location sharing or losing its fresh lease prevents
current-location weather, while explicitly requested places can still use the
separate weather permission. An unconfirmed change is shown as failed; reconnect
and check the setting. Stops cannot retract requests already received by the
service, or data already read by Dot. Weather-based answers may enter ordinary
conversation history. Dot's data handling is separate.

Based on [MET Norway](https://api.met.no/) data under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), normalized and subset by
Dot Link. Source credit, valid/update/retrieval times and limitations accompany
results. The companion includes [weather source and privacy details](../public/weather-sources.html).

## Saved place designations

Saving is optional. A suggestion and its current-turn evidence live for at most five minutes. A live paired conversation can register, correct or forget the particular relationship the owner specified. The Mac checks the authenticated input, current recipient, original versions and source grants behind the conversation. For an answer to an offer it also checks the displayed question, the exact next input and that no other owner turn intervened. Each displayed question binds one proposed change across places and Home. When one paired instruction explicitly assigns several targets, the Mac checks a separate verbatim passage for each purpose and selected target. It keeps these checks in memory for the live exchange and returns which passages resulted in confirmed changes. For a follow-up about one unresolved room, the candidate device identities and the exact question stay in memory for that exchange. Saving requires the next paired reply to identify one of the offered devices while its original source is still available. Dot interprets the full conversation, including which assignments the person intends to keep. A prefilled action is available when the identified participant needs to choose explicitly. A host chat message alone cannot authorize a durable change. The Mac uses a source-specific AES-GCM snapshot and a separate encrypted authority with a Secure Enclave-wrapped key. The first confirmed save creates the key. The snapshot contains owner-confirmed labels, descriptions, the purpose, confirmation time and version, and the point or source reference needed to resolve it. A plan-dependent reference and its labels are additionally sealed under the original mobility grant. No Polar or home device identity is copied into the place store.

Independent designations have no periodic renewal. Source-dependent ones require the original owner's current grant and valid, unexpired evidence. A correction or deletion retires the affected version before old encrypted files are collected. Startup and maintenance retry interrupted cleanup. Restoring an old snapshot alone cannot restore its key or revive a forgotten association. A backup that restores both the earlier authoritative key state and the corresponding data on the same Mac is a separate recovery boundary. Confirmed pairing removal clears the previous owner's saved places. Temporary failure to check pairing or unlock an archive blocks use.

A previously delivered reply remains readable in the paired owner's local conversation history. A reply whose relationship has been withdrawn remains available for manual browsing. The companion suppresses new alerts and read-aloud for it. Existing stored replies with unknown source permissions are also shown as history when upgrading. Reading a transcript does not send a new question, recreate a relationship or authorize its use in a new answer. Registering a forgotten designation again requires a new owner request and confirmation. An independent suggestion remains valid only while its own question and evidence are current. Each source continues to use its existing sharing control. Local deletion cannot withdraw content already delivered to the external Dot or control the host's memory.

## Implementation baseline

| Source reviewed | Review date | What it covers |
| --- | --- | --- |
| Mac 0.4.14, Even 0.3.29 | October 24, 2026 | Baseline |
| Mac 0.4.18, Even 0.3.39 | October 25, 2026 | Photo attachments |
| Mac 0.4.23, Even 0.3.42 | October 27, 2026 | Geographic reference enrichment |
| Mac 0.4.24, Even 0.3.47 | October 28, 2026 | Conversation ordering, linked-record storage, URL presentation and read-aloud handling |
| Mac 0.4.25 | October 28, 2026 | The speech-presence check before transcription |
| Mac 0.4.26 | October 28, 2026 | Automatic update-backup retention |
| Mac 0.4.27, Even 0.3.51 | October 30, 2026 | Walking/terrain opt-in |
| Mac 0.4.30, Even 0.3.53 | November 2, 2026 | Optional recent-location history |
| Mac 0.4.34, Even 0.3.57 | November 10, 2026 | Optional weather context and sharing-based context reception |
| Mac 0.4.35 | November 10, 2026 | Sharing-based Mac notification reception and stop controls |
| Mac 0.4.40, Even 0.3.63 | November 15, 2026 | Optional Polar health context and combined guarded responses |
| Mac 0.5.0 | November 21, 2026 | Conversation and Polar sharing recovery after restart, selective local history and optional NOAA satellite rain estimates |
| Even 0.4.0 | — | Controls for setting retention, deleting history by source and opting in to NOAA estimates |
| Even 0.4.1 | — | Offers existing forecast users a one-time choice about nearby rain during ordinary use |
| Even 0.4.2 | — | Clarifies temporary Polar update failures and shows long messages with links faster; adds no data collection, storage or permissions |
| Mac 0.5.1 | November 21, 2026 | Stops Polar health access as soon as a local reset starts; adds no new data collection, storage or permissions |

Implementation and device observations are tracked in the associated development records. This baseline describes implementation, not Even Hub publication status. Location sharing requires compatible versions on both devices; legacy-version differences are noted in the sections above.

With Mac 0.6.0 and Even 0.5.3, the paired owner can choose to save a place or the intended use of a Home device and can delete an individual conversation from the Mac. Each source keeps its sharing controls. Local changes leave information already sent to Dot subject to the host’s retention settings.
