import { Platform } from 'react-native';
import { fromByteArray } from 'base64-js';
import {
  AppActorAsaDiagnostics,
  AppActorAsaOptions,
  AppActorIntegrationConsentDecision,
  AppActorIntegrationConsentPurpose,
  AppActorIntegrationIdentifier,
  AppActorLogLevel,
  AppActorOptions,
  AppActorRemoteConfigItem,
  AppActorRemoteConfigs,
  AppActorSdkLogEvent,
  AppActorStoreCapability,
  AppActorStorefront,
  AppActorSubscriptionReplacementMode,
  UnsupportedError,
  appActorReactNativeVersion,
  asBoolean,
  asString,
  asStringArray,
  optionalInteger,
  optionalString,
  parseStoreCapability,
  requireRecord,
  requireString,
  type AppActorEventSubscription,
  type AppActorIdentityTokenProvider,
  type JsonObject,
} from './types';
import {
  AppActorEventStream,
  METHOD_NAMES,
  PURCHASE_INTENT_EVENT_NAME,
  addNativeEventListener,
  ensureDebugSdkLogSubscription,
  execute,
  resetDebugSdkLogSubscription,
  resetNative,
  resolveApiKey,
  type AppActorApiKey,
  unwrapCachedResponse,
} from './bridge';
import {
  entriesFromInput,
  normalizeAttributeValue,
  normalizeAttributes,
  type AppActorKeyValueInput,
  validateCustomKey,
  validateEmail,
  validatePhoneNumber,
} from './attributes';
import {
  AppActorCustomerInfo,
  AppActorDeferredPurchaseEvent,
  AppActorPurchaseIntent,
  AppActorPurchaseResult,
  AppActorReceiptPipelineEvent,
  AppActorWebPurchaseRedemption,
  AppActorWebPurchaseRedemptionResult,
} from './purchases';
import {
  AppActorOffering,
  AppActorOfferings,
  AppActorPackage,
} from './paywall';
import { AppActorUI } from './screen-ui';

const APP_ACTOR_SINGLETON_GUARD = Symbol('AppActor.singleton');
const IDENTITY_TOKEN_REQUESTED_EVENT_NAME = 'identity_token_requested';

type ConfigureOptions = {
  appUserId?: string;
  options?: AppActorOptions;
};

type PurchasePackageOptions = {
  offeringId?: string;
  oldPurchaseToken?: string;
  replacementMode?: AppActorSubscriptionReplacementMode;
  quantity?: number;
};

type RestorePurchasesOptions = {
  syncWithAppStore?: boolean;
};

export type AppActorIntegrationIdentifiersInput =
  | Partial<Record<AppActorIntegrationIdentifier, string>>
  | Iterable<readonly [AppActorIntegrationIdentifier, string]>;

export type AppActorCollectDeviceIdentifiersOptions = {
  idfa?: string | null;
};

export type AppActorSearchAdsOptions =
  | AppActorAsaOptions
  | {
      options?: AppActorAsaOptions;
    };

function resolveSearchAdsOptions(
  options?: AppActorSearchAdsOptions
): AppActorAsaOptions {
  if (options instanceof AppActorAsaOptions) {
    return options;
  }
  return options?.options ?? new AppActorAsaOptions();
}

export class AppActor {
  static readonly instance = new AppActor(APP_ACTOR_SINGLETON_GUARD);

  private stagedAsaOptions?: AppActorAsaOptions;
  private identityTokenProvider: AppActorIdentityTokenProvider | null = null;
  private identityTokenSubscription: AppActorEventSubscription | null = null;
  private identityTokenProviderGeneration = 0;

  private constructor(guard: symbol) {
    if (guard !== APP_ACTOR_SINGLETON_GUARD) {
      throw new Error(
        'AppActor cannot be instantiated directly. Use AppActor.instance.'
      );
    }
  }

  readonly onCustomerInfoUpdated = new AppActorEventStream(
    'customer_info_updated',
    AppActorCustomerInfo.fromJson
  );

  readonly onReceiptPipelineEvent = new AppActorEventStream(
    'receipt_pipeline_event',
    AppActorReceiptPipelineEvent.fromJson
  );

  /**
   * iOS 16.4+: purchases the user starts in the App Store (promoted in-app purchases, win-back
   * offers). Nothing is bought until the app calls `purchaseFromIntent(intent)`, so register a
   * listener that does early (before or right after `configure()`) and keep it for the app's
   * lifetime. Intents that arrive while no listener exists are held and handed to the next
   * listener. An intent is forgotten five minutes after it arrived, and `reset()` drops held ones.
   * Never emitted on Android.
   */
  readonly onPurchaseIntent = new AppActorEventStream(
    PURCHASE_INTENT_EVENT_NAME,
    AppActorPurchaseIntent.fromJson
  );

  readonly onDeferredPurchaseResolved = new AppActorEventStream(
    'deferred_purchase_resolved',
    AppActorDeferredPurchaseEvent.fromJson
  );

  readonly onSdkLog = new AppActorEventStream(
    'sdk_log',
    AppActorSdkLogEvent.fromJson
  );

  enableSearchAdsTracking(options?: AppActorSearchAdsOptions): void {
    this.stagedAsaOptions = resolveSearchAdsOptions(options);
  }

  async configure(
    apiKey: AppActorApiKey,
    options: ConfigureOptions = {}
  ): Promise<void> {
    ensureDebugSdkLogSubscription();
    const resolvedApiKey = resolveApiKey(apiKey);
    const payload: JsonObject = {
      api_key: resolvedApiKey,
      ...(options.appUserId !== undefined
        ? { app_user_id: options.appUserId }
        : {}),
      options: {
        ...options.options?.toJson(),
        platform_info: {
          flavor: 'react-native',
          version: appActorReactNativeVersion,
        },
      },
    };

    const identityTokenProvider = options.options?.identityTokenProvider;
    let previousProvider: AppActorIdentityTokenProvider | null = null;
    let expectedGeneration: number | null = null;
    if (identityTokenProvider != null) {
      previousProvider = this.identityTokenProvider;
      expectedGeneration = this.identityTokenProviderGeneration + 1;
      await this.setIdentityTokenProvider(identityTokenProvider);
    }

    try {
      await execute(METHOD_NAMES.configure, payload);
    } catch (error) {
      if (
        expectedGeneration !== null &&
        this.identityTokenProviderGeneration === expectedGeneration &&
        this.identityTokenProvider === identityTokenProvider
      ) {
        await this.setIdentityTokenProvider(previousProvider).catch(() => {});
      }
      throw error;
    }

    if (this.stagedAsaOptions && Platform.OS === 'ios') {
      await execute(
        METHOD_NAMES.enableAppleSearchAdsTracking,
        this.stagedAsaOptions.toJson()
      );
    }
  }

  async reset(): Promise<void> {
    // Native forgets its stored purchase intents on reset, so the held ones and those that arrive
    // while it runs could no longer be bought.
    await resetNative();
    this.stagedAsaOptions = undefined;
    this.clearIdentityTokenProviderState();
    AppActorUI.instance.resetActivePresentations();
    resetDebugSdkLogSubscription();
  }

  async setIdentityTokenProvider(
    provider: AppActorIdentityTokenProvider | null
  ): Promise<void> {
    if (provider == null) {
      this.clearIdentityTokenProviderState();
      await execute(METHOD_NAMES.setIdentityTokenProviderEnabled, {
        enabled: false,
      });
      return;
    }

    const previousProvider = this.identityTokenProvider;
    const hadSubscription = this.identityTokenSubscription != null;
    const generation = ++this.identityTokenProviderGeneration;
    this.identityTokenProvider = provider;
    this.ensureIdentityTokenSubscription();

    try {
      await execute(METHOD_NAMES.setIdentityTokenProviderEnabled, {
        enabled: true,
      });
    } catch (error) {
      if (this.identityTokenProviderGeneration === generation) {
        this.identityTokenProvider = previousProvider;
        if (!hadSubscription && previousProvider == null) {
          this.identityTokenSubscription?.remove();
          this.identityTokenSubscription = null;
        }
      }
      throw error;
    }
  }

  async sdkVersion(): Promise<string> {
    const response = await execute(METHOD_NAMES.getSdkVersion);
    return optionalString(response.value, 'value') ?? '';
  }

  async setLogLevel(level: AppActorLogLevel): Promise<void> {
    await execute(METHOD_NAMES.setLogLevel, { log_level: level });
  }

  async logIn(appUserId: string): Promise<AppActorCustomerInfo> {
    const response = await execute(METHOD_NAMES.logIn, {
      new_app_user_id: appUserId,
    });
    return AppActorCustomerInfo.fromJson(response);
  }

  async logInWithIdentityToken(): Promise<AppActorCustomerInfo> {
    const response = await execute(METHOD_NAMES.logInWithIdentityToken);
    return AppActorCustomerInfo.fromJson(response);
  }

  async logOut(): Promise<boolean> {
    const response = await execute(METHOD_NAMES.logOut);
    return asBoolean(response.value) === true;
  }

  async getAppUserId(): Promise<string | null> {
    const response = await execute(METHOD_NAMES.getAppUserId);
    return optionalString(response.value, 'value') ?? null;
  }

  async getIsAnonymous(): Promise<boolean> {
    const response = await execute(METHOD_NAMES.getIsAnonymous);
    return asBoolean(response.value) === true;
  }

  async purchasePackage(
    pkg: AppActorPackage,
    options: PurchasePackageOptions = {}
  ): Promise<AppActorPurchaseResult> {
    if (options.quantity != null) {
      if (!Number.isInteger(options.quantity)) {
        throw new Error('Purchase quantity must be an integer.');
      }
      if (options.quantity < 1) {
        throw new Error('Purchase quantity must be at least 1.');
      }
    }

    const offeringId = options.offeringId ?? pkg.offeringId;
    const payload: JsonObject = {
      package_id: pkg.id,
      ...(offeringId != null ? { offering_id: offeringId } : {}),
      ...(options.oldPurchaseToken
        ? { old_purchase_token: options.oldPurchaseToken }
        : {}),
      ...(options.replacementMode
        ? { replacement_mode: options.replacementMode }
        : {}),
      ...(options.quantity != null ? { quantity: options.quantity } : {}),
    };

    const response = await execute(METHOD_NAMES.purchasePackage, payload);
    return AppActorPurchaseResult.fromJson(response);
  }

  async restorePurchases(
    options: RestorePurchasesOptions = {}
  ): Promise<AppActorCustomerInfo> {
    const response = await execute(
      METHOD_NAMES.restorePurchases,
      options.syncWithAppStore != null
        ? { sync_with_app_store: options.syncWithAppStore }
        : {}
    );
    return AppActorCustomerInfo.fromJson(response);
  }

  async syncPurchases(): Promise<AppActorCustomerInfo> {
    return AppActorCustomerInfo.fromJson(
      await execute(METHOD_NAMES.syncPurchases)
    );
  }

  async quietSyncPurchases(): Promise<AppActorCustomerInfo> {
    return AppActorCustomerInfo.fromJson(
      await execute(METHOD_NAMES.quietSyncPurchases)
    );
  }

  async drainReceiptQueueAndRefreshCustomer(): Promise<AppActorCustomerInfo> {
    return AppActorCustomerInfo.fromJson(
      await execute(METHOD_NAMES.drainReceiptQueueAndRefreshCustomer)
    );
  }

  async setFallbackOfferings(
    bytes: Uint8Array | ArrayBuffer
  ): Promise<void> {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    await execute(METHOD_NAMES.setFallbackOfferings, {
      json_data: fromByteArray(payload),
    });
  }

  async getCustomerInfo(): Promise<AppActorCustomerInfo> {
    return AppActorCustomerInfo.fromJson(
      await execute(METHOD_NAMES.getCustomerInfo)
    );
  }

  async getOfferings(): Promise<AppActorOfferings> {
    return AppActorOfferings.fromJson(
      await execute(METHOD_NAMES.getOfferings)
    );
  }

  /**
   * Fetches offerings (see `getOfferings`) and returns the one with the given
   * `offeringKey`, or `undefined` if the app has no such offering.
   *
   * ```ts
   * const onboarding = await AppActor.instance.getOffering('onboarding');
   * ```
   */
  async getOffering(
    offeringKey: string
  ): Promise<AppActorOffering | undefined> {
    return (await this.getOfferings()).getOffering(offeringKey);
  }

  async activeEntitlementKeysOffline(): Promise<Set<string>> {
    const response = await execute(METHOD_NAMES.activeEntitlementKeysOffline);
    return new Set(asStringArray(response.keys));
  }

  async getCachedOfferings(): Promise<AppActorOfferings | null> {
    const response = await execute(METHOD_NAMES.getCachedOfferings);
    // 'current' is optional and omitted by the iOS encoder when no offering is
    // flagged current, so probe on the always-present 'all'/'verification' keys.
    const cached = unwrapCachedResponse(response, ['all', 'verification']);
    if (cached == null) {
      return null;
    }
    return AppActorOfferings.fromJson(cached);
  }

  async getCachedRemoteConfigs(): Promise<AppActorRemoteConfigs | null> {
    const response = await execute(METHOD_NAMES.getCachedRemoteConfigs);
    const cached = unwrapCachedResponse(response, ['items']);
    if (cached == null) {
      return null;
    }
    return AppActorRemoteConfigs.fromJson(cached);
  }

  async getCachedCustomerInfo(): Promise<AppActorCustomerInfo> {
    return AppActorCustomerInfo.fromJson(
      await execute(METHOD_NAMES.getCachedCustomerInfo)
    );
  }

  async canMakePurchases(): Promise<boolean> {
    if (Platform.OS !== 'android') {
      return true;
    }
    const response = await execute(METHOD_NAMES.canMakePurchases);
    return asBoolean(response.value) === true;
  }

  async getStorefront(): Promise<AppActorStorefront | null> {
    if (Platform.OS !== 'android') {
      return null;
    }
    const response = await execute(METHOD_NAMES.getStorefront);
    const cached = unwrapCachedResponse(response, ['store']);
    if (cached == null) {
      return null;
    }
    return AppActorStorefront.fromJson(cached);
  }

  async getStoreCapabilities(): Promise<Set<AppActorStoreCapability>> {
    if (Platform.OS !== 'android') {
      return new Set();
    }
    const response = await execute(METHOD_NAMES.getStoreCapabilities);
    const values = Array.isArray(response.value) ? response.value : [];
    return new Set(
      values
        .map((entry, index) =>
          parseStoreCapability(requireString(entry, `value[${index}]`))
        )
        .filter((entry): entry is AppActorStoreCapability => entry != null)
    );
  }

  async setAttributes(attributes: AppActorKeyValueInput): Promise<void> {
    await execute(METHOD_NAMES.setAttributes, {
      attributes: normalizeAttributes(attributes),
    });
  }

  async setAttribute(key: string, value: unknown): Promise<void> {
    validateCustomKey(key);
    await execute(METHOD_NAMES.setAttribute, {
      key,
      value: normalizeAttributeValue(value),
    });
  }

  async unsetAttribute(key: string): Promise<void> {
    validateCustomKey(key);
    await execute(METHOD_NAMES.unsetAttribute, { key });
  }

  async setEmail(email: string | null): Promise<void> {
    if (email != null) {
      validateEmail(email);
    }
    await execute(METHOD_NAMES.setEmail, { email: email ?? null });
  }

  async setDisplayName(displayName: string | null): Promise<void> {
    await execute(METHOD_NAMES.setDisplayName, {
      display_name: displayName ?? null,
    });
  }

  async setPhoneNumber(phoneNumber: string | null): Promise<void> {
    if (phoneNumber != null) {
      validatePhoneNumber(phoneNumber);
    }
    await execute(METHOD_NAMES.setPhoneNumber, {
      phone_number: phoneNumber ?? null,
    });
  }

  async setIntegrationConsent(
    purpose: AppActorIntegrationConsentPurpose,
    decision: AppActorIntegrationConsentDecision
  ): Promise<void> {
    await execute(METHOD_NAMES.setIntegrationConsent, {
      purpose: requireString(purpose, 'purpose'),
      decision: requireString(decision, 'decision'),
    });
  }

  async setIntegrationIdentifier(
    identifier: AppActorIntegrationIdentifier,
    value: string
  ): Promise<void> {
    await execute(METHOD_NAMES.setIntegrationIdentifier, {
      identifier: requireString(identifier, 'identifier'),
      value: requireString(value, 'value'),
    });
  }

  async setIntegrationIdentifiers(
    identifiers: AppActorIntegrationIdentifiersInput
  ): Promise<void> {
    const payload: JsonObject = {};
    for (const [key, value] of entriesFromInput(
      identifiers as AppActorKeyValueInput<unknown>,
      'identifiers'
    )) {
      const normalizedValue = requireString(value, `identifiers[${key}]`);
      if (Object.prototype.hasOwnProperty.call(payload, key)) {
        if (payload[key] !== normalizedValue) {
          throw new Error(
            `Conflicting values for integration identifier "${key}".`
          );
        }
        continue;
      }
      Object.defineProperty(payload, key, {
        value: normalizedValue,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    await execute(METHOD_NAMES.setIntegrationIdentifiers, {
      identifiers: payload,
    });
  }

  async clearIntegrationIdentifier(
    identifier: AppActorIntegrationIdentifier
  ): Promise<void> {
    await execute(METHOD_NAMES.clearIntegrationIdentifier, {
      identifier: requireString(identifier, 'identifier'),
    });
  }

  async collectDeviceIdentifiers(
    options?: AppActorCollectDeviceIdentifiersOptions
  ): Promise<void> {
    let payload: JsonObject = {};
    if (options !== undefined) {
      const record = requireRecord(options, 'options');
      if (record.idfa != null) {
        payload = { idfa: requireString(record.idfa, 'options.idfa') };
      }
    }
    await execute(METHOD_NAMES.collectDeviceIdentifiers, payload);
  }

  async getRemoteConfigs(): Promise<AppActorRemoteConfigs> {
    return AppActorRemoteConfigs.fromJson(
      await execute(METHOD_NAMES.getRemoteConfigs)
    );
  }

  async getRemoteConfig(key: string): Promise<AppActorRemoteConfigItem | null> {
    const response = await execute(METHOD_NAMES.getRemoteConfig, { key });
    const cached = unwrapCachedResponse(response, ['key', 'value_type']);
    if (cached == null) {
      return null;
    }
    return AppActorRemoteConfigItem.fromJson(cached);
  }

  async getRemoteConfigBool(key: string): Promise<boolean | null> {
    return (await this.getRemoteConfig(key))?.boolValue ?? null;
  }

  async getRemoteConfigString(key: string): Promise<string | null> {
    return (await this.getRemoteConfig(key))?.stringValue ?? null;
  }

  async getRemoteConfigNumber(key: string): Promise<number | null> {
    return (await this.getRemoteConfig(key))?.numberValue ?? null;
  }

  async getRemoteConfigInt(key: string): Promise<number | null> {
    const value = (await this.getRemoteConfig(key))?.numberValue;
    if (value == null) {
      return null;
    }
    return Number.isInteger(value) ? value : null;
  }

  async presentOfferCodeRedeemSheet(): Promise<void> {
    if (Platform.OS !== 'ios') {
      throw new UnsupportedError('presentOfferCodeRedeemSheet is iOS only');
    }
    await execute(METHOD_NAMES.presentOfferCodeRedeemSheet);
  }

  async getAsaDiagnostics(): Promise<AppActorAsaDiagnostics | null> {
    if (Platform.OS !== 'ios') {
      throw new UnsupportedError('getAsaDiagnostics is iOS only');
    }
    const response = await execute(METHOD_NAMES.getAsaDiagnostics);
    const cached = unwrapCachedResponse(response, [
      'attribution_completed',
      'pending_purchase_event_count',
      'debug_mode',
    ]);
    if (cached == null) {
      return null;
    }
    return AppActorAsaDiagnostics.fromJson(cached);
  }

  async getPendingAsaPurchaseEventCount(): Promise<number> {
    if (Platform.OS !== 'ios') {
      throw new UnsupportedError(
        'getPendingAsaPurchaseEventCount is iOS only'
      );
    }
    const response = await execute(METHOD_NAMES.getPendingAsaPurchaseEventCount);
    return optionalInteger(response.value, 'value') ?? 0;
  }

  async getAsaFirstInstallOnDevice(): Promise<boolean> {
    if (Platform.OS !== 'ios') {
      throw new UnsupportedError('getAsaFirstInstallOnDevice is iOS only');
    }
    const response = await execute(METHOD_NAMES.getAsaFirstInstallOnDevice);
    return asBoolean(response.value) === true;
  }

  async getAsaFirstInstallOnAccount(): Promise<boolean> {
    if (Platform.OS !== 'ios') {
      throw new UnsupportedError('getAsaFirstInstallOnAccount is iOS only');
    }
    const response = await execute(METHOD_NAMES.getAsaFirstInstallOnAccount);
    return asBoolean(response.value) === true;
  }

  async purchaseFromIntent(
    intent: AppActorPurchaseIntent
  ): Promise<AppActorPurchaseResult> {
    if (Platform.OS !== 'ios') {
      throw new UnsupportedError('purchaseFromIntent is iOS only');
    }
    const response = await execute(METHOD_NAMES.purchaseFromIntent, {
      intent_id: intent.intentId,
    });
    return AppActorPurchaseResult.fromJson(response);
  }

  parseAsWebPurchaseRedemption(
    url: string
  ): AppActorWebPurchaseRedemption | null {
    return AppActorWebPurchaseRedemption.parse(url);
  }

  async redeemWebPurchase(
    redemption: AppActorWebPurchaseRedemption
  ): Promise<AppActorWebPurchaseRedemptionResult> {
    const response = await execute(METHOD_NAMES.redeemWebPurchase, {
      token: redemption.token,
    });
    return AppActorWebPurchaseRedemptionResult.fromJson(response);
  }

  private ensureIdentityTokenSubscription(): void {
    if (this.identityTokenSubscription != null) {
      return;
    }
    this.identityTokenSubscription = addNativeEventListener(
      IDENTITY_TOKEN_REQUESTED_EVENT_NAME,
      (payload) => {
        void this.handleIdentityTokenRequested(payload);
      }
    );
  }

  private clearIdentityTokenProviderState(): void {
    this.identityTokenProviderGeneration += 1;
    this.identityTokenProvider = null;
    this.identityTokenSubscription?.remove();
    this.identityTokenSubscription = null;
  }

  private async handleIdentityTokenRequested(
    payload: JsonObject
  ): Promise<void> {
    const callId = asString(payload.call_id)?.trim();
    if (!callId) {
      return;
    }
    const forceRefresh = asBoolean(payload.force_refresh) === true;
    const provider = this.identityTokenProvider;
    if (!provider) {
      await execute(METHOD_NAMES.completeIdentityTokenRequest, {
        call_id: callId,
        error: 'Identity token provider cleared',
      }).catch(() => {});
      return;
    }

    let completion: JsonObject;
    try {
      const token = await provider(forceRefresh);
      if (this.identityTokenProvider !== provider) {
        completion = {
          call_id: callId,
          error: 'Identity token provider cleared',
        };
      } else if (token != null && typeof token !== 'string') {
        completion = {
          call_id: callId,
          error: 'Identity token provider returned a non-string value',
        };
      } else {
        completion = {
          call_id: callId,
          token: token ?? null,
        };
      }
    } catch {
      completion = {
        call_id: callId,
        error: 'Identity token provider failed',
      };
    }

    await execute(METHOD_NAMES.completeIdentityTokenRequest, completion).catch(
      () => {}
    );
  }
}
