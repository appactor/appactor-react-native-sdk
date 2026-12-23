// Verifies AppactorReactNative.execute against the real AppActorPlugin native router.
// Run against the pinned remote tag (CI default):
//   bash tests/run-bridge-tests.sh
// Or against a local appactor-ios-sdk checkout:
//   APPACTOR_IOS_PATH=../appactor-ios-sdk bash tests/run-bridge-tests.sh
// Pass RUN_IOS_SIMULATOR=1 to also run on an available iOS Simulator via xcodebuild.
import XCTest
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
}
