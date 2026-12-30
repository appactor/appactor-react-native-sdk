import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import NativeAppActor from './NativeAppActor';
import {
  AppActorError,
  AppActorPlatformKeys,
  UnsupportedError,
  asString,
  ensureRecord,
  isRecord,
  type AppActorEventSubscription,
  type JsonObject,
} from './types';

type NativeEventEnvelope = {
  name?: string;
  json?: string;
};

export const METHOD_NAMES = {
  configure: 'configure',
  reset: 'reset',
  getSdkVersion: 'get_sdk_version',
  logIn: 'log_in',
  logInWithIdentityToken: 'log_in_with_identity_token',
  setIdentityTokenProviderEnabled: 'set_identity_token_provider_enabled',
  completeIdentityTokenRequest: 'complete_identity_token_request',
  logOut: 'log_out',
  purchasePackage: 'purchase_package',
  restorePurchases: 'restore_purchases',
  redeemWebPurchase: 'redeem_web_purchase',
  syncPurchases: 'sync_purchases',
  quietSyncPurchases: 'quiet_sync_purchases',
  drainReceiptQueueAndRefreshCustomer:
    'drain_receipt_queue_and_refresh_customer',
  getCustomerInfo: 'get_customer_info',
  getOfferings: 'get_offerings',
  checkIntroOfferEligibility: 'check_intro_offer_eligibility',
  activeEntitlementKeysOffline: 'active_entitlement_keys_offline',
  getRemoteConfigs: 'get_remote_configs',
  setLogLevel: 'set_log_level',
  enableAppleSearchAdsTracking: 'enable_apple_search_ads_tracking',
  presentOfferCodeRedeemSheet: 'present_offer_code_redeem_sheet',
  getAsaDiagnostics: 'get_asa_diagnostics',
  getPendingAsaPurchaseEventCount: 'get_pending_asa_purchase_event_count',
  getAsaFirstInstallOnDevice: 'get_asa_first_install_on_device',
  getAsaFirstInstallOnAccount: 'get_asa_first_install_on_account',
  getAppUserId: 'get_app_user_id',
  getIsAnonymous: 'get_is_anonymous',
  getCachedOfferings: 'get_cached_offerings',
  getCachedRemoteConfigs: 'get_cached_remote_configs',
  getCachedCustomerInfo: 'get_cached_customer_info',
  getRemoteConfig: 'get_remote_config',
  purchaseFromIntent: 'purchase_from_intent',
  setFallbackOfferings: 'set_fallback_offerings',
  canMakePurchases: 'can_make_purchases',
  getStorefront: 'get_storefront',
  getStoreCapabilities: 'get_store_capabilities',
  setAttributes: 'set_attributes',
  setAttribute: 'set_attribute',
  unsetAttribute: 'unset_attribute',
  setEmail: 'set_email',
  setDisplayName: 'set_display_name',
  setPhoneNumber: 'set_phone_number',
  setIntegrationConsent: 'set_integration_consent',
  setIntegrationIdentifier: 'set_integration_identifier',
  setIntegrationIdentifiers: 'set_integration_identifiers',
  clearIntegrationIdentifier: 'clear_integration_identifier',
  collectDeviceIdentifiers: 'collect_device_identifiers',
  getUiBridgeInfo: 'get_ui_bridge_info',
  checkUiCapabilities: 'check_ui_capabilities',
  configureUi: 'configure_ui',
  preloadPlacement: 'preload_placement',
  presentPlacement: 'present_placement',
  presentPreview: 'present_preview',
  dismissScreen: 'dismiss_screen',
  registerScreenAction: 'register_screen_action',
  unregisterScreenAction: 'unregister_screen_action',
  completeScreenAction: 'complete_screen_action',
  setPermissionHandlerEnabled: 'set_permission_handler_enabled',
  completePermissionRequest: 'complete_permission_request',
  setUrlOpenerEnabled: 'set_url_opener_enabled',
  completeUrlOpen: 'complete_url_open',
  recoverPresentation: 'recover_presentation',
} as const;

const NATIVE_EVENT_NAME = 'appactor_event';

type NativeModuleShape = {
  execute(method: string, payload: string): Promise<string | null>;
};

const nativeModule: NativeModuleShape | undefined =
  NativeAppActor ?? NativeModules.AppactorReactNative;
const nativeEmitter = nativeModule
  ? new NativeEventEmitter(nativeModule as never)
  : null;
let debugSdkLogSubscription: { remove(): void } | null = null;

function ensureNativeModule(): NativeModuleShape {
  if (!nativeModule) {
    throw new AppActorError({
      code: AppActorError.codeNativeBridge,
      message: 'AppActor native module is not linked.',
      detail:
        'Check the AppActor Swift package on iOS or the native dependency on Android, then rebuild the app.',
    });
  }
  return nativeModule;
}

function parseNativeEnvelope(payload: string | null): JsonObject {
  if (payload == null) {
    throw new AppActorError({
      code: AppActorError.codeNullResponse,
      message: 'Null response from native',
    });
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(payload);
  } catch (error) {
    throw new AppActorError({
      code: AppActorError.codeInvalidJson,
      message: 'Invalid JSON from native',
      detail: error instanceof Error ? error.message : String(error),
    });
  }

  if (!isRecord(decoded)) {
    throw new AppActorError({
      code: AppActorError.codeInvalidJson,
      message: 'Invalid JSON envelope from native',
    });
  }

  if (isRecord(decoded.error)) {
    throw AppActorError.fromJson(decoded.error);
  }

  const success = decoded.success;
  if (isRecord(success)) {
    return success;
  }

  return { value: success };
}

function normalizeBridgeFailure(error: unknown): AppActorError {
  if (error instanceof AppActorError) {
    return error;
  }

  const raw = ensureRecord(error);
  const message =
    asString(raw.message) ??
    (error instanceof Error ? error.message : 'Native bridge call failed');
  const detailParts = [
    asString(raw.code),
    asString(raw.userInfo ? ensureRecord(raw.userInfo).NSLocalizedFailureReason : undefined),
    error instanceof Error ? error.name : undefined,
  ].filter(Boolean);

  return new AppActorError({
    code: AppActorError.codeNativeBridge,
    message,
    detail: detailParts.join(', '),
  });
}

export async function execute(
  method: string,
  params?: JsonObject
): Promise<JsonObject> {
  const module = ensureNativeModule();
  const payload = params ? JSON.stringify(params) : '{}';

  try {
    const result = await module.execute(method, payload);
    return parseNativeEnvelope(result);
  } catch (error) {
    throw normalizeBridgeFailure(error);
  }
}

/**
 * Returns the response when a cached value is present (`value != null` or any
 * key in `presentKeys` exists), or `null` on a cache miss.
 */
export function unwrapCachedResponse(
  response: JsonObject,
  presentKeys: readonly string[]
): JsonObject | null {
  const hasValue = response.value != null;
  const hasPresentKey = presentKeys.some((key) => key in response);
  if (!hasValue && !hasPresentKey) {
    return null;
  }
  return response;
}

export type AppActorApiKey = string | AppActorPlatformKeys | {
  apple?: string;
  google?: string;
};

export function resolveApiKey(apiKey: AppActorApiKey): string {
  if (typeof apiKey === 'string') return apiKey;
  if (!isRecord(apiKey)) {
    throw new Error('Expected a string or AppActorPlatformKeys.');
  }

  const platform = Platform.OS;
  if (platform !== 'ios' && platform !== 'android') {
    throw new UnsupportedError('AppActorPlatformKeys is only supported on iOS and Android.');
  }
  const keys: Record<string, unknown> = apiKey;
  const key = platform === 'ios' ? keys.ios ?? keys.apple : keys.android ?? keys.google;
  if (typeof key !== 'string' || !key.trim()) {
    throw new Error(`Missing API key for ${platform}.`);
  }
  return key;
}

function decodeEventPayload(payload?: string | null): JsonObject | null {
  if (!payload) {
    return null;
  }
  try {
    const parsed = JSON.parse(payload);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isDevelopmentRuntime(): boolean {
  return typeof __DEV__ === 'boolean' ? __DEV__ : false;
}

function maybeLogSdkEventInDebug(event: NativeEventEnvelope): void {
  if (!isDevelopmentRuntime() || event.name !== 'sdk_log') {
    return;
  }
  const payload = decodeEventPayload(event.json);
  if (!payload) {
    return;
  }
  const level = (asString(payload.level) ?? 'info').toUpperCase();
  const category = asString(payload.category) ?? '';
  const message = asString(payload.message) ?? '';
  const logger =
    typeof console.debug === 'function' ? console.debug : console.log;
  logger(`[AppActor/${level}] ${category}: ${message}`);
}

export function ensureDebugSdkLogSubscription(): void {
  if (!nativeEmitter || debugSdkLogSubscription != null || !isDevelopmentRuntime()) {
    return;
  }
  debugSdkLogSubscription = nativeEmitter.addListener(
    NATIVE_EVENT_NAME,
    maybeLogSdkEventInDebug
  );
}

export function resetDebugSdkLogSubscription(): void {
  debugSdkLogSubscription?.remove();
  debugSdkLogSubscription = null;
}

// Listens for iOS purchase intents from module load and buffers them in JS
// until an `onPurchaseIntent` listener subscribes.
export const PURCHASE_INTENT_EVENT_NAME = 'purchase_intent_received';
const INTENT_LIFETIME_MS = 5 * 60 * 1000;
const MAX_HELD_INTENTS = 10;
type ReceivedPurchaseIntent = { payload: JsonObject; receivedAt: number };
const purchaseIntentListeners = new Set<(payload: JsonObject) => void>();
let heldPurchaseIntents: ReceivedPurchaseIntent[] = [];
let purchaseIntentResetsInFlight = 0;

function receivePurchaseIntent(intent: ReceivedPurchaseIntent): void {
  if (
    purchaseIntentResetsInFlight > 0 ||
    Date.now() - intent.receivedAt > INTENT_LIFETIME_MS
  ) {
    return;
  }
  if (purchaseIntentListeners.size === 0) {
    heldPurchaseIntents = [...heldPurchaseIntents, intent].slice(
      -MAX_HELD_INTENTS
    );
    return;
  }
  for (const listener of Array.from(purchaseIntentListeners)) {
    try {
      listener(intent.payload);
    } catch (error) {
      // Reaches the app's error handler like a throw from any other stream's listener, without
      // keeping the intent from the other listeners.
      setTimeout(() => {
        throw error;
      }, 0);
    }
  }
}

function releaseHeldPurchaseIntents(): void {
  const held = heldPurchaseIntents;
  heldPurchaseIntents = [];
  held.forEach(receivePurchaseIntent);
}

function subscribeToPurchaseIntents(
  listener: (payload: JsonObject) => void
): AppActorEventSubscription {
  purchaseIntentListeners.add(listener);
  if (heldPurchaseIntents.length > 0) {
    // Once the caller holds its subscription, as with an intent that arrives live.
    void Promise.resolve().then(releaseHeldPurchaseIntents);
  }
  return {
    remove: () => {
      purchaseIntentListeners.delete(listener);
    },
  };
}

function addNativePayloadListener(
  emitter: NativeEventEmitter,
  eventName: string,
  onPayload: (payload: JsonObject) => void
): { remove(): void } {
  return emitter.addListener(NATIVE_EVENT_NAME, (event: NativeEventEnvelope) => {
    if (event?.name !== eventName) {
      return;
    }
    const payload = decodeEventPayload(event.json);
    if (payload) {
      onPayload(payload);
    }
  });
}

export function hasNativeEventEmitter(): boolean {
  return nativeEmitter != null;
}

export function addNativeEventListener(
  eventName: string,
  onPayload: (payload: JsonObject) => void
): AppActorEventSubscription {
  if (!nativeEmitter) {
    return { remove: () => {} };
  }
  const subscription = addNativePayloadListener(
    nativeEmitter,
    eventName,
    onPayload
  );
  return { remove: () => subscription.remove() };
}

if (nativeEmitter) {
  addNativePayloadListener(nativeEmitter, PURCHASE_INTENT_EVENT_NAME, (payload) =>
    receivePurchaseIntent({ payload, receivedAt: Date.now() })
  );
}

export class AppActorEventStream<T> {
  constructor(
    private readonly expectedName: string,
    private readonly decoder: (payload: JsonObject) => T
  ) {}

  addListener(listener: (value: T) => void): AppActorEventSubscription {
    if (!nativeEmitter) {
      throw new AppActorError({
        code: AppActorError.codeNativeBridge,
        message: 'AppActor native event emitter is not linked.',
      });
    }

    const receive = (payload: JsonObject) => {
      let decoded: T;
      try {
        decoded = this.decoder(payload);
      } catch (error) {
        if (isDevelopmentRuntime()) {
          const logger =
            typeof console.debug === 'function' ? console.debug : console.log;
          logger(
            `[AppActor] Dropped malformed "${this.expectedName}" event: ` +
              (error instanceof Error ? error.message : String(error))
          );
        }
        return;
      }
      listener(decoded);
    };

    if (this.expectedName === PURCHASE_INTENT_EVENT_NAME) {
      return subscribeToPurchaseIntents(receive);
    }

    const subscription = addNativePayloadListener(
      nativeEmitter,
      this.expectedName,
      receive
    );

    return { remove: () => subscription.remove() };
  }

  listen(listener: (value: T) => void): AppActorEventSubscription {
    return this.addListener(listener);
  }
}

export async function resetNative(): Promise<void> {
  purchaseIntentResetsInFlight += 1;
  heldPurchaseIntents = [];
  try {
    await execute(METHOD_NAMES.reset);
  } finally {
    purchaseIntentResetsInFlight -= 1;
  }
}
