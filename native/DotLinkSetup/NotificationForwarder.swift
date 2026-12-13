import Foundation

struct NotificationReception {
    let subscribed: Bool?
    let state: String?
    let expired: Bool
    let activation: String?
    private(set) var conversation: String?
    let latestDecision: String?
    let upgradeUnconfirmed: Bool
    let recipientChanged: Bool

    init?(_ response: [String: Any]) {
        subscribed = response["notificationSubscribed"] as? Bool
        state = response["notificationReception"] as? String
        guard subscribed != nil || state == "conversation" || state == "unavailable" ||
                state == "storage_unavailable" || state == "recipient_mismatch" || state == "stopped" || state == "off" else { return nil }
        expired = response["notificationSubscriptionExpired"] as? Bool == true
        activation = response["notificationActivation"] as? String
        conversation = response["notificationConversation"] as? String
        latestDecision = response["notificationLatestDecision"] as? String
        upgradeUnconfirmed = state == "conversation" && response["notificationUpgradeUnconfirmed"] as? Bool == true
        recipientChanged = response["notificationRecipientChanged"] as? Bool == true
    }

    mutating func waitForLatest() {
        if conversation == "confirmed" || conversation == "available" { conversation = "unconfirmed" }
    }
}

// The Mac can observe notifications while Dot cannot yet receive them.
// Use a single state for the menu, the settings summary and its guidance.
enum NotificationStatus: String, CaseIterable {
    case paused, migration, sharingOff, permission, waitingForObserver, onHold
    case checking, preparing, waitingForDot, expired, expiredWaiting, expiredFailed, failed, stopped, ready
    case recipientMismatch, recipientUnverified, conversationUnavailable, waitingForNotification, latestUnconfirmed, latestConfirmed
    case upgradeWaiting, upgradeUnconfirmed

    static func resolve(suspended: Bool, migrating: Bool, migrationRequested: Bool, paused: Bool,
                        sharing: Bool, trusted: Bool, observing: Bool, ledgerHealthy: Bool,
                        reception: NotificationReception?, bridgeUnavailable: Bool = false) -> Self {
        if bridgeUnavailable && sharing && !paused { return .conversationUnavailable }
        if suspended { return .paused }
        if migrating { return migrationRequested && !trusted ? .permission : .migration }
        if !sharing { return .sharingOff }
        if paused { return .paused }
        if !trusted { return .permission }
        if !observing { return .waitingForObserver }
        if !ledgerHealthy || reception?.state == "storage_unavailable" { return .onHold }
        guard let reception else { return .checking }
        if reception.state == "stopped" { return .stopped }
        if reception.state == "off" { return .checking }
        // Missing upgrade evidence does not mean the user changed Dot.
        if reception.state == "recipient_mismatch" {
            return reception.recipientChanged ? .recipientMismatch : .recipientUnverified
        }
        // The legacy subscription can remain active or expire independently.
        if reception.state == "unavailable" { return .conversationUnavailable }
        switch reception.conversation {
        case "unavailable": return .conversationUnavailable
        case "available": return reception.upgradeUnconfirmed ? .upgradeWaiting : .waitingForNotification
        case "unconfirmed": return reception.upgradeUnconfirmed ? .upgradeUnconfirmed : .latestUnconfirmed
        case "confirmed": return .latestConfirmed
        default: if reception.state == "conversation" { return .checking }
        }
        if reception.state == "needs_attention" || reception.activation == "failed" {
            return reception.expired ? .expiredFailed : .failed
        }
        if reception.expired {
            return reception.activation == "pending" || reception.activation == "accepted" ? .expiredWaiting : .expired
        }
        // Older relays report only the subscription flag.
        if reception.subscribed == true && (reception.state == nil || reception.state == "ready") { return .ready }
        if reception.activation == "accepted" { return .waitingForDot }
        return .preparing
    }
}

final class NotificationForwarder {
    struct ExtractionEvent: Codable {
        let at: Double
        let reason: String
        let sourceMatched: Bool
        let identifierPresent: Bool
        let bannerMatched: Bool
        let textCount: Int
        let disposition: String
        let notificationID: String?
    }
    private struct Payload {
        let identity: String
        let id: String
        let sourceApp: String
        let title: String
        let body: String
        let observedAt: Double
        let sharingID: String?
    }
    let ledger: NotificationDeliveryLedger
    private let runtime: URL
    private let allowed: () -> Bool
    private let changed: () -> Void
    private let session: URLSession
    private let retryDelay: Double
    private let sharingNow: () -> Double
    private var sharingIntentID: String?
    private var payloads: [String: Payload] = [:]
    private var tasks: [String: URLSessionDataTask] = [:]
    private var lastSharingWrite: (id: String, epoch: String, enabled: Bool, at: Double)?
    // Only permission/control metadata crosses this local file; never notification text.
    func syncSharing(id: String, force: Bool = false) {
        sharingIntentID = id
        let enabled = allowed(), now = sharingNow()
        if !force, let last = lastSharingWrite, last.id == id, last.enabled == enabled, now >= last.at, now - last.at < 4 { return }
        // A pause, access loss, restart or expired heartbeat fences old queued
        // payloads, without resetting the owner's explicit reception-stop choice.
        let sameInterval = lastSharingWrite.map { $0.id == id && $0.enabled && now >= $0.at && now - $0.at < 30 } ?? false
        let epoch = enabled && sameInterval ? lastSharingWrite!.epoch : UUID().uuidString.lowercased()
        do {
            let url = runtime.appendingPathComponent("notification-sharing.json")
            let data = try JSONSerialization.data(withJSONObject: ["version": 1, "id": id, "epoch": epoch, "enabled": enabled, "updatedAt": now * 1000])
            try data.write(to: url, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
            if lastSharingWrite?.epoch != epoch {
                if !payloads.isEmpty { cancel() }
                reception = nil; latestObservedID = nil; handledIDs.removeAll()
            }
            lastSharingWrite = (id, epoch, enabled, now)
        } catch {
            if !payloads.isEmpty { cancel() }
            lastSharingWrite = nil; reception = nil
        }
    }
    private var generation = 0
    private var statusTask: URLSessionDataTask?
    private var latestObservedID: String?
    private(set) var handledIDs = Set<String>()
    var latestStage: String? {
        // Confirmation refers to the relay's latest item, which can differ
        // from the last observed banner. Older relays get a generic summary.
        if reception?.conversation == "confirmed" {
            switch reception?.latestDecision {
            case "silent": return "dot_silent"
            case "later": return "dot_deferred"
            default: return nil
            }
        }
        guard let latestObservedID else { return nil }
        return ledger.entries.last { $0.id == latestObservedID }?.stage
    }
    private(set) var extractionEvents: [ExtractionEvent] = []
    private(set) var reception: NotificationReception?
    var subscriptionReady: Bool? { reception?.subscribed }
    var statusAvailable: Bool { reception != nil }
    init(runtime: URL, session: URLSession = .shared, retryDelay: Double = 5, sharingNow: @escaping () -> Double = { Date().timeIntervalSince1970 }, allowed: @escaping () -> Bool, changed: @escaping () -> Void) {
        self.session = session; self.retryDelay = retryDelay; self.sharingNow = sharingNow
        self.runtime = runtime; self.allowed = allowed; self.changed = changed
        ledger = NotificationDeliveryLedger(url: runtime.appendingPathComponent("notification-menu-unified/delivery-ledger.json"))
    }
    func baseline(_ extractions: [NotificationExtraction]) {
        ledger.noteVisible(extractions)
        for value in extractions {
            if let identity = value.identity { _ = ledger.reserve(identity: identity, at: Date().timeIntervalSince1970, stage: "baseline", active: Set(payloads.keys)) }
        }
    }
    func observe(_ extractions: [NotificationExtraction], selected: Bool) {
        ledger.noteVisible(extractions)
        // The event may wake an idle app before its health timer runs. Refresh
        // before capturing the interval; retries must keep that captured ID.
        if selected, allowed(), let id = sharingIntentID { syncSharing(id: id) }
        for value in extractions {
            var disposition = "held"
            var notificationID: String?
            defer {
                extractionEvents.append(.init(at: Date().timeIntervalSince1970, reason: value.reason,
                    sourceMatched: value.sourceMatched, identifierPresent: value.identifierPresent,
                    bannerMatched: value.bannerMatched, textCount: value.textCount,
                    disposition: disposition, notificationID: notificationID))
                extractionEvents = Array(extractionEvents.suffix(100))
            }
            guard let identity = value.identity else { continue }
            if !selected {
                let entry = ledger.reserve(identity: identity, at: Date().timeIntervalSince1970, stage: "excluded", active: Set(payloads.keys)) ?? ledger.entry(identity)
                notificationID = entry?.id; disposition = "excluded"
                continue
            }
            guard allowed() else { disposition = "paused"; continue }
            guard let notification = value.notification else { continue }
            if let existing = ledger.entry(identity) {
                disposition = "duplicate"; notificationID = existing.id; continue
            }
            guard payloads.count < 100 else { disposition = "queue_full"; continue }
            guard let entry = ledger.reserve(identity: identity, at: Date().timeIntervalSince1970, active: Set(payloads.keys)) else { disposition = "ledger_unavailable"; continue }
            disposition = "reserved"; notificationID = entry.id
            latestObservedID = entry.id
            reception?.waitForLatest()
            let payload = Payload(identity: identity, id: entry.id, sourceApp: notification.sourceApp, title: notification.title,
                body: notification.body, observedAt: entry.observedAt, sharingID: lastSharingWrite?.enabled == true ? lastSharingWrite?.epoch : nil)
            payloads[identity] = payload
            post(payload, attempt: 1, generation: generation)
        }
    }
    func cancel() {
        generation += 1
        for payload in payloads.values {
            let stage = ledger.entry(payload.identity)?.stage
            _ = ledger.update(identity: payload.identity, stage: stage == "posting" || stage == "send_unconfirmed" ? "send_unconfirmed" : "stopped")
        }
        for task in tasks.values { task.cancel() }
        tasks.removeAll(); payloads.removeAll()
    }
    private func request(path: String, object: [String: Any]) throws -> URLRequest {
        let key = try String(contentsOf: runtime.appendingPathComponent("notification-key"), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
        var request = URLRequest(url: URL(string: "http://127.0.0.1:3460" + path)!)
        request.httpMethod = "POST"; request.timeoutInterval = 20
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: object)
        return request
    }
    private func retryIfAllowed(_ payload: Payload, attempt: Int, generation current: Int) {
        guard ledger.update(identity: payload.identity, stage: "send_unconfirmed", attempts: attempt),
              attempt < 3, allowed() else {
            payloads.removeValue(forKey: payload.identity)
            return
        }
        // Keep only the opaque identity in the timer. Cancelling the queue
        // releases the content even while a retry is waiting.
        DispatchQueue.main.asyncAfter(deadline: .now() + retryDelay) { [weak self, identity = payload.identity] in
            guard let self, self.generation == current, let id = self.sharingIntentID else { return }
            self.syncSharing(id: id)
            guard let queued = self.payloads[identity] else { return }
            self.post(queued, attempt: attempt + 1, generation: current)
        }
    }
    private func post(_ payload: Payload, attempt: Int, generation current: Int) {
        guard generation == current, payloads[payload.identity] != nil else { return }
        guard allowed(), ledger.healthy, let interval = lastSharingWrite,
              interval.enabled, interval.epoch == payload.sharingID else { cancel(); return }
        do {
            var object: [String: Any] = ["id": payload.id,
                "source_app": payload.sourceApp, "title": payload.title, "body": payload.body,
                "observed_at": ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: payload.observedAt)),
                "source_verification": "accessibility"]
            if let sharingID = payload.sharingID { object["sharing_id"] = sharingID }
            let req = try request(path: "/api/notifications", object: object)
            guard ledger.update(identity: payload.identity, stage: "posting", attempts: attempt) else { return }
            let task = session.dataTask(with: req) { [weak self] data, response, error in
                DispatchQueue.main.async {
                    guard let self, self.generation == current else { return }
                    self.tasks.removeValue(forKey: payload.identity)
                    let http = (response as? HTTPURLResponse)?.statusCode ?? 0
                    let object = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
                    if error == nil, (200..<300).contains(http), object?["notification_id"] as? String == payload.id {
                        let stage = Self.stage(object?["status"] as? String)
                        _ = self.ledger.update(identity: payload.identity, stage: stage)
                        self.payloads.removeValue(forKey: payload.identity)
                    } else {
                        self.retryIfAllowed(payload, attempt: attempt, generation: current)
                    }
                    self.changed()
                    self.refreshStatus()
                }
            }
            tasks[payload.identity] = task; task.resume()
        } catch {
            retryIfAllowed(payload, attempt: attempt, generation: current)
            changed()
        }
    }
    private static func stage(_ status: String?) -> String {
        switch status {
        case "announced": return "announced"
        case "accepted": return "dot_notified"
        case "failed": return "dot_delivery_failed"
        default: return "relay_received"
        }
    }
    // A reserved chat handoff might never be claimed. Neither reservation nor
    // the webhook acknowledgement proves Dot read and handled the item.
    private static func handledID(_ record: [String: Any]) -> String? {
        guard record["dot_read_at"] is String, let id = record["id"] as? String else { return nil }
        if record["status"] as? String == "chat_handoff" {
            // A prior deferral does not confirm the subsequent handoff.
            return record["chat_claimed"] as? Bool == true ? id : nil
        }
        return record["decided_at"] is String || record["announced_at"] is String ? id : nil
    }
    func refreshStatus() {
        guard statusTask == nil else { return }
        let epoch = lastSharingWrite?.epoch
        let entries = Array(ledger.entries.filter { !["baseline", "excluded", "stopped"].contains($0.stage) }.suffix(100))
        do {
            let req = try request(path: "/api/notifications/status", object: ["ids": entries.map(\.id)])
            statusTask = session.dataTask(with: req) { [weak self] data, response, error in
                DispatchQueue.main.async {
                    guard let self else { return }; self.statusTask = nil
                    let http = (response as? HTTPURLResponse)?.statusCode ?? 0
                    guard error == nil, http == 200, let data,
                          let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                          var reception = NotificationReception(value),
                          let records = value["notifications"] as? [[String: Any]] else {
                        self.reception = nil; self.changed(); return
                    }
                    // Earlier delivery receipts are still useful, but the status from
                    // before a pause or a change in sharing is no longer current.
                    if let epoch, self.lastSharingWrite?.epoch == epoch {
                        // A poll can race a new post. Never show the preceding
                        // item's confirmation while the newer one is outstanding.
                        self.handledIDs = Set(records.compactMap(Self.handledID))
                        if let latest = self.latestObservedID, !self.handledIDs.contains(latest) { reception.waitForLatest() }
                        self.reception = reception
                    }
                    for record in records {
                        guard let id = record["id"] as? String, let entry = entries.first(where: { $0.id == id }),
                              let status = record["status"] as? String, status != "unknown" else { continue }
                        var stage = Self.stage(status)
                        if record["dot_read_at"] is String, stage != "announced" { stage = "dot_read" }
                        if status != "chat_handoff", record["disposition"] as? String == "later" { stage = "dot_deferred" }
                        if record["disposition"] as? String == "silent" { stage = "dot_silent" }
                        if record["client_response_at"] is String { stage = "client_response_sent" }
                        if self.ledger.entry(entry.identity)?.stage != stage { _ = self.ledger.update(identity: entry.identity, stage: stage) }
                    }
                    self.changed()
                }
            }
            statusTask?.resume()
        } catch { reception = nil; changed() }
    }
}
