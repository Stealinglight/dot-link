# Tool response reasons

## Response mutation contract

This contract covers `reply_to_g2`, `send_message_to_g2`,
`announce_notification_to_g2` and `set_notification_disposition`. Implementation
is tracked under #198, with integration and delivery tracked by #197. The separate
[`respond_to_location` contract](#location-response-contract) is documented below.

Expected rejections use JSON-RPC `error.code: -32602` and a fixed
`error.data.reason`. Unexpected failures use `-32603` with `internal_error`.
Messages are fixed English protocol guidance, not localized application UI.
Success payloads and identical-retry behavior remain unchanged. An unknown
record is not necessarily expired; a reason identifies the observed condition,
not an inferred root cause.

| Operation | Reason | Meaning and next action |
| --- | --- | --- |
| Reply | `utterance_unknown` | The utterance is unavailable. Re-read pending utterances; do not substitute a proactive message for this reply. |
| Reply | `reply_conflict` | A different reply already exists. Do not overwrite it; identical retries remain allowed. |
| Outbound message | `message_id_conflict` | A retained ID already has different text or a different question reference. Do not change the ID merely to bypass this conflict. |
| Notification announcement or disposition | `notification_unknown` | The notification is unavailable. Re-read pending notifications; do not invent a replacement ID. |
| Notification announcement | `notification_silent` | The notification was marked silent. Do not bypass that decision by sending a proactive message. |
| Notification announcement | `announcement_conflict` | A different announcement already exists. Do not overwrite it; identical retries remain allowed. |
| Notification disposition | `notification_already_announced` | An announcement already exists. It cannot be changed to later or silent. |
| All four | `invalid_arguments` | Correct the arguments for this operation using its schema. |
| All four | `internal_error` | An unexpected failure occurred. The outcome is not confirmed; do not change identifiers or content to force a retry. |

## Question-linked answers and follow-ups

For a question response, `send_message_to_g2` accepts its explicit `utterance_id` together with the existing `message_id` and `text`. Include the question reference on both the first answer and each follow-up. The first delivery to an unanswered question is atomically stored as its reply, with its outbound ID retained for retry protection; it does not create a duplicate standalone page. Later deliveries appear as standalone follow-ups. `reply_to_g2` remains compatible for the first answer and rejects replacement text.

Independent proactive messages omit the question reference and do not consume pending questions. Unknown references are rejected with `utterance_unknown`, rather than guessing from the latest question. Retried retained IDs must match both text and reference, even after the question leaves the 100-conversation history. New linked deliveries to an evicted question are rejected. The 1,000-record outbound retention bound is unchanged; after an ID is evicted, identical-retry protection for that ID ends. Old unlinked history is not re-associated. Tool descriptions guide the connected AI to supply the reference; they cannot infer a missing association from message contents.

Location-based question answers use the [location response contract](#location-response-contract) below.

## Location response contract

`respond_to_location` accepts a UUID `context_id`, a `silent` or `announce`
disposition, and optional `text` and UUID `utterance_id`. Announcements require
text trimmed to 1–2,000 characters. Silent decisions omit both text and the
question reference. Extra keys and null values are invalid.

For a location-based answer, include the originating question's `utterance_id`
on the first answer and each follow-up. First answers are stored atomically
with their question; later answers remain follow-up pages. Independent location
announcements omit the question reference. The stored answer retains its sharing
identity and expiry so the phone can suppress display and speech after sharing
stops or the measurement expires.

### Decision and answer identity

A context has one proactive decision (silent or an independent announcement).
Each `(context_id, utterance_id)` pair has its own answer. A proactive silent
decision does not consume a question's answer, and two distinct questions can
each receive an answer using the same still-valid context, in either queue order.
An answer does not acknowledge or cancel a pending proactive context event.

Proactive outbound messages retain `context_id` as their UUID. Linked answers use
a deterministic UUIDv8: the first 16 bytes of SHA-256 over the UTF-8 JSON array
`["dot-link:location-answer:v1", context_id, utterance_id]`, with UUID version 8
and RFC variant bits set. The outcome store and outbound bridge use the same ID.
Text and disposition are checked content, never inputs used to obtain a new ID.
No new caller-supplied identifier is required.

Retry an operation with the same context, question reference, disposition and
trimmed text. Changing or dropping the question reference selects a different
operation; it does not revise the original answer and must not be used to bypass
a rejection. A genuine follow-up uses a new, actually returned context and keeps
the original question reference; do not fabricate context IDs. Re-reading
unchanged context does not create another answer slot for the same question.

The in-memory outcome store retains the latest 30 accepted operations; identical
retained retries do not refresh their order. The bridge independently retains the
latest 1,000 outbound IDs, including linked first replies. If an outcome was
evicted, a new attempt must still pass context validation and the bridge's retained
ID/content check. Neither store promises unlimited retry retention. Recent
announcements remain the last five accepted outputs in the outcome store, including
question answers, so the AI can avoid repeating information; silent decisions
do not appear there.

This is the complete location-response reason list. Expected rejections use
JSON-RPC `-32602`; unexpected failures use `-32603` and `internal_error`. Messages
are fixed English protocol guidance for the connected AI, not localized UI.
The vocabulary is owned by `server/location-response-error.ts`; validation and
bridge-error translation are owned by `server/location.ts`, with the safe RPC
envelope in `server/http.ts`.

| Reason | Condition and next action |
| --- | --- |
| `invalid_arguments` | Arguments fail the schema, or a silent decision includes `utterance_id`. Use UUID identifiers and a valid disposition; omit both `text` and `utterance_id` for silent. An announcement requires text trimmed to 1–2,000 characters. Empty/whitespace-only, null, wrongly typed or excessive text and extra keys fail the schema. |
| `text_not_allowed_for_silent` | A silent decision includes otherwise valid non-empty text. Omit text (and any question reference). Invalid text is rejected by schema validation first. |
| `text_required_for_announcement` | An announcement omits text. Supply non-empty text; invalid supplied text instead produces `invalid_arguments`. |
| `utterance_unknown` | The referenced question is unavailable to the relay. Re-read pending utterances. Do not drop the reference or substitute an independent announcement to bypass the rejection. |
| `sharing_inactive` | Sharing is stopped, its lease expired, or the pairing owner is no longer authorized. Wait until the user resumes sharing before reading context again. |
| `context_unknown` | The read context is unavailable or evicted, there is no latest measurement, or the sharing session changed before storage. Read a current context and reconsider the answer. |
| `context_expired` | The read measurement or latest measurement is stale. Read again when fresh data is available. |
| `moved_too_far` | The read and latest positions differ by more than 100 metres. Read again and reconsider. This does not distinguish movement from measurement noise. |
| `conflicting_decision` | The same proactive decision or the same `(context_id, utterance_id)` answer already has different disposition or trimmed text, or the relay rejects that operation's outbound ID as `message_id_conflict`. Retry only the original content and identifiers. A prior proactive decision does not block answering a distinct question with the same valid context. Do not change/drop identifiers to bypass a conflict. |
| `internal_error` | An unexpected execution or callback failure occurred. The outcome is unconfirmed; do not assume delivery or change identifiers/content to force a retry. Raw exception details are not returned. |

Schema validation precedes the semantic checks in the table. If several
conditions fail, one reason is returned; it does not reconstruct earlier failures
or establish an underlying cause. The sharing lease and measurement freshness
limits are 90 seconds, and the distance guard is 100 metres. Announcements
recheck consent, context identity, freshness and distance immediately before
bridge storage.

A retained identical decision returns its original result before context
revalidation; this acknowledges the earlier decision rather than sending again.
Retry identity includes disposition, trimmed text and question reference. The
bridge rejects an unknown question before consuming the decision and translates
`utterance_unknown` to the location reason of the same name. Its outbound ID
conflict becomes `conflicting_decision`; other unexpected callback errors become
`internal_error`. Failed bridge persistence does not consume the question or
location decision, so an identical retry can succeed after recovery.

Returning an error does not enable diagnostic collection, persistence or delivery
to a developer. Reasons and messages include no submitted text, coordinates,
context/question IDs, callback URLs, secrets or raw exceptions. Acknowledged
storage is not proof of physical display or speech.

## Walking and terrain read contract

`get_mobility_context` requires a previously read UUID `context_id`. Walking
(default true) requires destination latitude/longitude plus `source` of
`user_provided` or `verified_map_reference` and a trimmed 1–200 character reference.
Terrain defaults false. `walking:false, terrain:true` permits no destination.
At least one must be true. Unknown keys, nulls and invalid coordinates are rejected.

Expected failures use `-32602` with a fixed reason; unexpected failures use `-32603`
and `internal_error`, without raw provider errors or submitted values.

| Reason | Meaning and next action |
| --- | --- |
| `invalid_arguments` | Correct the schema; never guess destination coordinates. |
| `sharing_inactive`, `context_unknown`, `context_expired`, `moved_too_far` | The same location authority and limits described above apply. Use fresh context only when sharing is active. |
| `mobility_disabled` | External-source consent or the acquisition service is unavailable. Continue with available information, without repeated settings prompts. |
| `acquisition_cancelled` | The acquisition ended or reached its deadline. Continue with available information; do not automatically retry. A concurrent location invalidation may instead return its specific location reason. |
| `internal_error` | Unexpected execution failure; no result is confirmed. |

A busy admission returns a successful `status: busy` result with `retry_after_ms`
and `not_queried` source states. A finished acquisition carries independent source
states; unavailable walking never means no path exists. Terrain can be partial or
endpoint-only, with unknown totals preserved. The bounded memory reuse and source
queries are described in [walking and terrain evidence](mobility-context.md).
This read has no display, speech or conversation-storage side effect.

## Ownership

- `bridge-response-error.ts` owns conversation/proactive rejection vocabulary;
  `notification-response-error.ts` owns notification rejection vocabulary.
  Each feature validates its own arguments and throws a typed rejection at the
  point the condition is known. Never classify errors by matching their text.
- `tool-response.ts` owns only the safe rejection base type and conversion of a
  selected invocation into the existing result/error envelope. It does not
  know tool names, validation schemas, feature state, retry rules or telemetry.
- `http.ts` selects an enabled tool before invoking that adapter. Missing or
  invalid arguments reach the selected feature's argument check. Routing reasons
  are defined below. Metadata in the call envelope remains supported.
- Location validation and translation follow the separate [location response contract](#location-response-contract); downstream conversation errors do not escape unchanged.
- No catch-all classification of Zod errors: only an operation's own failed
  argument parse is `invalid_arguments`. An execution-time validation failure
  is an internal failure.

## Persistence and retries

Bridge replies/proactive messages commit replacement state after persistence.
For the two scoped notification mutations, also persist replacement state before
publishing it in memory. A failed write/rename must not create an in-memory
decision that makes the next identical retry falsely report a saved result.
Other notification operations are not refactored by this work.

An internal failure response does not promise rollback of every possible side
effect. Preserve existing idempotency and retention limits, and do not introduce
a universal retry loop. Acknowledged bridge storage is not physical display or
proof that the owner heard an announcement.

## Boundaries and acceptance

No new application-screen codes, asynchronous result events, diagnostic logs,
developer upload or consent controls are added. Responses work with Debug mode
off. Future diagnostics may consume approved reasons, but must not export raw
tool results or make normal operations depend on an uploader. Asynchronous event
delivery, microphone, transcription, display and connection failures need
separately scoped contracts.

Verify every scoped rejection through RPC and the HTTP envelope, unchanged
successful responses, identical/conflicting retries, and recovery after a failed
write/rename. Test unknown/disabled tools, internal validation exceptions,
location callback conflicts and the existing callback challenge contract.
Responses must not contain supplied text, identifiers, paths, URLs, secrets or
raw exception details. Record exact-build runtime acceptance separately from
fixtures and actual Dot-provider observations. Complete affected-component
formal distribution and normal update verification before closing this stage.

## App sharing controls

`get_pending_utterances` retains its legacy input envelope. An item with
`source: owner_sharing_control` represents the owner's app sharing action, not a
spoken utterance. Its compatibility `utterance_id` is not stored in conversation
history. The action is actionable only while present in the current input read.

While a new Mac notification awaits a read, `get_pending_utterances` may
include a separate `decision_factor` hint. It names the reader and required
event fields without returning content, IDs or credentials. It consumes no
speech slot. Only use it with the matching verified event. Reading the hint
does not count as reading a notification.

For a verified signal missing its extra fields, pass its opaque event ID as
`notification_id` to `get_pending_notifications`. A matching `app_control`
returns the arguments for a separate read. Never infer them from message text.
The reader returns the factor policy in `conversation_guidance` on success and
in the error data on rejection.

For sharing-control IDs only, `reply_to_g2` and linked `send_message_to_g2` suppress display
and history writes. They return `subscription_active: true` and
`delivered_to_g2: false` only when the requested registration actually exists.
The submitted confirmation text is neither stored nor delivered.

| Reason | Meaning and recovery |
| --- | --- |
| `sharing_activation_pending` | Registration is not active. Re-read the app action and establish the requested subscription; do not substitute a G2 confirmation. |
| `sharing_control_revoked` | The action's sharing session or input destination is no longer active. Do not act on it or retry it as a new message. |

## Read, subscription and routing contract (#203)

The four reads (`get_status`, `get_pending_utterances`,
`get_pending_notifications`, `get_location_context`) use `invalid_arguments`
for their own input validation and `internal_error` for unexpected execution
failures. Omitted arguments remain equivalent to `{}`. Empty queues, unavailable
location context and unsubscribed status remain successful results. Photo content
in pending utterances is preserved.

### Checking a recent question

Call `get_status` with `{"lookup":"recent_question"}` to add a `recent_question` result to the usual status. With no arguments or `{}`, the tool returns the usual status alone. The lookup considers questions received by the Mac in the last 30 minutes from still-authorized devices for the active conversation subscription.

| `match` | Result |
| --- | --- |
| `none` | No eligible question matches. The question may be outside the window or unavailable to this connection. |
| `ambiguous` | `candidate_times` contains up to three of the most recent Mac receipt times in UTC, newest first. Once the user identifies a time, repeat the lookup with that exact value in `received_at`. Questions with identical times remain ambiguous. |
| `one` | Check the Mac receipt time against the question the user means, even for a single candidate. If that time does not fit, the intended question remains unconfirmed on the Mac. |

| Observation | Meaning |
| --- | --- |
| `mac_received_at` | UTC time when the Mac recorded the question. |
| `event_delivery` | `accepted` means the callback endpoint acknowledged the event. `confirmed_not_sent` means the Mac established that it did not send the event. `unconfirmed` means delivery may have occurred. `unknown` means the retained record does not establish the event outcome. |
| `callback_acknowledged_at` | UTC time when the Mac received an HTTP 2xx response to this question’s event notification. The value is `null` when the question has no recorded acknowledgement time. Older questions can have `event_delivery: accepted` with a `null` time. |
| `dot_retrieved_at` | First recorded retrieval by Dot's pending-input tool, or `null`. Both automatic and manual retrieval can leave this observation. |
| `reply_destination`, `reply_stored_at` | A known destination is `g2` or `owner_chat`; otherwise `unknown`. The timestamp records storage for G2 when known and is `null` otherwise. |
| `reply_routing_reason`, `reply_routed_at` | The linked decision gives the reason and ISO 8601 UTC time when the Mac selected the first reply's destination. Compare this time with `mac_received_at` to distinguish dispatch from question receipt. If the decision is unavailable, the reason is `unknown` and the time is `null`. |
| `owner_chat_handoff` | `reserved` or `claimed` describes the handoff to the existing owner chat. A claim authorizes a send. `unknown` means there is no handoff observation. |
| `physical_display` | Always `unknown`. Storage on the Mac does not establish what appeared on the glasses. |

Looking up a question leaves its read state and delivery unchanged. Use the reported evidence when deciding whether any further check is needed. The callback acknowledgement alone cannot tell Dot whether the question automatically started an activity.

The reasons `outside_case`, `in_case`, `reported_available` and `reported_unavailable` describe the companion's availability assessment at dispatch time. A `deadline` means the Mac reached the end of its wait for a usable answer. The glasses' condition at that point remains unknown. Other recorded reasons are `no_unique_peer`, `relay_closed` and `reading_changed`. The lookup uses the decision linked to the first reply and never infers a reason from a nearby timestamp. Older replies can lack a link, and even a linked decision can fall outside the Mac's 32-entry or 48-hour limit.

### Event subscriptions

The event domains use these reasons for `events/subscribe` and `events/unsubscribe`.

| Reason | Meaning and next action |
| --- | --- |
| `invalid_arguments` | Correct the selected event's arguments/delivery envelope. |
| `callback_destination_rejected` | Supply a valid, allowed HTTPS callback URL. |
| `invalid_signing_secret` | Supply a valid webhook signing secret. |
| `subscription_conflict` | Another callback is active or reserved after Mac notification expiry. Keep the saved receiver during recovery. Unsubscribe it only for an intentional replacement. |
| `challenge_failed` | Callback verification failed; inspect the callback endpoint before retrying. This retains code `-32015` and message `CallbackEndpointError`. |
| `subscription_changed` | The subscription was removed or superseded during verification. Check current reception before trying again. |
| `subscription_expired` | The requested notification lifetime elapsed before the verified registration could be stored. Check current reception and request a fresh lifetime only if still needed. |
| `verification_busy` | Too many callback verifications are already running (code `-32016`). Nothing changed; retry the same subscription shortly. |
| `internal_error` | An unexpected failure occurred; the outcome is unconfirmed. |

The destination, secret, conflict and challenge reasons apply to subscription
creation/renewal. Unsubscription keeps its existing no-op success for an absent
or different URL. For Mac notification sharing, expiry alone does not allow
another callback to take over the same sharing choice. A conflicting callback
receives `subscription_conflict`. Preserve the saved receiver during recovery.
Only a verified registration or renewal grants a new notification deadline.
Omitted or null lifetimes receive 24 hours. Positive integer requests are
capped at 24 hours. Persist subscription replacement/removal before publishing the
new in-memory state; a failed write/rename leaves the previous state available
for an identical retry. This does not promise rollback of external verification
or subsequent delivery side effects.

Routing validates the name before selecting a feature. Missing/malformed names
use `invalid_arguments`; unknown names use `unknown_tool` or `unknown_event`;
recognized but disabled features use `tool_unavailable` or `event_unavailable`.
The latter names are not reported as unknown. Callers should refresh `tools/list`
or `events/list` and use an available operation. Envelope metadata remains
accepted. These routing reasons supersede the Stage 1 generic routing behavior.
Expected rejections use `-32602`; unexpected failures use `-32603`.

Feature-owned read/subscription validation throws fixed typed rejections.
The shared RPC adapter only converts results and safe rejections; the
subscription adapter alone preserves callback verification errors. Location
response handling remains separate so downstream conversation errors cannot
escape as location response reasons. HTTP authentication, JSON parsing,
unsupported RPC methods, asynchronous delivery results and device-screen errors
are outside this extension. No new UI strings or diagnostic collection is added.
The existing local `callback_host_rejected` warning retains its sanitized
hostname for setup troubleshooting; it never contains the full URL or secret
and is not included in the Dot error response.

## Optional weather

`get_weather_context` accepts either `{mode:"current"}` or `{mode:"specified",
place:{latitude,longitude,label,source,reference}}`. Specified-place provenance is
required and never establishes the owner's whereabouts. No MCP tool changes
weather consent. Like other tools, expected rejections use `error.data.reason`:

- `weather_disabled`: consent is absent, revoked, owned by a different device or
  changed during acquisition. Continue with available evidence.
- `location_unavailable`: current sharing is off, disconnected or stale.
- `location_changed`: the owner, subscription or coarse region changed during a
  request. Re-read fresh context if still needed; do not use the late result.
- Existing `sharing_inactive`, `context_unknown`, `context_expired` and
  `moved_too_far` reasons retain the live-location guards and recovery semantics.
- `invalid_arguments`: select one mode and include the specified-place provenance.

Source outages, missing forecasts and service limits ordinarily return evidence
marked unavailable/stale with limitations, rather than blocking conversation.
Current-location responses use `respond_to_location` and retain the pending
question's `utterance_id`. Specified-place answers use the ordinary conversation
path. See [weather context](weather-context.md).
