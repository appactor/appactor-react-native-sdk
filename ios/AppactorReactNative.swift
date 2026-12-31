import Foundation
import React
import AppActorPlugin

@objc(AppactorReactNative)
final class AppactorReactNative: RCTEventEmitter {
    private static let uiMethods: Set<String> = [
        "get_ui_bridge_info",
        "check_ui_capabilities",
        "configure_ui",
        "preload_placement",
        "present_placement",
        "present_preview",
        "dismiss_screen",
        "register_screen_action",
        "unregister_screen_action",
        "complete_screen_action",
        "set_url_opener_enabled",
        "complete_url_open",
        "recover_presentation",
    ]

    private final class WeakInstance {
        let id: ObjectIdentifier
        weak var value: AppactorReactNative?

        init(_ instance: AppactorReactNative) {
            self.id = ObjectIdentifier(instance)
            self.value = instance
        }
    }

    private enum OwnershipClaim {
        case action(String)
        case urlOpener
        case identityTokenProvider
    }

    private struct UnregisterResult {
        var actionNames: [String] = []
        var shouldDisableUrlOpener = false
        var shouldDisableIdentityTokenProvider = false
        var shouldStopEventListening = false
    }

    private enum OwnershipDecision {
        case shortCircuit(String)
        case forward(OwnershipClaim?)
    }

    private final class EventRelay: NSObject, AppActorPluginDelegate, AppActorUIPluginDelegate {
        func appActorPlugin(
            _ plugin: AppActorPlugin,
            didReceiveEvent eventName: String,
            withJson jsonString: String
        ) {
            AppactorReactNative.deliverEvent(name: eventName, json: jsonString)
        }

        func appActorUIPlugin(
            _ plugin: AppActorUIPlugin,
            didReceiveEvent eventName: String,
            withJson jsonString: String
        ) {
            AppactorReactNative.deliverEvent(name: eventName, json: jsonString)
        }
    }

    private static let successTrueEnvelope = #"{"success":true}"#
    private static let stateLock = NSLock()
    private static let eventRelay = EventRelay()
    private static var liveInstances: [WeakInstance] = []
    private static var actionOwners: [String: WeakInstance] = [:]
    private static var urlOpenerOwner: WeakInstance?
    private static var identityTokenProviderOwner: WeakInstance?

    private var isTornDown = false
    @MainActor private var events = StartupEvents()

    private func runOnMainActor(_ block: @escaping @MainActor () -> Void) {
        Task { @MainActor in
            block()
        }
    }

    private static func registerInstance(_ instance: AppactorReactNative) {
        stateLock.lock()
        defer { stateLock.unlock() }
        let id = ObjectIdentifier(instance)
        liveInstances.removeAll { $0.value == nil || $0.id == id }
        liveInstances.append(WeakInstance(instance))
        AppActorPlugin.shared.delegate = eventRelay
        AppActorUIPlugin.shared.delegate = eventRelay
    }

    private static func unregisterInstanceLocked(id: ObjectIdentifier) -> UnregisterResult {
        liveInstances.removeAll { $0.value == nil || $0.id == id }
        var result = UnregisterResult()
        // A weak reference can already be nil when deinit runs. Keep the owner ID.
        result.actionNames = actionOwners.compactMap { name, owner in
            owner.id == id || owner.value == nil ? name : nil
        }
        for name in result.actionNames {
            actionOwners.removeValue(forKey: name)
        }
        if let owner = urlOpenerOwner, owner.id == id || owner.value == nil {
            urlOpenerOwner = nil
            result.shouldDisableUrlOpener = true
        }
        if let owner = identityTokenProviderOwner {
            if owner.id == id {
                identityTokenProviderOwner = nil
                result.shouldDisableIdentityTokenProvider = true
            } else if owner.value == nil {
                identityTokenProviderOwner = nil
            }
        }
        guard liveInstances.isEmpty else { return result }
        if AppActorPlugin.shared.delegate === eventRelay {
            AppActorPlugin.shared.delegate = nil
            result.shouldStopEventListening = true
        }
        if AppActorUIPlugin.shared.delegate === eventRelay {
            AppActorUIPlugin.shared.delegate = nil
        }
        return result
    }

    private static func shouldDisableIdentityTokenProvider() -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        if identityTokenProviderOwner?.value == nil {
            identityTokenProviderOwner = nil
        }
        return identityTokenProviderOwner == nil
    }

    private static func shouldStopEventListening() -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        liveInstances.removeAll { $0.value == nil }
        return liveInstances.isEmpty && AppActorPlugin.shared.delegate == nil
    }

    private static func prepareOwnershipCall(
        method: String,
        payload: String,
        owner: AppactorReactNative
    ) -> OwnershipDecision {
        switch method {
        case "register_screen_action":
            guard let name = trimmedActionName(from: payload) else {
                return .forward(nil)
            }
            stateLock.lock()
            defer { stateLock.unlock() }
            guard !owner.isTornDown else { return .shortCircuit(successTrueEnvelope) }
            actionOwners[name] = WeakInstance(owner)
            return .forward(.action(name))

        case "unregister_screen_action":
            guard let name = trimmedActionName(from: payload) else {
                return .forward(nil)
            }
            stateLock.lock()
            defer { stateLock.unlock() }
            guard !owner.isTornDown else { return .shortCircuit(successTrueEnvelope) }
            if let current = actionOwners[name]?.value, current !== owner {
                return .shortCircuit(successTrueEnvelope)
            }
            actionOwners.removeValue(forKey: name)
            return .forward(nil)

        case "set_url_opener_enabled":
            guard let enabled = strictBool(named: "enabled", from: payload) else {
                return .forward(nil)
            }
            stateLock.lock()
            defer { stateLock.unlock() }
            guard !owner.isTornDown else { return .shortCircuit(successTrueEnvelope) }
            if enabled {
                urlOpenerOwner = WeakInstance(owner)
                return .forward(.urlOpener)
            }
            if let current = urlOpenerOwner?.value, current !== owner {
                return .shortCircuit(successTrueEnvelope)
            }
            urlOpenerOwner = nil
            return .forward(nil)

        case "set_identity_token_provider_enabled":
            guard let enabled = strictBool(named: "enabled", from: payload) else {
                return .forward(nil)
            }
            stateLock.lock()
            defer { stateLock.unlock() }
            guard !owner.isTornDown else { return .shortCircuit(successTrueEnvelope) }
            if enabled {
                identityTokenProviderOwner = WeakInstance(owner)
                return .forward(.identityTokenProvider)
            }
            if let current = identityTokenProviderOwner?.value, current !== owner {
                return .shortCircuit(successTrueEnvelope)
            }
            identityTokenProviderOwner = nil
            return .forward(nil)

        default:
            return .forward(nil)
        }
    }

    private static func finishOwnershipCall(
        _ claim: OwnershipClaim,
        ownerId: ObjectIdentifier,
        response: String
    ) {
        guard isErrorEnvelope(response) else { return }
        stateLock.lock()
        defer { stateLock.unlock() }
        switch claim {
        case let .action(name):
            if actionOwners[name]?.id == ownerId {
                actionOwners.removeValue(forKey: name)
            }
        case .urlOpener:
            if urlOpenerOwner?.id == ownerId {
                urlOpenerOwner = nil
            }
        case .identityTokenProvider:
            if identityTokenProviderOwner?.id == ownerId {
                identityTokenProviderOwner = nil
            }
        }
    }

    private static func deliverEvent(name eventName: String, json jsonString: String) {
        switch eventName {
        case "screen_action_requested", "screen_url_open_requested":
            let target: AppactorReactNative?
            if eventName == "screen_action_requested" {
                let name = trimmedActionName(from: jsonString)
                target = stateLock.withLock { name.flatMap { actionOwners[$0]?.value } }
            } else {
                target = stateLock.withLock { urlOpenerOwner?.value }
            }
            guard let target else {
                completeUnavailable(name: eventName, json: jsonString)
                return
            }
            target.forwardEvent(name: eventName, json: jsonString)
        case "identity_token_requested":
            stateLock.lock()
            let target = identityTokenProviderOwner?.value
            if target == nil {
                identityTokenProviderOwner = nil
            }
            stateLock.unlock()
            target?.forwardEvent(name: eventName, json: jsonString)
        default:
            stateLock.lock()
            let targets = liveInstances.compactMap(\.value)
            liveInstances.removeAll { $0.value == nil }
            stateLock.unlock()
            for target in targets {
                target.forwardEvent(name: eventName, json: jsonString)
            }
        }
    }

    private static func completeUnavailable(name: String, json: String) {
        guard name == "screen_action_requested" || name == "screen_url_open_requested",
              let request = parseJsonObject(json),
              let callId = request["call_id"] as? String else { return }
        var reply: [String: Any] = ["call_id": callId]
        let method: String
        if name == "screen_action_requested" {
            method = "complete_screen_action"
            if let actionId = request["action_id"] as? String { reply["action_id"] = actionId }
            reply["status"] = "unavailable"
        } else {
            method = "complete_url_open"
            reply["opened"] = false
        }
        guard let payload = encodeJsonObject(reply) else { return }
        Task { @MainActor in
            _ = await AppActorUIPlugin.shared.execute(method: method, withJson: payload)
        }
    }

    private static func encodeJsonObject(_ object: [String: Any]) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: object) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func parseJsonObject(_ json: String) -> [String: Any]? {
        guard let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        return object
    }

    private static func trimmedActionName(from json: String) -> String? {
        guard let raw = parseJsonObject(json)?["name"] as? String else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private static func strictBool(named key: String, from json: String) -> Bool? {
        guard let value = parseJsonObject(json)?[key] as? NSNumber,
              CFGetTypeID(value) == CFBooleanGetTypeID() else {
            return nil
        }
        return value.boolValue
    }

    private static func isErrorEnvelope(_ response: String) -> Bool {
        guard let error = parseJsonObject(response)?["error"] else { return false }
        return !(error is NSNull)
    }

    override init() {
        super.init()
        Self.registerInstance(self)
        runOnMainActor {
            AppActorPlugin.shared.startEventListening()
        }
    }

    override func invalidate() {
        tearDown()
        super.invalidate()
    }

    deinit {
        tearDown()
    }

    private func tearDown() {
        Self.stateLock.lock()
        guard !isTornDown else {
            Self.stateLock.unlock()
            return
        }
        isTornDown = true
        let result = Self.unregisterInstanceLocked(id: ObjectIdentifier(self))
        Self.stateLock.unlock()

        guard !result.actionNames.isEmpty || result.shouldDisableUrlOpener ||
              result.shouldDisableIdentityTokenProvider || result.shouldStopEventListening else { return }
        Task { @MainActor in
            // A replacement bridge may have claimed a handler before this task runs.
            for name in result.actionNames {
                guard Self.stateLock.withLock({ Self.actionOwners[name] == nil }),
                      let payload = Self.encodeJsonObject(["name": name]) else { continue }
                _ = await AppActorUIPlugin.shared.execute(method: "unregister_screen_action", withJson: payload)
            }
            if result.shouldDisableUrlOpener, Self.stateLock.withLock({ Self.urlOpenerOwner == nil }) {
                _ = await AppActorUIPlugin.shared.execute(
                    method: "set_url_opener_enabled",
                    withJson: #"{"enabled":false}"#
                )
            }
            if result.shouldDisableIdentityTokenProvider,
               Self.shouldDisableIdentityTokenProvider() {
                _ = await AppActorPlugin.shared.execute(
                    method: "set_identity_token_provider_enabled",
                    withJson: #"{"enabled":false}"#
                )
            }
            if result.shouldStopEventListening, Self.shouldStopEventListening() {
                AppActorPlugin.shared.stopEventListening()
            }
        }
    }

    override static func requiresMainQueueSetup() -> Bool {
        true
    }

    override func supportedEvents() -> [String]! {
        ["appactor_event"]
    }

    override func startObserving() {
        runOnMainActor { [weak self] in
            guard let self else { return }
            for event in self.events.start() {
                self.sendEvent(withName: "appactor_event", body: event)
            }
            AppActorPlugin.shared.startEventListening()
        }
    }

    override func stopObserving() {
        runOnMainActor { [weak self] in self?.events.stop() }
    }

    @objc(execute:payload:resolve:reject:)
    func execute(
        _ method: String,
        payload: String,
        resolve: @escaping RCTPromiseResolveBlock,
        reject: @escaping RCTPromiseRejectBlock
    ) {
        Task { @MainActor in
            let decision = Self.prepareOwnershipCall(method: method, payload: payload, owner: self)
            let claim: OwnershipClaim?
            switch decision {
            case let .shortCircuit(response):
                resolve(response)
                return
            case let .forward(pendingClaim):
                claim = pendingClaim
            }
            let response: String
            if Self.uiMethods.contains(method) {
                response = await AppActorUIPlugin.shared.execute(method: method, withJson: payload)
            } else {
                response = await AppActorPlugin.shared.execute(method: method, withJson: payload)
            }
            if let claim {
                Self.finishOwnershipCall(claim, ownerId: ObjectIdentifier(self), response: response)
            }
            self.runOnMainActor { resolve(response) }
        }
    }

    private func forwardEvent(name eventName: String, json jsonString: String) {
        runOnMainActor { [weak self] in
            guard let self, Self.stateLock.withLock({ !self.isTornDown }) else {
                Self.completeUnavailable(name: eventName, json: jsonString)
                return
            }
            let event = ["name": eventName, "json": jsonString]
            switch self.events.receive(event) {
            case .emit:
                self.sendEvent(withName: "appactor_event", body: event)
            case .buffered:
                return
            case .dropped:
                Self.completeUnavailable(name: eventName, json: jsonString)
            }
        }
    }
}
