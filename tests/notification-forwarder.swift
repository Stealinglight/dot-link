import Foundation

final class FixtureProtocol: URLProtocol {
    static let lock = NSLock()
    private static var recordedPosts: [[String: Any]] = []
    private static var failFirst = false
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
        let data: Data
        if request.url!.path == "/api/notifications" {
            Self.lock.lock(); Self.recordedPosts.append(value); let shouldFail = Self.failFirst; Self.failFirst = false; Self.lock.unlock()
            if shouldFail { client?.urlProtocol(self, didFailWithError: URLError(.timedOut)); return }
            data = try! JSONSerialization.data(withJSONObject: ["notification_id": value["id"]!, "status": "accepted"])
        } else if Self.posts.isEmpty {
            data = try! JSONSerialization.data(withJSONObject: ["notificationSubscribed": false, "notificationReception": "needs_attention",
                "notificationActivation": "failed", "notificationSubscriptionExpired": true, "notifications": []])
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
check(forwarder.subscriptionReady == false && forwarder.reception?.state == "needs_attention")
check(forwarder.reception?.expired == true && forwarder.reception?.activation == "failed")
func status(_ reception: NotificationReception?, suspended: Bool = false, migrating: Bool = false,
            migrationRequested: Bool = false, paused: Bool = false, sharing: Bool = true,
            trusted: Bool = true, observing: Bool = true, ledgerHealthy: Bool = true) -> NotificationStatus {
    .resolve(suspended: suspended, migrating: migrating, migrationRequested: migrationRequested,
             paused: paused, sharing: sharing, trusted: trusted, observing: observing,
             ledgerHealthy: ledgerHealthy, reception: reception)
}
let expired = forwarder.reception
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
func remote(_ state: String, expired: Bool = false, activation: String? = nil) -> NotificationStatus {
    var value: [String: Any] = ["notificationSubscribed": false, "notificationReception": state,
                                "notificationSubscriptionExpired": expired]
    value["notificationActivation"] = activation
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
print("\(count) notification selection/retry/cancellation checks passed")
}
}
