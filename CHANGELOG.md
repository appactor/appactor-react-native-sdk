# Changelog

## 0.1.16

- Update appactor-plugin for Android to 0.1.20 to avoid resending an unchanged launch profile when custom attributes are pending. The iOS dependency remains at 0.1.21.

## 0.1.15

- Update AppActorPlugin for iOS to 0.1.21 and appactor-plugin for Android to 0.1.19. New anonymous users can now send their device profile and fetch customer info in one signed request. Includes the iOS fix for a launch acknowledgement arriving during first receipt preparation.

## 0.1.14

- Update AppActorPlugin for iOS to 0.1.19 and appactor-plugin for Android to 0.1.18. Flow screens now cross-fade on replace and reset and slide on push and back. Both platforms respect reduced motion.

## 0.1.13

- Updated the native dependencies to iOS AppActorPlugin 0.1.18 and Android appactor-plugin 0.1.17. The native SDKs prioritize the first two pages, share image downloads across sizes, and prevent stale previews after reset.

## 0.1.12

- Added the `answers_collected` screen event and exposed `answers` to custom action handlers.
- Fixed an iOS hang when a screen requests a custom action or URL open after React Native stops observing events.
- Auto-dismiss now retries on the next qualifying purchase or restore event after a failed dismissal. `dismiss()` can also close a native screen after a JavaScript reload.
- Updated the native SDKs to iOS `0.1.17` and Android `0.1.16`.

## 0.1.9

- Updated native iOS (`AppActorPlugin`) pin to `0.1.14` and Android (`com.appactor.sdk:appactor-plugin`) pin to `0.1.13`, including native SDK stability improvements and 2-phase priority-lane media preload with URL-level image in-flight coalescing.

## 0.1.8

- Updated native iOS (`AppActorPlugin`) pin to `0.1.13` and Android (`com.appactor.sdk:appactor-plugin`) pin to `0.1.12`, including native SDK improvements across checkout integrity, presentation locks, hit-testing, SafeArea/IME, media, and typography parity.

## 0.1.7

- **Breaking:** Removed `AppActorScreenHandle`, `dismissScreen(...)`, `recoverPresentation(...)`, `AppActorPresentationRecoveryState`, `AppActorDismissScreenOptions`, and all permission handler public APIs (`registerPermissionHandler`, permission types/helpers).
- Aligned `AppActorUI` with iOS `0.1.12` and Android `0.1.11`: `presentPlacement(...)` and `presentPreview(...)` now return `Promise<void>` and support `dismissOnPurchase` (default `true`), added `isPresenting`, `dismiss(): Promise<boolean>`, and global `onEvent(placementKey, event)` with guaranteed `local -> global -> onScreenEvent` delivery order.
- Wrapper now owns auto-dismiss on successful/queued purchases and restores with active entitlements, delivering the event before calling `dismiss_screen` and keeping presentations tracked until `dismissed`.
- Updated native iOS (`AppActorPlugin`) pin to `0.1.12` and Android (`com.appactor.sdk:appactor-plugin`) pin to `0.1.11`.

## 0.1.6

- Added direct `custom_action` screen event (`name` and optional `payload`) on `onEvent` / `addScreenEventListener` when a screen custom action has no registered `registerScreenAction` handler.
- Updated native iOS (`AppActorPlugin`) and Android (`com.appactor.sdk:appactor-plugin`) SDK pins to `0.1.9`.

## 0.1.5

- Updated native iOS (`AppActorPlugin`) and Android (`com.appactor.sdk:appactor-plugin`) SDK pins to `0.1.8`, adding native `requestReview`, `<Screen onAppear>`, and optional post-action navigation support.

## 0.1.4

- Updated native iOS (`AppActorPlugin`) and Android (`com.appactor.sdk:appactor-plugin`) SDK pins to `0.1.7`.

## 0.1.3

- Updated native iOS (`AppActorPlugin`) and Android (`com.appactor.sdk:appactor-plugin`) SDKs to `0.1.6`, including live iOS intro-offer eligibility updates and Android UI parity fixes.

## 0.1.2

- Added provider JWT authentication support (`AppActorIdentityTokenProvider`, `AppActorOptions.identityTokenProvider`, `AppActor.instance.setIdentityTokenProvider(...)`, and `AppActor.instance.logInWithIdentityToken()`) for Firebase, Supabase, Clerk, and Custom OIDC.
- Updated native iOS (`AppActorPlugin`) and Android (`com.appactor.sdk:appactor-plugin`) SDKs to `0.1.5`.

## 0.1.1

- Updated native iOS (`AppActorPlugin`) and Android (`com.appactor.sdk:appactor-plugin`) SDKs to `0.1.3`, adding media preloading and 75 MiB MP4 disk caching.
- Relaxed placement attribute key validation to allow non-empty keys up to 100 characters without customer profile key restrictions.

## 0.1.0

- Added the single-package `AppActorUI` screen and placement bridge directly in `@appactor/react-native`.
- **Breaking:** Removed standalone experiment APIs (`getExperiment`, `getExperimentAssignment`, `trackExposure`), models (`AppActorExperiment`, `AppActorExperimentAssignment`, `AppActorExperimentTarget`), and bridge method names (`get_experiment_assignment`, `track_experiment_exposure`).
- **Breaking:** Removed the passive `placement` option from `purchasePackage(...)` and removed the `normalizePlacement` helper.
- Pinned native layers: iOS `AppActorPlugin` `0.1.2` (GitHub SPM) and Android `com.appactor.sdk:appactor-plugin:0.1.2` (Maven Central).

## 0.0.3

- Added `'expired'` to `AppActorWebPurchaseRedemptionStatus`, decoded `'expired'` in `AppActorWebPurchaseRedemptionResult.fromJson`, and added the `isExpired` getter.
- Pinned iOS native layer to `AppActorPlugin` `0.0.3` and Android native layer to `com.appactor.sdk:appactor-plugin:0.0.3`.

## 0.0.2

- Added typed integration APIs (`setIntegrationConsent`, `setIntegrationIdentifier`, `setIntegrationIdentifiers`, `clearIntegrationIdentifier`, `collectDeviceIdentifiers`) and `AppActorOptions.integrationEnvironment`.
- Added `AppActorIntegrationIdentifier`, `AppActorIntegrationConsentPurpose`, `AppActorIntegrationConsentDecision`, and `AppActorIntegrationEnvironment` enums with `WireValue`/`FromString` helpers.
- Updated iOS native layer to `AppActorPlugin` `0.0.2` (privacy manifest, zero `AdSupport`/`ATT` linkage) and Android native layer to `com.appactor.sdk:appactor-plugin:0.0.2` (zero `AD_ID` permission).

## 0.0.1

Initial release of `@appactor/react-native`. React Native SDK for AppActor in-app purchases and subscriptions on iOS and Android.

Use Swift Package Manager for the bridge and example app on iOS. React Native 0.89+ and an explicit iOS entry in the app’s React Native CLI configuration are required.
