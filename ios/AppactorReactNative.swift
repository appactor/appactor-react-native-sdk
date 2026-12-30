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
        "set_permission_handler_enabled",
        "complete_permission_request",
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
        case permission
        case urlOpener
        case identityTokenProvider
    }

    private struct UnregisterResult {
        let shouldStopEventListening: Bool
        let shouldDisableIdentityTokenProvider: Bool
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
    private static var permissionOwner: WeakInstance?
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
        actionOwners = actionOwners.filter { $0.value.value != nil && $0.value.id != id }
        if permissionOwner?.value == nil || permissionOwner?.id == id {
            permissionOwner = nil
        }
        if urlOpenerOwner?.value == nil || urlOpenerOwner?.id == id {
            urlOpenerOwner = nil
        }
        var shouldDisableIdentityTokenProvider = false
        if let owner = identityTokenProviderOwner {
            if owner.id == id {
                identityTokenProviderOwner = nil
                shouldDisableIdentityTokenProvider = true
            } else if owner.value == nil {
                identityTokenProviderOwner = nil
            }
        }
        guard liveInstances.isEmpty else {
            return UnregisterResult(
                shouldStopEventListening: false,
                shouldDisableIdentityTokenProvider: shouldDisableIdentityTokenProvider
            )
        }
        var shouldStopListening = false
        if AppActorPlugin.shared.delegate === eventRelay {
            AppActorPlugin.shared.delegate = nil
            shouldStopListening = true
        }
        if AppActorUIPlugin.shared.delegate === eventRelay {
            AppActorUIPlugin.shared.delegate = nil
        }
        return UnregisterResult(
            shouldStopEventListening: shouldStopListening,
            shouldDisableIdentityTokenProvider: shouldDisableIdentityTokenProvider
        )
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
            actionOwners[name] = WeakInstance(owner)
            stateLock.unlock()
            return .forward(.action(name))

        case "unregister_screen_action":
            guard let name = trimmedActionName(from: payload) else {
                return .forward(nil)
            }
            stateLock.lock()
            if let current = actionOwners[name]?.value, current !== owner {
                stateLock.unlock()
                return .shortCircuit(successTrueEnvelope)
            }
            actionOwners.removeValue(forKey: name)
            stateLock.unlock()
            return .forward(nil)

        case "set_permission_handler_enabled":
            guard let enabled = strictBool(named: "enabled", from: payload) else {
                return .forward(nil)
            }
            stateLock.lock()
            if enabled {
                permissionOwner = WeakInstance(owner)
                stateLock.unlock()
                return .forward(.permission)
            }
            if let current = permissionOwner?.value, current !== owner {
                stateLock.unlock()
                return .shortCircuit(successTrueEnvelope)
            }
            permissionOwner = nil
            stateLock.unlock()
            return .forward(nil)

        case "set_url_opener_enabled":
            guard let enabled = strictBool(named: "enabled", from: payload) else {
                return .forward(nil)
            }
            stateLock.lock()
            if enabled {
                urlOpenerOwner = WeakInstance(owner)
                stateLock.unlock()
                return .forward(.urlOpener)
            }
            if let current = urlOpenerOwner?.value, current !== owner {
                stateLock.unlock()
                return .shortCircuit(successTrueEnvelope)
            }
            urlOpenerOwner = nil
            stateLock.unlock()
            return .forward(nil)

        case "set_identity_token_provider_enabled":
            guard let enabled = strictBool(named: "enabled", from: payload) else {
                return .forward(nil)
            }
            stateLock.lock()
            if enabled {
                identityTokenProviderOwner = WeakInstance(owner)
                stateLock.unlock()
                return .forward(.identityTokenProvider)
            }
            if let current = identityTokenProviderOwner?.value, current !== owner {
                stateLock.unlock()
                return .shortCircuit(successTrueEnvelope)
            }
            identityTokenProviderOwner = nil
            stateLock.unlock()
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
        case .permission:
            if permissionOwner?.id == ownerId {
                permissionOwner = nil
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
        case "screen_action_requested":
            guard let name = trimmedActionName(from: jsonString) else { return }
            stateLock.lock()
            let target = actionOwners[name]?.value
            if target == nil {
                actionOwners.removeValue(forKey: name)
            }
            stateLock.unlock()
            target?.forwardEvent(name: eventName, json: jsonString)
        case "screen_permission_requested":
            stateLock.lock()
            let target = permissionOwner?.value
            if target == nil {
                permissionOwner = nil
            }
            stateLock.unlock()
            target?.forwardEvent(name: eventName, json: jsonString)
        case "screen_url_open_requested":
            stateLock.lock()
            let target = urlOpenerOwner?.value
            if target == nil {
                urlOpenerOwner = nil
            }
            stateLock.unlock()
            target?.forwardEvent(name: eventName, json: jsonString)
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

        guard result.shouldDisableIdentityTokenProvider || result.shouldStopEventListening else {
            return
        }
        Task { @MainActor in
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
        let decision = Self.prepareOwnershipCall(method: method, payload: payload, owner: self)
        if case let .shortCircuit(response) = decision {
            runOnMainActor { resolve(response) }
            return
        }
        let claim: OwnershipClaim?
        if case let .forward(pendingClaim) = decision {
            claim = pendingClaim
        } else {
            claim = nil
        }
        Task { @MainActor in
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
            guard let self else { return }
            let event = ["name": eventName, "json": jsonString]
            if self.events.receive(event) {
                self.sendEvent(withName: "appactor_event", body: event)
            }
        }
    }
}
