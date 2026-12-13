// Compiled with the real SetupApp, replacing only its top-level entry point.
// Test bootstrap bypasses installation/update startup and uses disposable data.
import AppKit

final class QuitFixture: NSObject, NSApplicationDelegate {
    let sut = SetupApp()
    let root = URL(fileURLWithPath: ProcessInfo.processInfo.environment["QUIT_FIXTURE_ROOT"]!)
    let original = Bundle.main.bundleURL
    var displaced: URL { root.appendingPathComponent("Moved Dot Link.app") }
    var phase = 0
    var awaitingQuit = false
    var timer: Timer?
    var deadline = Date().addingTimeInterval(30)
    let baseline = CommandLine.arguments.contains("--baseline")

    func applicationDidFinishLaunching(_ notification: Notification) {
        UserDefaults.standard.register(defaults: ["notificationSettingsImported": true,
            "selectedApps": [], "notificationSharingIntentID": UUID().uuidString])
        #if !BASELINE
        let quitEvent = NSAppleEventDescriptor(eventClass: AEEventClass(kCoreEventClass),
            eventID: AEEventID(kAEQuitApplication), targetDescriptor: nil,
            returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
        precondition(!SetupApp.isSystemSessionEnd(nil) && !SetupApp.isSystemSessionEnd(quitEvent))
        for reason in [kAEShowRestartDialog, kAERestart, kAEShowShutdownDialog, kAEShutDown, kAEReallyLogOut, kAELogOut] {
            quitEvent.setAttribute(NSAppleEventDescriptor(enumCode: OSType(reason)), forKeyword: AEKeyword(kAEQuitReason))
            precondition(SetupApp.isSystemSessionEnd(quitEvent))
        }
        // An OS restart can arrive while a background status check or tunnel retry is in flight.
        quitEvent.setAttribute(NSAppleEventDescriptor(enumCode: OSType(kAERestart)), forKeyword: AEKeyword(kAEQuitReason))
        sut.appLocationValidated = true
        precondition(sut.terminationReply(for: quitEvent) == .terminateNow && !sut.quitting)
        sut.busy = true
        for action in ["inspect", "recover-startup-tunnel"] {
            sut.currentAction = action
            precondition(sut.terminationReply(for: quitEvent) == .terminateNow && !sut.quitting)
        }
        sut.busy = false
        sut.currentAction = ""
        #endif
        NSApp.setActivationPolicy(.accessory)
        sut.window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 660, height: 740),
            styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        sut.window.isReleasedWhenClosed = false
        sut.contentScroll = SetupWindowLayout.install(in: sut.window)
        sut.statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        #if !BASELINE
        checkInitialDiscoveryTimeout()
        #endif
        sut.appLocationValidated = true; sut.appLocationReady = true
        sut.state = ["installed": true, "directory": root.appendingPathComponent("data").path,
            "bridge": true, "device": true, "tunnel": true, "subscribed": true, "step": "pair"]
        #if !BASELINE
        checkReconnectMenu()
        checkSetupSupportPanel()
        #endif
        sut.connectNotifications()
        sut.notifications?.healthTimer?.invalidate()
        #if !BASELINE
        checkNotificationSettings()
        #endif
        sut.render()
        precondition(sut.notifications?.relaySuspended == false)
        displaceBundle()
        timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [self] _ in advance() }
        requestQuit()
    }

    func requestQuit() { awaitingQuit = true; NSApp.terminate(nil) }

    func displaceBundle() {
        if CommandLine.arguments.contains("--remove-bundle") {
            try! FileManager.default.copyItem(at: original, to: displaced)
            try! FileManager.default.removeItem(at: original)
        } else { try! FileManager.default.moveItem(at: original, to: displaced) }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        awaitingQuit = false
        return sut.applicationShouldTerminate(sender)
    }

    func advance() {
        precondition(Date() < deadline, "Quit fixture timed out")
        guard !awaitingQuit, !sut.busy, !sut.quitting, !sut.currentAction.isEmpty else { return }
        if phase == 5 { return }
        #if BASELINE
        guard !sut.message.isEmpty else { return }
        #else
        guard sut.quitFailure != nil else { return }
        #endif
        precondition(!sut.allowTermination, "Only a verified stop may permit exit")
        precondition(!sut.quitting, "A failed attempt must cancel pending termination")
        switch phase {
        case 0, 1:
            #if BASELINE
            precondition(sut.message.contains("HELPER_FAILED"), "phase=\(phase) action=\(sut.currentAction) message=\(sut.message)")
            precondition(sut.notifications?.relaySuspended == true)
            #else
            precondition(sut.quitFailure?.code == "HELPER_LAUNCH_FAILED")
            precondition(sut.quitFailure?.helperStarted == false)
            precondition(sut.quitFailure?.restoreApp == true)
            precondition(sut.notifications?.relaySuspended == false, "Never-started stop must restore prior notification state")
            if phase == 0 { renderLanguages() }
            #endif
            if phase == 0 { phase = 1; requestQuit(); return }
            try! FileManager.default.moveItem(at: displaced, to: original)
            #if !BASELINE
            sut.currentAction = "pause"
            sut.receive(["kind": "error", "code": "SERVICE_STILL_STOPPING"])
            precondition(labels(sut.stack).contains(where: { $0.contains("SERVICE_STILL_STOPPING") }),
                "A later Pause failure must be visible during Quit recovery")
            precondition(!labels(sut.stack).contains(where: { $0.contains(original.path) }),
                "Restoring the bundle must remove obsolete restoration guidance")
            precondition(sut.quitFailure != nil && !sut.allowTermination,
                "Showing a later error must not claim a confirmed stop")
            #endif
            if baseline {
                print("BASELINE reproduced: two failed quits leave GUI open and notification relay suspended; bundle restored")
                phase = 5
            } else {
                // A running helper with no terminal record is a distinct failure.
                try! "no-result".write(to: root.appendingPathComponent("mode"), atomically: true, encoding: .utf8)
                phase = 2
            }
            requestQuit()
        case 2:
            #if !BASELINE
            precondition(sut.quitFailure?.code == "HELPER_NO_RESULT")
            precondition(sut.quitFailure?.helperStarted == true && sut.quitFailure?.restoreApp == false)
            precondition(sut.notifications?.relaySuspended == true)
            precondition(sut.notifications?.notificationSummary == sut.tr("mac.notifications_paused"))
            sut.currentAction = "inspect"
            sut.receive(sut.state.merging(["kind": "result", "bridge": true, "lifecycleStopped": false]) { _, new in new })
            precondition(sut.notifications?.relaySuspended == true,
                "Refreshing a running bridge must preserve suspension after an unconfirmed stop")
            precondition(sut.quitFailure != nil)
            #endif
            try! "stop-error".write(to: root.appendingPathComponent("mode"), atomically: true, encoding: .utf8)
            phase = 3; requestQuit()
        case 3:
            #if !BASELINE
            precondition(sut.quitFailure?.code == "SERVICE_STILL_STOPPING", "Preserve helper-reported failures")
            precondition(sut.quitFailure?.helperStarted == true)
            precondition(sut.notifications?.relaySuspended == true)
            #endif
            // Test a never-started retry after a partly completed/unknown stop:
            // it must preserve suspension, not blindly resume notifications.
            displaceBundle()
            phase = 4; requestQuit()
        case 4:
            #if !BASELINE
            precondition(sut.quitFailure?.helperStarted == false)
            precondition(sut.notifications?.relaySuspended == true)
            #endif
            try! FileManager.default.moveItem(at: displaced, to: original)
            try! "stop".write(to: root.appendingPathComponent("mode"), atomically: true, encoding: .utf8)
            phase = 5; requestQuit()
        default: preconditionFailure("Expected confirmed stop: action=\(sut.currentAction) message=\(sut.message)")
        }
    }

    #if !BASELINE
    func checkNotificationSettings() {
        let controller = sut.notifications!
        let originalLanguage = sut.language, size = sut.window.contentView!.frame.size
        sut.window.setContentSize(NSSize(width: 580, height: size.height))
        sut.showingNotifications = true
        sut.render()
        // Use the real share checkbox while disconnected so this disposable
        // fixture never starts observing the machine's notification center.
        precondition(controller.paused && !controller.shareAllNotifications)
        precondition(controller.pauseButton?.isHidden == true)
        controller.setRelaySuspended(true, bridgeUnavailable: true)
        controller.defaults.set(true, forKey: "monitoringPaused") // 0.6.6 first-run default
        let setup = sut.state
        sut.state["step"] = "network"
        precondition(!sut.shouldRecheckConnection)
        sut.state["servicesConfigured"] = true
        precondition(sut.shouldRecheckConnection)
        sut.state = setup
        let share = buttons(sut.stack).first { $0.title == sut.tr("mac.share_all_mac_notifications_with_dot") }!
        share.performClick(nil)
        precondition(controller.shareAllNotifications && !controller.paused)
        precondition(!controller.defaults.bool(forKey: "monitoringPaused"))
        precondition(controller.notificationStatus == .conversationUnavailable)
        precondition(controller.pauseButton?.isHidden == true)
        controller.setRelaySuspended(true)
        precondition(controller.notificationStatus == .paused)
        controller.togglePause()
        precondition(controller.paused)
        controller.setRelaySuspended(false)
        precondition(controller.pauseButton?.isHidden == false)
        precondition(controller.pauseButton?.title == sut.tr("mac.start_notifications"))
        for expected in [false, true, false] {
            let box = buttons(sut.stack).first { $0.title == sut.tr("mac.share_all_mac_notifications_with_dot") }!
            box.performClick(nil)
            precondition(controller.shareAllNotifications == expected && controller.paused)
            precondition(controller.pauseButton?.isHidden == !expected)
        }
        controller.registrations = ["AXWindowCreated=0"]
        controller.detailsVisible = true
        controller.updateState()
        precondition(!controller.stateLabel.stringValue.contains("AXWindowCreated") && !controller.stateLabel.stringValue.contains("{registrations}"))
        let local = NotificationController.Probe(id: "DOT-LAB-1234ABCD", body: "local fixture", dueAt: 1234)
        let payload = try! NotificationController.localProbeBody(local, at: local.dueAt)
        let object = try! JSONSerialization.jsonObject(with: payload) as! [String: Any]
        precondition(object["local_probe"] as? Bool == true && object["body"] == nil && object["sharing_id"] == nil)
        precondition(object["id"] as? String == local.notificationID && object["title"] as? String == local.id)
        func receipt(_ id: String, _ status: String) -> Bool {
            let data = try! JSONSerialization.data(withJSONObject: ["notification_id": id, "status": status])
            return NotificationController.matchesLocalReceipt(data, for: local)
        }
        precondition(receipt(local.notificationID, "local_probe"))
        precondition(!receipt(UUID().uuidString, "local_probe") && !receipt(local.notificationID, "accepted"))
        precondition(!NotificationController.matchesLocalReceipt(nil, for: local))
        let choice = controller.sharingIntentID, enabled = controller.shareAllNotifications, paused = controller.paused
        for state in [NotificationStatus.latestConfirmed, .latestUnconfirmed, .recipientMismatch, .recipientUnverified, .conversationUnavailable] {
            controller.saveDiagnostics(status: state)
            let data = try! Data(contentsOf: controller.diagnosticURL)
            let diagnostic = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
            precondition(diagnostic["notificationStatus"] as? String == state.rawValue)
        }
        for language in Localization.shared.languages {
            sut.language = language
            sut.render()
            precondition(sut.statusItem.menu!.items.contains { $0.title == controller.notificationSummary })
            precondition(controller.connectionLabel.stringValue == controller.notificationSummary)
            let help = controller.statusHelp!
            let latest: [NotificationStatus] = [.waitingForNotification, .latestUnconfirmed, .latestConfirmed]
            let upgrading: [NotificationStatus] = [.upgradeWaiting, .upgradeUnconfirmed]
            for state in upgrading {
                precondition(state.titleKey == "mac.notification_upgrade_unconfirmed" && state.indicator == .attention)
                precondition(state.helpKey == "mac.notification_upgrade_help" && !sut.tr(state.helpKey!).hasPrefix("mac."))
            }
            precondition(NotificationStatus.upgradeWaiting.latestKey(stage:nil) == "mac.notification_waiting_for_next")
            precondition(NotificationStatus.upgradeUnconfirmed.latestKey(stage:nil) == "mac.notification_latest_unconfirmed")
            precondition(NotificationStatus.upgradeUnconfirmed.latestKey(stage:"dot_delivery_failed") == "mac.notification_latest_failed")
            precondition(latest.allSatisfy { $0.helpKey == nil })
            precondition(Set(latest.map { sut.tr($0.titleKey) }) == [sut.tr("mac.notification_sharing_active")])
            precondition(Set(latest.map { sut.tr($0.latestKey(stage: nil)!) }).count == 3)
            precondition(NotificationStatus.latestUnconfirmed.latestKey(stage: "dot_silent") == "mac.notification_latest_unconfirmed")
            precondition(NotificationStatus.latestUnconfirmed.latestKey(stage: "dot_delivery_failed") == "mac.notification_latest_failed")
            precondition(NotificationStatus.latestConfirmed.latestKey(stage: "dot_silent") == "mac.notification_latest_silent")
            precondition(NotificationStatus.latestConfirmed.latestKey(stage: "dot_deferred") == "mac.notification_latest_later")
            let now = Date().timeIntervalSince1970
            var probe = NotificationController.Probe(id: "test", body: "fixture", dueAt: now)
            controller.probes = ["test": probe]
            precondition(controller.testSummary(now: now) == sut.tr("mac.notification_test_waiting"))
            precondition(controller.testSummary(now: now + 20) == sut.tr("mac.notification_test_missed"))
            probe.detectedAt = now; probe.bodyMatched = true; probe.forwardingResult = .relayAccepted
            controller.probes = ["test": probe]
            precondition(controller.testSummary(now: now) == sut.tr("mac.notification_test_detected_local"))
            let newChoice = sut.tr("mac.notification_recipient_mismatch_help")
            precondition(!newChoice.isEmpty && !newChoice.hasPrefix("mac."))
            precondition(NotificationStatus.recipientUnverified.helpKey == "mac.notification_recipient_mismatch_help")
            precondition(NotificationStatus.recipientUnverified.indicator == .attention)
            for state in NotificationStatus.allCases + [.permission, .recipientMismatch, .recipientUnverified, .conversationUnavailable,
                                                         .recipientMismatch, .stopped, .expiredFailed, .ready] {
                controller.displayStatus(state, trusted: state != .permission)
                sut.window.contentView!.layoutSubtreeIfNeeded()
                sut.stack.layoutSubtreeIfNeeded()
                let title = controller.connectionLabel
                precondition(title.stringValue == sut.tr(state.titleKey) && !title.stringValue.hasPrefix("mac."))
                precondition(controller.permissionButton?.isHidden == (state != .permission))
                let secondary = controller.latestLabel!
                precondition(secondary.isHidden == !(latest + upgrading).contains(state))
                precondition(secondary.stringValue == (state.latestKey(stage: nil).map { sut.tr($0) } ?? ""))
                precondition(help.isHidden == (state.helpKey == nil))
                precondition((help.stringValue == newChoice) == (state == .recipientMismatch || state == .recipientUnverified))
                precondition(controller.sharingIntentID == choice && controller.shareAllNotifications == enabled && controller.paused == paused)
                precondition(help.stringValue.contains("Dot Link.app") == (state == .permission))
                precondition(help.stringValue.contains("−") == (state == .permission))
                precondition((state.indicator == .ready) == (state == .ready || state == .latestConfirmed))
                for field in [title, help, secondary, controller.testLabel!, controller.stateLabel] where !field.isHidden {
                    let bounds = NSRect(x: 0, y: 0, width: field.frame.width, height: 1000)
                    let required = field.cell!.cellSize(forBounds: bounds)
                    precondition(field.frame.width > 0 && field.frame.width <= 580 - 64 &&
                                 required.height <= field.frame.height + 1,
                                 "\(language) \(state) \(field.frame.size) needs \(required)")
                }
            }
        }
        controller.detailsVisible = false; controller.probes = [:]; controller.registrations = []
        sut.showingNotifications = false
        sut.window.setContentSize(size)
        sut.language = originalLanguage
        controller.updateState()
        print("PASS: notification status and guidance fit the Mac settings window in all languages")
    }

    func checkInitialDiscoveryTimeout() {
        let originalLanguage = sut.language
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        sut.reportPasteboard = { pasteboard }
        for step in ["install", "pair", "networkConflict", "appLocation"] {
            sut.state = ["step": step]
            sut.render()
            precondition(!buttons(sut.stack).contains { $0.title == sut.tr("mac.copy_report_code") })
        }
        sut.appLocationValidated = true
        sut.appLocationReady = true
        sut.busy = true
        sut.currentAction = "update-recover"
        sut.receive(["kind": "error", "code": "STARTUP_DISCOVERY_TIMEOUT", "detail": "/Users/example/private"])
        precondition(!sut.busy && !sut.appLocationReady && sut.step == "startupCheck")
        for language in Localization.shared.languages {
            pasteboard.clearContents()
            precondition(pasteboard.setString("keep until clicked", forType: .string))
            let untouched = pasteboard.changeCount
            sut.language = language
            sut.render()
            precondition(labels(sut.stack).contains { $0.contains("STARTUP_DISCOVERY_TIMEOUT") })
            let controls = buttons(sut.stack)
            let retry = controls.first { $0.title == sut.tr("mac.check_again") }!
            let copy = controls.first { $0.title == sut.tr("mac.copy_report_code") }!
            precondition(retry.isEnabled && retry.keyEquivalent == "\r" && copy.isEnabled && copy.keyEquivalent.isEmpty)
            let row = retry.superview as! NSStackView
            precondition(row === copy.superview && row.orientation == .horizontal && row.fittingSize.width <= 580 - 64)
            precondition(pasteboard.changeCount == untouched)
            copy.performClick(nil)
            precondition(pasteboard.string(forType: .string) == "Dot Link 1.2.3 (1) / STARTUP_DISCOVERY_TIMEOUT")
            precondition(copy.title == sut.tr("mac.report_code_copied") && retry.isEnabled)
        }
        precondition(StartupDiscoveryReport.text(version: "1.2.3\n", build: "1") == nil)
        precondition(StartupDiscoveryReport.text(version: "1.2.3", build: "user@example.test") == nil)
        sut.inspect()
        precondition(!sut.busy && sut.helper == nil, "A refresh must not skip startup recovery")
        precondition(sut.terminationReply(for: nil) == .terminateNow && !sut.quitting)
        sut.language = originalLanguage
        sut.currentAction = ""
        sut.messageRecord = nil
    }

    func checkSetupSupportPanel() {
        let saved = sut.state, language = sut.language, checked = sut.lastChecked
        let action = sut.currentAction, health = sut.healthState
        let pasteboard = NSPasteboard.withUniqueName()
        defer {
            sut.state = saved; sut.busy = false; sut.lastChecked = checked; sut.language = language
            sut.currentAction = action; sut.healthState = health
            sut.reportPasteboard = { .general }; pasteboard.releaseGlobally()
        }
        sut.language = "fr"
        sut.receive(["kind":"result", "step":"pair", "installed":true, "evenPairingKnown":false, "evenPaired":false,
                     "subscriptionCheck":"active", "lifecycleStopped":false, "privateField":"private fixture"])
        let setupCheckedAt = sut.lastChecked
        sut.currentAction = "health"
        sut.receive(["kind":"error", "code":"HEALTH_NETWORK_UNAVAILABLE"])
        precondition(sut.healthState["status"] as? String == "HEALTH_NETWORK_UNAVAILABLE" && sut.lastChecked == setupCheckedAt)
        sut.reportPasteboard = { pasteboard }
        func reportText(_ view: NSView) -> NSTextView? {
            if let text = view as? NSTextView { return text }
            return view.subviews.lazy.compactMap(reportText).first
        }
        for (fromSettings, busy) in [(false, false), (true, false), (false, true)] {
            sut.busy = busy
            sut.updateMenu()
            let menu = sut.statusItem.menu!
            let item = menu.item(withTitle: sut.tr("mac.setup_support_status"))!
            precondition(item.isEnabled && item.action == #selector(SetupApp.showSupportStatus))
            pasteboard.clearContents(); pasteboard.setString("unchanged until Copy", forType:.string)
            let before = pasteboard.changeCount
            var displayed: String?
            let timer = Timer(timeInterval:0.05, repeats:true) { [self] timer in
                guard let view = NSApp.modalWindow?.contentView, let text = reportText(view) else { return }
                timer.invalidate()
                precondition(!text.isEditable && text.isSelectable && pasteboard.changeCount == before)
                displayed = text.string
                let json = try! JSONSerialization.jsonObject(with: Data(text.string.utf8)) as! [String:Any]
                precondition(json["next"] as? String == (busy ? "wait-for-current-operation" : "recheck-saved-pairing"))
                precondition(json["macControl"] as? String == (busy ? nil : sut.tr("mac.refresh_status")))
                precondition((json["observedAt"] != nil) == !busy && !text.string.contains("private fixture"))
                let choice = buttons(view).first { $0.title == sut.tr(busy ? "mac.update_progress_close" : "mac.copy") }!
                choice.performClick(nil)
            }
            RunLoop.main.add(timer, forMode:.modalPanel)
            if fromSettings {
                sut.showingDetails = true
                sut.render()
                let button = buttons(sut.stack).first { $0.title == sut.tr("mac.setup_support_status") }!
                button.performClick(nil)
                sut.showingDetails = false
                sut.render()
            } else {
                menu.performActionForItem(at: menu.index(of:item))
            }
            precondition(displayed != nil)
            precondition(pasteboard.string(forType:.string) == (busy ? "unchanged until Copy" : displayed))
        }
        print("PASS: setup window and menu open the same report; idle/busy, prior health error, French control and exact Copy verified")
    }

    func checkReconnectMenu() {
        let connected = sut.state
        defer { sut.state = connected; sut.busy = false }
        func resumeItem() -> NSMenuItem {
            sut.updateMenu()
            return sut.statusItem.menu!.item(withTitle: sut.tr("mac.resume"))!
        }
        precondition(!resumeItem().isEnabled)
        sut.state["step"] = "reconnecting"
        sut.state["servicesConfigured"] = true
        sut.state["device"] = false
        sut.render()
        let repair = resumeItem()
        precondition(repair.isEnabled && repair.action == #selector(SetupApp.menuResume))
        precondition(!buttons(sut.stack).contains { $0.title == sut.tr("mac.start_relay") })
        sut.busy = true
        precondition(!resumeItem().isEnabled)
    }

    func renderLanguages() {
        for language in Localization.shared.languages {
            sut.language = language; sut.render()
            sut.window.contentView!.layoutSubtreeIfNeeded()
            let text = labels(sut.stack)
            precondition(text.contains(sut.tr("mac.quit_still_open")))
            precondition(text.contains(where: { $0.contains(original.path) }))
            precondition(!text.contains(where: { $0.hasPrefix("mac.") }))
            let retry = buttons(sut.stack).first { $0.title == sut.tr("mac.quit_retry") }
            precondition(retry?.isEnabled == true && retry?.keyEquivalent == "\r")
            if let destination = ProcessInfo.processInfo.environment["QUIT_FIXTURE_IMAGES"],
               let bitmap = sut.stack.bitmapImageRepForCachingDisplay(in: sut.stack.bounds) {
                sut.stack.cacheDisplay(in: sut.stack.bounds, to: bitmap)
                try! bitmap.representation(using: .png, properties: [:])!.write(to:
                    URL(fileURLWithPath: destination).appendingPathComponent(language + ".png"))
            }
        }
        sut.language = "en"
        sut.showingDetails = true; sut.render()
        precondition(labels(sut.stack).contains(sut.tr("mac.advanced_settings")), "Recovery must not hide existing settings")
        precondition(sut.quitFailure != nil, "Opening settings must not claim the stop succeeded")
        sut.showingDetails = false; sut.render()
    }
    func labels(_ view: NSView) -> [String] {
        (view as? NSTextField).map { [$0.stringValue] } ?? view.subviews.flatMap(labels)
    }
    func buttons(_ view: NSView) -> [NSButton] {
        (view as? NSButton).map { [$0] } ?? view.subviews.flatMap(buttons)
    }
    #endif

    func applicationWillTerminate(_ notification: Notification) {
        precondition(phase == 5 && sut.allowTermination)
        try! "GUI exited after quitReady".write(to: root.appendingPathComponent("gui-exited"), atomically: true, encoding: .utf8)
        UserDefaults.standard.removePersistentDomain(forName: Bundle.main.bundleIdentifier!)
        print("PASS: real SetupApp quit waits for confirmed stop; restored bundle permits GUI exit")
    }
}
let app = NSApplication.shared
let fixture = QuitFixture()
app.delegate = fixture
app.run()
