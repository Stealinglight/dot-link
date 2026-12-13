import Foundation

final class FixtureProtocol: URLProtocol {
    static let lock = NSLock()
    private static var recordedPosts: [[String: Any]] = []
    private static var failFirst = false
    private static var statusReply: Data?
    static func confirm(_ records: [[String: Any]], decision: String? = nil) {
        lock.lock(); defer { lock.unlock() }
        var reply: [String: Any] = ["notificationSubscribed": true, "notificationReception": "conversation",
            "notificationConversation": "confirmed", "notifications": records]
        reply["notificationLatestDecision"] = decision
        statusReply = try! JSONSerialization.data(withJSONObject: reply)
    }
    static var posts: [[String: Any]] {
        lock.lock(); defer { lock.unlock() }; return recordedPosts
    }
    static func failNextPost() {
        lock.lock(); defer { lock.unlock() }; failFirst = true
    }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "127.0.0.1" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var bytes = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let n = stream.read(&bytes, maxLength: bytes.count); if n <= 0 { break }; body.append(contentsOf: bytes.prefix(n)) }
        }
        let value = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
        Self.lock.lock(); let reply = Self.statusReply; Self.lock.unlock()
        let data: Data
        if request.url!.path == "/api/notifications" {
            Self.lock.lock(); Self.recordedPosts.append(value); let shouldFail = Self.failFirst; Self.failFirst = false; Self.lock.unlock()
            if shouldFail { client?.urlProtocol(self, didFailWithError: URLError(.timedOut)); return }
            data = try! JSONSerialization.data(withJSONObject: ["notification_id": value["id"]!, "status": "accepted"])
        } else if let reply {
            data = reply
        } else if Self.posts.isEmpty {
            data = try! JSONSerialization.data(withJSONObject: ["notificationSubscribed": false, "notificationReception": "conversation",
                "notificationActivation": "failed", "notificationSubscriptionExpired": true,
                "notificationConversation": "confirmed", "notifications": []])
        } else {
            // A previous relay can report readiness without a reception state.
            data = try! JSONSerialization.data(withJSONObject: ["notificationSubscribed": true, "notifications": []])
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type":"application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
@main enum NotificationForwarderTests {
static func main() throws {
var count = 0
func check(_ condition: @autoclosure () -> Bool, file: StaticString = #fileID, line: UInt = #line) { precondition(condition(), "Check \(count + 1) failed", file: file, line: line); count += 1 }
func wait(file: StaticString = #fileID, line: UInt = #line, _ condition: () -> Bool) {
    let until = Date().addingTimeInterval(3)
    while !condition() && Date() < until { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
    check(condition(), file: file, line: line)
}
func fixture(_ id: String, source: String = NotificationReader.lineBundleID) -> [NotificationExtraction] {
    NotificationReader.extract(.init(role: "AXGroup", subrole: "AXNotificationCenterBanner", identifier: id,
        stackingIdentifier: source,
        children: [.init(role: "AXStaticText", value: "Fixture sender"), .init(role: "AXStaticText", value: "same body")]))
}
let root = FileManager.default.temporaryDirectory.appendingPathComponent("dot-link-forwarder-\(UUID().uuidString)")
try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: root) }
try Data(String(repeating: "x", count: 64).utf8).write(to: root.appendingPathComponent("notification-key"))
let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [FixtureProtocol.self]
let session = URLSession(configuration: config)
defer { session.invalidateAndCancel() }
var allowed = true
var sharingTime = Date().timeIntervalSince1970
var onChange: () -> Void = {}
let forwarder = NotificationForwarder(runtime: root, session: session, retryDelay: 0.04, sharingNow: { sharingTime }, allowed: { allowed }, changed: { onChange() })
let sharingID = UUID().uuidString.lowercased()
forwarder.syncSharing(id: sharingID)
forwarder.refreshStatus()
wait { forwarder.statusAvailable }
check(forwarder.subscriptionReady == false && forwarder.reception?.state == "conversation")
check(forwarder.reception?.expired == true && forwarder.reception?.activation == "failed")
func status(_ reception: NotificationReception?, suspended: Bool = false, migrating: Bool = false,
            migrationRequested: Bool = false, paused: Bool = false, sharing: Bool = true,
            trusted: Bool = true, observing: Bool = true, ledgerHealthy: Bool = true) -> NotificationStatus {
    .resolve(suspended: suspended, migrating: migrating, migrationRequested: migrationRequested,
             paused: paused, sharing: sharing, trusted: trusted, observing: observing,
             ledgerHealthy: ledgerHealthy, reception: reception)
}
let confirmed = forwarder.reception
check(status(confirmed) == .latestConfirmed)
check(NotificationStatus.resolve(suspended:true, migrating:false, migrationRequested:false, paused:false,
    sharing:true, trusted:true, observing:false, ledgerHealthy:true, reception:confirmed, bridgeUnavailable:true) == .conversationUnavailable)
check(status(confirmed, sharing: false) == .sharingOff)
check(status(confirmed, paused: true) == .paused)
check(status(confirmed, trusted: false) == .permission)
check(status(confirmed, observing: false) == .waitingForObserver)
check(status(confirmed, ledgerHealthy: false) == .onHold)
let expired = NotificationReception(["notificationSubscribed": false, "notificationReception": "needs_attention",
                                     "notificationActivation": "failed", "notificationSubscriptionExpired": true])
check(status(expired) == .expiredFailed)
check(status(expired, trusted: false, observing: false) == .permission)
check(status(expired, trusted: true, observing: false) == .waitingForObserver)
check(status(expired, trusted: true, observing: true) == .expiredFailed)
check(status(expired, paused: true, trusted: false) == .paused)
check(status(expired, suspended: true, sharing: false) == .paused)
check(status(expired, sharing: false, trusted: false) == .sharingOff)
check(status(expired, migrating: true, trusted: false) == .migration)
check(status(expired, migrating: true, migrationRequested: true, trusted: false) == .permission)
check(status(expired, migrating: true, migrationRequested: true) == .migration)
check(status(nil) == .checking)
let ready = NotificationReception(["notificationSubscribed": true, "notificationReception": "ready"])
check(status(ready) == .ready)
check(status(ready, sharing: false) == .sharingOff)
check(status(ready, ledgerHealthy: false) == .onHold)
check(status(ready, paused: true) == .paused)
check(status(ready, trusted: false) == .permission)
check(status(NotificationReception(["notificationSubscribed": true, "notificationReception": "off"])) == .checking)
for subscribed in [true, false] {
    var upgrade: [String: Any] = ["notificationReception": "conversation", "notificationSubscribed": subscribed,
                                  "notificationUpgradeUnconfirmed": true, "notificationConversation": "available"]
    check(status(NotificationReception(upgrade)) == .upgradeWaiting)
    upgrade["notificationConversation"] = "unconfirmed"
    check(status(NotificationReception(upgrade)) == .upgradeUnconfirmed)
    check(status(NotificationReception(upgrade), paused: true) == .paused)
    check(status(NotificationReception(upgrade), sharing: false) == .sharingOff)
    check(status(NotificationReception(upgrade), trusted: false) == .permission)
    upgrade["notificationReception"] = "stopped"
    check(status(NotificationReception(upgrade)) == .stopped)
    upgrade["notificationReception"] = "recipient_mismatch"
    check(status(NotificationReception(upgrade)) == .recipientUnverified)
    upgrade["notificationRecipientChanged"] = true
    check(status(NotificationReception(upgrade)) == .recipientMismatch)
    upgrade["notificationReception"] = "unavailable"
    check(status(NotificationReception(upgrade)) == .conversationUnavailable)
}
func remote(_ state: String, expired: Bool = false, activation: String? = nil, conversation: String? = nil) -> NotificationStatus {
    var value: [String: Any] = ["notificationSubscribed": false, "notificationReception": state,
                                "notificationSubscriptionExpired": expired]
    value["notificationActivation"] = activation
    value["notificationConversation"] = conversation
    return status(NotificationReception(value))
}
check(remote("preparing") == .preparing)
check(remote("preparing", activation: "accepted") == .waitingForDot)
check(remote("preparing", expired: true) == .expired)
check(remote("preparing", expired: true, activation: "pending") == .expiredWaiting)
check(remote("preparing", expired: true, activation: "accepted") == .expiredWaiting)
check(remote("stopped", expired: true) == .stopped)
check(remote("needs_attention") == .failed)
check(remote("needs_attention", expired: true) == .expiredFailed)
check(remote("preparing", expired: true, activation: "accepted", conversation: "available") == .waitingForNotification)
check(remote("needs_attention", expired: true, activation: "failed", conversation: "unconfirmed") == .latestUnconfirmed)
check(remote("needs_attention", expired: true, conversation: "unknown") == .expiredFailed)
check(remote("stopped", expired: true, conversation: "confirmed") == .stopped)
check(remote("off", expired: true, conversation: "confirmed") == .checking)
check(remote("conversation") == .checking)
check(remote("conversation", expired: true, activation: "failed", conversation: "unknown") == .checking)
check(remote("unavailable", expired: true, activation: "failed", conversation: "confirmed") == .conversationUnavailable)
check(status(NotificationReception(["notificationReception": "unavailable"])) == .conversationUnavailable)
check(status(NotificationReception(["notificationReception": "storage_unavailable"])) == .onHold)
check(remote("storage_unavailable", expired: true, activation: "failed", conversation: "confirmed") == .onHold)
check(status(NotificationReception(["notificationReception": "recipient_mismatch"])) == .recipientUnverified)
let mismatch = NotificationReception(["notificationReception": "recipient_mismatch", "notificationRecipientChanged": true])
check(status(mismatch) == .recipientMismatch)
check(status(mismatch, sharing: false) == .sharingOff)
check(status(mismatch, suspended: true) == .paused)
check(status(mismatch, paused: true) == .paused)
check(status(mismatch, trusted: false) == .permission)
check(status(mismatch, observing: false) == .waitingForObserver)
check(status(mismatch, ledgerHealthy: false) == .onHold)
check(remote("recipient_mismatch", expired: true, activation: "failed", conversation: "confirmed") == .recipientUnverified)
check(remote("stopped", conversation: "recipient_mismatch") == .stopped)
check(remote("unavailable", conversation: "recipient_mismatch") == .conversationUnavailable)
check(remote("conversation", conversation: "recipient_mismatch") == .checking)
check(status(NotificationReception(["notificationReception": "conversation", "notificationConversation": "available"])) == .waitingForNotification)
let conversationStates: [String: NotificationStatus] = ["available": .waitingForNotification,
    "unconfirmed": .latestUnconfirmed, "confirmed": .latestConfirmed, "unavailable": .conversationUnavailable]
for (conversation, expected) in conversationStates {
    for subscribed in [true, false] {
        for expired in [true, false] {
            check(status(NotificationReception(["notificationReception": "conversation", "notificationConversation": conversation,
                "notificationSubscribed": subscribed, "notificationActivation": "failed", "notificationSubscriptionExpired": expired])) == expected)
        }
    }
}
let controlURL = root.appendingPathComponent("notification-sharing.json")
func sharing() throws -> [String: Any] { try JSONSerialization.jsonObject(with: Data(contentsOf: controlURL)) as! [String: Any] }
let initialSharing = try sharing(); check(initialSharing["id"] as? String == sharingID)
check((try? sharing()["enabled"] as? Bool) == true)
check((try? FileManager.default.attributesOfItem(atPath: controlURL.path)[.posixPermissions] as? NSNumber)?.intValue == 0o600)
// The response is delivered on the main queue after the sharing interval changes.
var receivedOldReply = false
onChange = { receivedOldReply = true }
forwarder.refreshStatus()
allowed = false; forwarder.syncSharing(id: sharingID)
check(!forwarder.statusAvailable)
check((try? sharing()["enabled"] as? Bool) == false)
allowed = true; forwarder.syncSharing(id: sharingID)
wait { receivedOldReply }
check(forwarder.reception == nil)
onChange = {}
check((try? sharing()["enabled"] as? Bool) == true)
let resumedSharing = try sharing()
let sharingEpoch = resumedSharing["epoch"] as! String
check(sharingEpoch != initialSharing["epoch"] as? String)
forwarder.observe(fixture("excluded"), selected: false)
check(FixtureProtocol.posts.isEmpty)
forwarder.observe(fixture("excluded"), selected: true)
check(FixtureProtocol.posts.isEmpty)
allowed = false; forwarder.observe(fixture("paused"), selected: true)
check(FixtureProtocol.posts.isEmpty)
allowed = true
forwarder.baseline(fixture("baseline")); forwarder.observe(fixture("baseline"), selected: true)
check(FixtureProtocol.posts.isEmpty)
FixtureProtocol.failNextPost()
forwarder.observe(fixture("first", source: ""), selected: true)
wait { forwarder.ledger.entries.first { $0.identity == NotificationReader.opaqueIdentity("first") }?.stage == "dot_notified" }
wait { forwarder.subscriptionReady == true && forwarder.reception?.state == nil }
check(status(forwarder.reception) == .ready && forwarder.reception?.expired == false && forwarder.reception?.activation == nil)
check(FixtureProtocol.posts.count == 2)
check(FixtureProtocol.posts[0]["sharing_id"] as? String == sharingEpoch)
check(FixtureProtocol.posts[1]["sharing_id"] as? String == sharingEpoch)
check(FixtureProtocol.posts[0]["source_app"] as? String == "Mac notification (source unknown)")
check(FixtureProtocol.posts[0]["title"] as? String == "Fixture sender")
check(FixtureProtocol.posts[0]["id"] as? String == FixtureProtocol.posts[1]["id"] as? String)
forwarder.observe(fixture("first", source: ""), selected: true)
forwarder.observe(fixture("second"), selected: true)
wait { forwarder.ledger.entries.first { $0.identity == NotificationReader.opaqueIdentity("second") }?.stage == "dot_notified" }
check(FixtureProtocol.posts.count == 3)
check(FixtureProtocol.posts[1]["body"] as? String == FixtureProtocol.posts[2]["body"] as? String)
check(FixtureProtocol.posts[1]["id"] as? String != FixtureProtocol.posts[2]["id"] as? String)
// Cancel from the failure callback itself. Polling the transient failure stage
// raced the 40 ms retry on a busy CI runner and could miss that stage entirely.
var cancelledAtFailure = false
onChange = {
    guard !cancelledAtFailure,
          forwarder.ledger.entry(NotificationReader.opaqueIdentity("cancelled"))?.stage == "send_unconfirmed" else { return }
    cancelledAtFailure = true
    allowed = false; forwarder.cancel()
}
FixtureProtocol.failNextPost()
forwarder.observe(fixture("cancelled"), selected: true)
wait { cancelledAtFailure }
RunLoop.main.run(until: Date().addingTimeInterval(0.15))
check(FixtureProtocol.posts.count == 4)
let encoded = try JSONEncoder().encode(forwarder.ledger.entries)
let text = String(data: encoded, encoding: .utf8)!
check(!text.contains("Fixture sender") && !text.contains("same body"))
// An event arriving before a delayed health timer must publish a fresh lease
// and stamp its payload with that new interval, not the expired one.
allowed = true; sharingTime += 31
forwarder.observe(fixture("after-idle"), selected: true)
wait { forwarder.ledger.entry(NotificationReader.opaqueIdentity("after-idle"))?.stage == "dot_notified" }
let afterIdle = try sharing()
check(afterIdle["epoch"] as? String != sharingEpoch)
check(afterIdle["updatedAt"] as? Double == sharingTime * 1000)
check(FixtureProtocol.posts.last?["sharing_id"] as? String == afterIdle["epoch"] as? String)
check(afterIdle["id"] as? String == sharingID)
// A late poll can describe the preceding item even after a new post has started.
func record(_ id: String, decided: Bool) -> [String: Any] {
    var value: [String: Any] = ["id": id, "status": "accepted", "dot_read_at": "2026-12-12T08:00:00Z"]
    if decided { value["decided_at"] = "2026-12-12T08:00:01Z"; value["disposition"] = "silent" }
    return value
}
let previous = FixtureProtocol.posts.last!["id"] as! String
FixtureProtocol.confirm([record(previous, decided: true)])
wait { forwarder.refreshStatus(); return status(forwarder.reception) == .latestConfirmed }
let newest = NotificationReader.opaqueIdentity("newest")
forwarder.observe(fixture("newest"), selected: true)
check(status(forwarder.reception) == .latestUnconfirmed)
wait { forwarder.ledger.entry(newest)?.stage == "dot_notified" }
let newestID = forwarder.ledger.entry(newest)!.id
FixtureProtocol.confirm([record(newestID, decided: false)])
wait { forwarder.refreshStatus(); return forwarder.ledger.entry(newest)?.stage == "dot_read" }
check(status(forwarder.reception) == .latestUnconfirmed)
check(forwarder.latestStage == "dot_read")
var handoff = record(newestID, decided: false)
handoff["status"] = "chat_handoff"
handoff["decided_at"] = "2026-12-12T08:00:02Z"
handoff["disposition"] = "later"
FixtureProtocol.confirm([handoff])
var checkedPending = false
onChange = { checkedPending = true }
forwarder.refreshStatus()
wait { checkedPending }
check(!forwarder.handledIDs.contains(newestID))
check(status(forwarder.reception) == .latestUnconfirmed)
handoff["chat_claimed"] = true
FixtureProtocol.confirm([handoff])
wait { forwarder.refreshStatus(); return forwarder.handledIDs.contains(newestID) }
check(status(forwarder.reception) == .latestConfirmed)
onChange = {}
FixtureProtocol.confirm([record(newestID, decided: true)], decision: "silent")
wait { forwarder.refreshStatus(); return forwarder.ledger.entry(newest)?.stage == "dot_silent" }
check(status(forwarder.reception) == .latestConfirmed)
check(forwarder.subscriptionReady == true)
check(forwarder.latestStage == "dot_silent")
// A later relay item can be outside the IDs requested by this Mac. Never
// carry an older silent or deferred explanation onto another confirmation.
for decision: String? in ["handled", "later", nil] {
    FixtureProtocol.confirm([record(newestID, decided: true)], decision: decision)
    wait { forwarder.refreshStatus(); return forwarder.reception?.latestDecision == decision }
    check(status(forwarder.reception) == .latestConfirmed)
    check(forwarder.latestStage == (decision == "later" ? "dot_deferred" : nil))
    check(forwarder.ledger.entry(newest)?.stage == "dot_silent")
}
allowed = false; forwarder.syncSharing(id: sharingID)
check(forwarder.latestStage == nil && forwarder.handledIDs.isEmpty)

// A startup banner can arrive before the local relay has created its key.
// The missing key and one failed request must share a single three-attempt budget.
let startup = root.appendingPathComponent("startup")
try FileManager.default.createDirectory(at: startup, withIntermediateDirectories: true)
let key = startup.appendingPathComponent("notification-key")
let fixtureKey = Data(String(repeating: "k", count: 64).utf8)
var enabled = true
let retry = NotificationForwarder(runtime: startup, session: session, retryDelay: 0.04,
    sharingNow: { sharingTime }, allowed: { enabled }, changed: {})
retry.syncSharing(id: sharingID)
let before = FixtureProtocol.posts.count
let delayed = NotificationReader.opaqueIdentity("delayed")
retry.observe(fixture("delayed"), selected: true)
let original = retry.ledger.entry(delayed)!
check(original.stage == "send_unconfirmed" && original.attempts == 1)
check(FixtureProtocol.posts.count == before)
FixtureProtocol.failNextPost()
try fixtureKey.write(to: key)
wait { retry.ledger.entry(delayed)?.stage == "dot_notified" }
check(retry.ledger.entry(delayed)?.attempts == 3)
let sent = FixtureProtocol.posts.dropFirst(before)
check(sent.count == 2 && sent.allSatisfy { $0["id"] as? String == original.id })
check(sent.first?["sharing_id"] as? String != nil && sent.first?["sharing_id"] as? String == sent.last?["sharing_id"] as? String)

// Neither a pause followed by resume nor a new sharing choice may adopt an
// old retry. Wait through a fresh item's full retry cycle before checking.
try FileManager.default.removeItem(at: key)
retry.observe(fixture("paused-before-key"), selected: true)
enabled = false; retry.syncSharing(id: sharingID)
enabled = true; retry.syncSharing(id: sharingID)
retry.observe(fixture("changed-before-key"), selected: true)
retry.syncSharing(id: UUID().uuidString.lowercased())
retry.observe(fixture("exhausted"), selected: true)
let exhausted = NotificationReader.opaqueIdentity("exhausted")
wait { retry.ledger.entry(exhausted)?.attempts == 3 }
check(retry.ledger.entry(exhausted)?.stage == "send_unconfirmed")
for id in ["paused-before-key", "changed-before-key"] {
    check(retry.ledger.entry(NotificationReader.opaqueIdentity(id))?.attempts == 1)
}
try fixtureKey.write(to: key)
retry.observe(fixture("exhausted"), selected: true)
retry.observe(fixture("after-recovery"), selected: true)
wait { retry.ledger.entry(NotificationReader.opaqueIdentity("after-recovery"))?.stage == "dot_notified" }
RunLoop.main.run(until: Date().addingTimeInterval(0.15))
check(FixtureProtocol.posts.count == before + 3)
print("\(count) notification selection/retry/cancellation checks passed")
}
}
