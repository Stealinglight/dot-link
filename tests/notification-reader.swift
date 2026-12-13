import Foundation
@main enum NotificationReaderTests {
static func main() throws {
var count = 0
func check(_ condition: @autoclosure () -> Bool) { precondition(condition()); count += 1 }
func fixture(_ id: String = "notification-1", _ body: String = "same body", _ source: String = NotificationReader.lineBundleID) -> NotificationAXNode {
    .init(role: "AXGroup", subrole: "AXNotificationCenterBanner", identifier: id, stackingIdentifier: source,
        children: [.init(role: "AXStaticText", value: "Fixture sender"), .init(role: "AXStaticText", value: body)])
}
let a = NotificationReader.extract(fixture())[0]
check(a.reason == "extracted"); check(a.notification?.title == "Fixture sender"); check(a.notification?.body == "same body")
check(NotificationReader.extract(fixture("notification-2"))[0].identity != a.identity)
check(NotificationReader.extract(fixture())[0].identity == a.identity)
check(NotificationReader.extract(fixture("1", "LINE", "com.other.app"))[0].notification?.sourceApp == "com.other.app")
check(NotificationReader.extract(fixture("1", "body", "jp.naver.line.mac.spoof"))[0].notification?.sourceApp != "LINE")
check(NotificationReader.extract(fixture("1", "body", "jp.naver.line.mac;group"))[0].sourceMatched)
check(NotificationReader.extract(fixture(""))[0].reason == "notification_id_missing")
var empty = fixture(); empty.children[1].value = ""
check(NotificationReader.extract(empty)[0].reason == "incomplete_text")
var three = fixture(); three.children.insert(.init(role: "AXStaticText", value: "Group sender"), at: 1)
check(NotificationReader.extract(three)[0].notification?.title == "Fixture sender / Group sender")
var four = three; four.children.append(.init(role: "AXStaticText", value: "another"))
check(NotificationReader.extract(four)[0].reason == "unsupported_text_layout")
var mixed = fixture(); mixed.children.append(fixture("other"))
check(NotificationReader.extract(mixed)[0].reason == "mixed_layout")
var historical = fixture(); historical.subrole = ""
check(NotificationReader.extract(historical)[0].reason == "not_live_banner")
let root = NotificationAXNode(role: "AXWindow", children: [fixture("a"), fixture("b"), fixture("c", "private other", "other")])
let values = NotificationReader.extract(root)
check(values.count == 3); check(values.filter { $0.notification != nil }.count == 3)
check(Set(values.compactMap(\.identity)).count == 3)
let inherited = NotificationAXNode(role: "AXWindow", subrole: "AXNotificationCenterBanner", identifier: "window-id", stackingIdentifier: NotificationReader.lineBundleID,
 children: [.init(role: "AXGroup", children: fixture().children)])
check(NotificationReader.extract(inherited)[0].notification != nil)
var siblings = inherited; siblings.children.append(siblings.children[0])
check(NotificationReader.extract(siblings).allSatisfy { $0.reason == "notification_id_missing" })
let unknown = NotificationReader.extract(fixture("unknown", "visible only…", ""))[0]
check(unknown.notification?.sourceApp == "Mac notification (source unknown)")
check(unknown.notification?.body == "visible only…")
check(!unknown.sourceMatched)
var one = fixture("one"); one.children.removeLast()
check(NotificationReader.extract(one)[0].notification?.title == "Fixture sender")
check(NotificationReader.extract(one)[0].notification?.body == "")
one.children[0].value = String(repeating: "x", count: 1001)
check(NotificationReader.extract(one)[0].reason == "text_too_long")
check(NotificationReader.extract(fixture("invalid-source", "body", "private sender"))[0].notification?.sourceApp == "Mac notification (source unknown)")
let dir = FileManager.default.temporaryDirectory.appendingPathComponent("dot-link-notification-test-\(UUID().uuidString)")
try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: dir) }
let url = dir.appendingPathComponent("ledger.json")
let ledger = NotificationDeliveryLedger(url: url)
let first = ledger.reserve(identity: a.identity!, at: 1)!
check(ledger.reserve(identity: a.identity!, at: 2) == nil)
let second = ledger.reserve(identity: NotificationReader.opaqueIdentity("distinct"), at: 2)!
check(first.id != second.id)
check(ledger.update(identity: a.identity!, stage: "posting", attempts: 1))
let restored = NotificationDeliveryLedger(url: url)
check(restored.healthy); check(restored.entry(a.identity!)?.stage == "send_unconfirmed")
check(restored.reserve(identity: a.identity!, at: 3) == nil)
let saved = try String(contentsOf: url, encoding: .utf8)
check(!saved.contains("Fixture sender")); check(!saved.contains("same body"))
let permissions = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as! NSNumber
check(permissions.intValue & 0o777 == 0o600)

// Start from an existing full installation, without 4,096 separate disk writes.
let full = (0..<4096).map { index in
    NotificationDeliveryLedger.Entry(identity: NotificationReader.opaqueIdentity("banner-\(index)"),
        id: UUID().uuidString.lowercased(), observedAt: Double(index), stage: "dot_silent", attempts: 1)
}
func loadFixture(_ entries: [NotificationDeliveryLedger.Entry]) throws -> NotificationDeliveryLedger {
    try JSONEncoder().encode(entries).write(to: url, options: .atomic)
    return NotificationDeliveryLedger(url: url)
}
var old = full
old[0].stage = "posting"
old[1].stage = "queued"
old[2].stage = "send_unconfirmed"
old[3].stage = "baseline"
let rolling = try loadFixture(old)
check(rolling.healthy)
let current = NotificationReader.extract(fixture("new-banner"))[0]
let visible = NotificationReader.extract(fixture("banner-4"))[0]
let previous = NotificationReader.extract(fixture("banner-3"))[0]
rolling.noteVisible([previous])
// Exercise different window order on consecutive ten-window passes.
for _ in 0..<18 { rolling.noteVisible([]) }
rolling.noteVisible([current, visible])
check(rolling.reserve(identity: visible.identity!, at: 5000) == nil)
let next = rolling.reserve(identity: current.identity!, at: 5001)!
check(rolling.healthy && rolling.entries.count == 4096)
check(rolling.entry(old[0].identity) == nil)
for index in 1...5 { check(rolling.entry(old[index].identity)?.id == old[index].id) }
check(rolling.reserve(identity: previous.identity!, at: 5002) == nil)
check(rolling.reserve(identity: visible.identity!, at: 5003) == nil)
let reopened = NotificationDeliveryLedger(url: url)
reopened.noteVisible([previous, visible])
check(reopened.healthy && reopened.entries.count == 4096)
check(reopened.entry(next.identity)?.id == next.id)
check(reopened.entry(next.identity)?.stage == "send_unconfirmed")
for index in 1...2 {
    check(reopened.entry(old[index].identity)?.stage == "send_unconfirmed")
    check(reopened.reserve(identity: old[index].identity, at: 5004) == nil)
}
check(reopened.reserve(identity: next.identity, at: 5005) == nil)
check(reopened.reserve(identity: visible.identity!, at: 5006) == nil)
check(reopened.reserve(identity: NotificationReader.opaqueIdentity("after-restart"), at: 5007) != nil)
check(reopened.healthy && reopened.entries.count == 4096)
check(reopened.reserve(identity: previous.identity!, at: 5008) == nil)
check(reopened.reserve(identity: visible.identity!, at: 5009) == nil)
let rotatedData = try String(contentsOf: url, encoding: .utf8)
check(!rotatedData.contains("new-banner") && !rotatedData.contains("Fixture sender") && !rotatedData.contains("same body"))
let rotatedPermissions = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as! NSNumber
check(rotatedPermissions.intValue & 0o777 == 0o600)

// A long stretch of excluded items must not evict the relay's current receipts.
var excluded = full
for index in 100..<excluded.count { excluded[index].stage = "excluded" }
let excludedLedger = try loadFixture(excluded)
check(excludedLedger.reserve(identity: current.identity!, at: 6000) != nil)
check(excludedLedger.entry(excluded[0].identity)?.id == excluded[0].id)
check(excludedLedger.entry(excluded[100].identity) == nil)

// A prolonged outage must not permanently prevent new deliveries. A
// scheduled retry can outlive the receipt window, even after a failed POST.
var busy = full
for stage in ["send_unconfirmed", "dot_delivery_failed", "relay_received", "posting", "queued", "not_subscribed"] {
    for index in busy.indices { busy[index].stage = stage }
    let recovery = try loadFixture(busy)
    let retry = busy[0]
    recovery.noteVisible([previous, visible])
    let accepted = recovery.reserve(identity: current.identity!, at: 6500, active: [retry.identity])
    check(accepted != nil && recovery.healthy && recovery.entries.count == 4096)
    check(recovery.entry(retry.identity)?.id == retry.id)
    check(recovery.entry(busy[1].identity) == nil)
    check(recovery.entry(previous.identity!) != nil && recovery.entry(visible.identity!) != nil)
    check(recovery.entry(busy[3996].identity) != nil)
    let restored = NotificationDeliveryLedger(url: url)
    check(restored.healthy && restored.entry(current.identity!)?.id == accepted?.id)
    check(restored.reserve(identity: current.identity!, at: 6501) == nil)
}
// If there is no safe slot, leave the original file intact and don't send.
let blocked = try loadFixture(busy)
let protected = Set(busy.map { $0.identity })
let before = try Data(contentsOf: url)
check(blocked.reserve(identity: current.identity!, at: 7000, active: protected) == nil)
check(!blocked.healthy && blocked.entries.count == 4096)
check((try? Data(contentsOf: url)) == before)
let oversized = try loadFixture(full + [next])
check(!oversized.healthy)
try Data("invalid".utf8).write(to: url)
let corrupt = NotificationDeliveryLedger(url: url)
check(!corrupt.healthy); check(corrupt.reserve(identity: a.identity!, at: 4) == nil)
print("\(count) notification extraction/idempotency checks passed")
}
}
