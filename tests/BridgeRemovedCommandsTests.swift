// Verifies AppactorReactNative.execute against the real AppActorPlugin native router.
// Run against the pinned remote tag (CI default):
//   bash tests/run-bridge-tests.sh
// Or against a local appactor-ios-sdk checkout:
//   APPACTOR_IOS_PATH=../appactor-ios-sdk bash tests/run-bridge-tests.sh
// Pass RUN_IOS_SIMULATOR=1 to also run on an available iOS Simulator via xcodebuild.
import XCTest
import AppActorPlugin
@testable import AppactorReactNative

final class BridgeRemovedCommandsTests: XCTestCase {
    private static let removedCommands = [
        "update_attribution",
        "set_push_token",
        "collect_iab_tcf_consent",
        "collect_attribution_from_url",
        "set_ad_consent",
        "enable_install_referrer",
    ]

    private func execute(
        _ module: AppactorReactNative,
        method: String,
        payload: String = "{}"
    ) throws -> [String: Any] {
        let done = expectation(description: "execute \(method)")
        var response: String?
        module.execute(
            method,
            payload: payload,
            resolve: { value in
                response = value as? String
                done.fulfill()
            },
            reject: { code, message, _ in
                XCTFail("Unexpected reject for \(method): \(code ?? "") \(message ?? "")")
                done.fulfill()
            }
        )
        wait(for: [done], timeout: 5)
        let json = try XCTUnwrap(response, "Expected JSON envelope string for \(method)")
        return try XCTUnwrap(
            try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
            "Expected JSON object envelope for \(method)"
        )
    }

    func testSdkVersionResolvesWithSuccessEnvelope() throws {
        let module = AppactorReactNative()
        let envelope = try execute(module, method: "get_sdk_version")
        let version = try XCTUnwrap(envelope["success"] as? String)
        XCTAssertFalse(version.isEmpty)
        XCTAssertNil(envelope["error"])
    }

    func testRemovedIntegrationCommandsReturnUnknownMethodError() throws {
        let module = AppactorReactNative()
        for method in Self.removedCommands {
            let envelope = try execute(module, method: method)
            let error = try XCTUnwrap(
                envelope["error"] as? [String: Any],
                "Expected error envelope for \(method)"
            )
            XCTAssertEqual(error["code"] as? Int, 1003, "Expected 1003 for \(method)")
            XCTAssertNil(envelope["success"], "Unexpected success envelope for \(method)")
        }
    }

    func testAppleSearchAdsCommandsRemainRegistered() throws {
        let module = AppactorReactNative()
        for method in ["enable_apple_search_ads_tracking", "get_asa_diagnostics"] {
            let envelope = try execute(module, method: method)
            let error = envelope["error"] as? [String: Any]
            XCTAssertNotEqual(error?["code"] as? Int, 1003, "\(method) must remain registered")
        }
    }

    func testIntegrationCommandsAreRegisteredAndRejectDisallowedIdentifiers() throws {
        let module = AppactorReactNative()
        let integrationCalls: [(String, String)] = [
            ("set_integration_consent", #"{"purpose":"attribution","decision":"granted"}"#),
            ("set_integration_identifier", #"{"identifier":"appsflyer_id","value":"af123"}"#),
            ("set_integration_identifiers", #"{"identifiers":{"appsflyer_id":"af123"}}"#),
            ("clear_integration_identifier", #"{"identifier":"appsflyer_id"}"#),
            ("collect_device_identifiers", "{}"),
        ]
        for (method, payload) in integrationCalls {
            let envelope = try execute(module, method: method, payload: payload)
            let error = envelope["error"] as? [String: Any]
            XCTAssertNotEqual(error?["code"] as? Int, 1003, "\(method) must be registered")
        }

        let disallowedPayloads = [
            #"{"identifier":"gps_adid","value":"123e4567-e89b-12d3-a456-426614174000"}"#,
            #"{"identifier":"meta_external_id","value":"srv_123"}"#,
        ]
        for payload in disallowedPayloads {
            let envelope = try execute(module, method: "set_integration_identifier", payload: payload)
            let error = try XCTUnwrap(envelope["error"] as? [String: Any], "Expected error for \(payload)")
            XCTAssertEqual(error["code"] as? Int, 1002, "Expected 1002 for \(payload)")
        }
    }

    func testUiBridgeMethodsRouteToUIPlugin() throws {
        let module = AppactorReactNative()
        let infoEnvelope = try execute(module, method: "get_ui_bridge_info")
        let info = try XCTUnwrap(infoEnvelope["success"] as? [String: Any])
        XCTAssertEqual(info["contract_version"] as? Int, 1)
        XCTAssertEqual(info["platform"] as? String, "ios")
        XCTAssertNil(infoEnvelope["error"])

        let capEnvelope = try execute(
            module,
            method: "check_ui_capabilities",
            payload: #"{"required":["modal_presentation","preview_presentation"]}"#
        )
        let cap = try XCTUnwrap(capEnvelope["success"] as? [String: Any])
        XCTAssertEqual(cap["supported"] as? Bool, true)
        XCTAssertEqual(cap["missing"] as? [String], [])
        XCTAssertNil(capEnvelope["error"])
    }

    private func drainMainActor() {
        let done = expectation(description: "drain main actor")
        Task { @MainActor in
            await Task.yield()
            Task { @MainActor in
                await Task.yield()
                done.fulfill()
            }
        }
        wait(for: [done], timeout: 5)
    }

    func testUiPluginDelegateOwnershipSurvivesBridgeReload() {
        var first: AppactorReactNative? = AppactorReactNative()
        let relay = AppActorUIPlugin.shared.delegate
        XCTAssertNotNil(relay)

        var second: AppactorReactNative? = AppactorReactNative()
        XCTAssertTrue(AppActorUIPlugin.shared.delegate === relay)

        // Deallocating the older bridge must keep the shared relay active for the survivor.
        XCTAssertNotNil(first)
        first = nil
        XCTAssertTrue(AppActorUIPlugin.shared.delegate === relay)

        XCTAssertNotNil(second)
        second = nil
        XCTAssertNil(AppActorUIPlugin.shared.delegate)
    }

    func testSurvivingBridgeRegainsDelegatesWhenNewerBridgeDeallocates() {
        var first: AppactorReactNative? = AppactorReactNative()
        let coreRelay = AppActorPlugin.shared.delegate
        let uiRelay = AppActorUIPlugin.shared.delegate
        XCTAssertNotNil(coreRelay)
        XCTAssertNotNil(uiRelay)
        XCTAssertTrue(coreRelay === uiRelay)

        var second: AppactorReactNative? = AppactorReactNative()
        XCTAssertTrue(AppActorPlugin.shared.delegate === coreRelay)
        XCTAssertTrue(AppActorUIPlugin.shared.delegate === uiRelay)

        // Deallocating the newer bridge must keep the shared fan-out relay active while the first survives.
        XCTAssertNotNil(second)
        second = nil
        XCTAssertTrue(AppActorPlugin.shared.delegate === coreRelay)
        XCTAssertTrue(AppActorUIPlugin.shared.delegate === uiRelay)

        XCTAssertNotNil(first)
        first = nil
        XCTAssertNil(AppActorPlugin.shared.delegate)
        XCTAssertNil(AppActorUIPlugin.shared.delegate)
    }

    func testMultiBridgeFanOutAndScopedActionOwnership() throws {
        let first = AppactorReactNative()
        let second = AppactorReactNative()
        first.startObserving()
        second.startObserving()
        drainMainActor()

        let screenEventJson = #"{"event":"dismissed","screen_id":"s1"}"#
        AppActorUIPlugin.shared.delegate?.appActorUIPlugin(
            AppActorUIPlugin.shared,
            didReceiveEvent: "screen_event",
            withJson: screenEventJson
        )
        drainMainActor()

        let firstScreenEvents = first.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
            $0["name"] == "screen_event"
        }
        let secondScreenEvents = second.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
            $0["name"] == "screen_event"
        }
        XCTAssertEqual(firstScreenEvents.count, 1)
        XCTAssertEqual(secondScreenEvents.count, 1)
        XCTAssertEqual(firstScreenEvents.first?["json"], screenEventJson)
        XCTAssertEqual(secondScreenEvents.first?["json"], screenEventJson)

        let registerEnvelope = try execute(first, method: "register_screen_action", payload: #"{"name":"share"}"#)
        XCTAssertEqual(registerEnvelope["success"] as? Bool, true)

        let actionJson1 = #"{"name":"share","call_id":"c1"}"#
        AppActorUIPlugin.shared.delegate?.appActorUIPlugin(
            AppActorUIPlugin.shared,
            didReceiveEvent: "screen_action_requested",
            withJson: actionJson1
        )
        drainMainActor()

        let firstActionsAfterClaim = first.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
            $0["name"] == "screen_action_requested"
        }
        let secondActionsAfterClaim = second.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
            $0["name"] == "screen_action_requested"
        }
        XCTAssertEqual(firstActionsAfterClaim.count, 1)
        XCTAssertEqual(firstActionsAfterClaim.first?["json"], actionJson1)
        XCTAssertEqual(secondActionsAfterClaim.count, 0)

        let unregisterBySecond = try execute(second, method: "unregister_screen_action", payload: #"{"name":"share"}"#)
        XCTAssertEqual(unregisterBySecond["success"] as? Bool, true)

        let actionJson2 = #"{"name":"share","call_id":"c2"}"#
        AppActorUIPlugin.shared.delegate?.appActorUIPlugin(
            AppActorUIPlugin.shared,
            didReceiveEvent: "screen_action_requested",
            withJson: actionJson2
        )
        drainMainActor()

        let firstActionsAfterOtherUnregister = first.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
            $0["name"] == "screen_action_requested"
        }
        let secondActionsAfterOtherUnregister = second.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
            $0["name"] == "screen_action_requested"
        }
        XCTAssertEqual(firstActionsAfterOtherUnregister.count, 2)
        XCTAssertEqual(firstActionsAfterOtherUnregister.last?["json"], actionJson2)
        XCTAssertEqual(secondActionsAfterOtherUnregister.count, 0)

        let unregisterByFirst = try execute(first, method: "unregister_screen_action", payload: #"{"name":"share"}"#)
        XCTAssertEqual(unregisterByFirst["success"] as? Bool, true)
    }

    func testIdentityTokenCommandsAndScopedOwnership() throws {
        let first = AppactorReactNative()
        let second = AppactorReactNative()
        first.startObserving()
        second.startObserving()
        drainMainActor()

        let enableEnvelope = try execute(
            first,
            method: "set_identity_token_provider_enabled",
            payload: #"{"enabled":true}"#
        )
        XCTAssertEqual(enableEnvelope["success"] as? Bool, true)

        let eventJson1 = #"{"call_id":"id-1","force_refresh":true}"#
        AppActorPlugin.shared.delegate?.appActorPlugin(
            AppActorPlugin.shared,
            didReceiveEvent: "identity_token_requested",
            withJson: eventJson1
        )
        drainMainActor()

        let firstEvents1 = first.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
            $0["name"] == "identity_token_requested"
        }
        let secondEvents1 = second.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
            $0["name"] == "identity_token_requested"
        }
        XCTAssertEqual(firstEvents1.count, 1)
        XCTAssertEqual(firstEvents1.first?["json"], eventJson1)
        XCTAssertEqual(secondEvents1.count, 0)

        let disableBySecond = try execute(
            second,
            method: "set_identity_token_provider_enabled",
            payload: #"{"enabled":false}"#
        )
        XCTAssertEqual(disableBySecond["success"] as? Bool, true)

        let eventJson2 = #"{"call_id":"id-2","force_refresh":false}"#
        AppActorPlugin.shared.delegate?.appActorPlugin(
            AppActorPlugin.shared,
            didReceiveEvent: "identity_token_requested",
            withJson: eventJson2
        )
        drainMainActor()

        let firstEvents2 = first.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
            $0["name"] == "identity_token_requested"
        }
        let secondEvents2 = second.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
            $0["name"] == "identity_token_requested"
        }
        XCTAssertEqual(firstEvents2.count, 2)
        XCTAssertEqual(firstEvents2.last?["json"], eventJson2)
        XCTAssertEqual(secondEvents2.count, 0)

        for (method, payload) in [
            ("complete_identity_token_request", #"{"call_id":"id-1","token":null}"#),
            ("log_in_with_identity_token", "{}"),
        ] {
            let envelope = try execute(first, method: method, payload: payload)
            let error = envelope["error"] as? [String: Any]
            XCTAssertNotEqual(error?["code"] as? Int, 1003, "\(method) must be registered")
        }

        let disableByFirst = try execute(
            first,
            method: "set_identity_token_provider_enabled",
            payload: #"{"enabled":false}"#
        )
        XCTAssertEqual(disableByFirst["success"] as? Bool, true)
    }

    func testInvalidateReleasesOwnershipImmediatelyWhileRetained() throws {
        let old = AppactorReactNative()
        old.startObserving()
        drainMainActor()

        let enableOld = try execute(
            old,
            method: "set_identity_token_provider_enabled",
            payload: #"{"enabled":true}"#
        )
        XCTAssertEqual(enableOld["success"] as? Bool, true)

        let eventBeforeInvalidate = #"{"call_id":"id-before","force_refresh":false}"#
        AppActorPlugin.shared.delegate?.appActorPlugin(
            AppActorPlugin.shared,
            didReceiveEvent: "identity_token_requested",
            withJson: eventBeforeInvalidate
        )
        drainMainActor()

        withExtendedLifetime(old) {
            // Simulate JS reload invalidation while old is still strongly retained (e.g. by an in-flight Task).
            old.invalidate()
            XCTAssertNil(AppActorPlugin.shared.delegate)
            XCTAssertNil(AppActorUIPlugin.shared.delegate)
            drainMainActor()

            let next = AppactorReactNative()
            next.startObserving()
            drainMainActor()
            XCTAssertNotNil(AppActorPlugin.shared.delegate)
            XCTAssertNotNil(AppActorUIPlugin.shared.delegate)

            let eventAfterInvalidate = #"{"call_id":"id-after","force_refresh":true}"#
            AppActorPlugin.shared.delegate?.appActorPlugin(
                AppActorPlugin.shared,
                didReceiveEvent: "identity_token_requested",
                withJson: eventAfterInvalidate
            )
            let screenEventJson = #"{"event":"dismissed","screen_id":"s2"}"#
            AppActorUIPlugin.shared.delegate?.appActorUIPlugin(
                AppActorUIPlugin.shared,
                didReceiveEvent: "screen_event",
                withJson: screenEventJson
            )
            drainMainActor()

            let oldIdentityEvents = old.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
                $0["name"] == "identity_token_requested"
            }
            let oldScreenEvents = old.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
                $0["name"] == "screen_event"
            }
            let nextIdentityEvents = next.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
                $0["name"] == "identity_token_requested"
            }
            let nextScreenEvents = next.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
                $0["name"] == "screen_event"
            }
            XCTAssertEqual(oldIdentityEvents.count, 1)
            XCTAssertEqual(oldScreenEvents.count, 0)
            XCTAssertEqual(nextIdentityEvents.count, 0)
            XCTAssertEqual(nextScreenEvents.count, 1)

            // Subsequent invalidate calls on the old instance must remain an idempotent no-op.
            let enableNext = try? execute(
                next,
                method: "set_identity_token_provider_enabled",
                payload: #"{"enabled":true}"#
            )
            XCTAssertEqual(enableNext?["success"] as? Bool, true)
            old.invalidate()
            drainMainActor()

            let eventForNext = #"{"call_id":"id-next","force_refresh":false}"#
            AppActorPlugin.shared.delegate?.appActorPlugin(
                AppActorPlugin.shared,
                didReceiveEvent: "identity_token_requested",
                withJson: eventForNext
            )
            drainMainActor()

            let nextIdentityEventsAfterRepeat = next.emittedEvents.compactMap { $0.1 as? [String: String] }.filter {
                $0["name"] == "identity_token_requested"
            }
            XCTAssertEqual(nextIdentityEventsAfterRepeat.count, 1)
            XCTAssertEqual(nextIdentityEventsAfterRepeat.first?["json"], eventForNext)

            next.invalidate()
            drainMainActor()
        }
    }
}
