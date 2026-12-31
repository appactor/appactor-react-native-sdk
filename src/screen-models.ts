import {
  asBoolean,
  asString,
  ensureRecord,
  isRecord,
  optionalInteger,
  optionalString,
  optionalStringArray,
  requireString,
  type JsonObject,
} from './types';
import type { AppActorKeyValueInput } from './attributes';

/** Delivery environment for live placement screens. */
export type AppActorScreenEnvironment = 'production' | 'sandbox';

/** Result returned by a registered screen custom action handler. */
export type AppActorScreenCustomActionResult =
  | { status: 'completed'; value?: string | null }
  | { status: 'cancelled' }
  | { status: 'failed'; message?: string | null }
  | { status: 'ignored' }
  | { status: 'denied' }
  | { status: 'restricted' }
  | { status: 'unavailable' };

/** Context passed to a registered screen custom action handler. */
export type AppActorScreenActionContext = {
  readonly actionId: string;
  readonly name: string;
  readonly screenId: string;
  readonly params: Record<string, unknown>;
  readonly answers: Record<string, unknown>;
  readonly payload: string | null;
};

/** Request passed to the host app's external URL opener. */
export type AppActorScreenUrlRequest = {
  readonly url: string;
  readonly isDeepLink: boolean;
  readonly screenId: string | null;
};

/** Terminal purchase outcome emitted by a presented screen. */
export type AppActorScreenPurchaseOutcome =
  | {
      status: 'success';
      packageKey: string | null;
      productId: string | null;
      transactionId: string | null;
      activeEntitlementKeys: string[] | null;
    }
  | {
      status: 'queued';
      packageKey: string | null;
      productId: string | null;
      transactionId: string | null;
      activeEntitlementKeys: string[] | null;
    }
  | {
      status: 'pending';
      packageKey: string | null;
      productId: string | null;
    }
  | {
      status: 'cancelled';
      packageKey: string | null;
      productId: string | null;
    }
  | {
      status: 'failed';
      packageKey: string | null;
      productId: string | null;
      code: string | null;
      message: string;
    }
  | {
      status: 'unknown';
      rawOutcome: string | null;
      packageKey: string | null;
      productId: string | null;
      code: string | null;
      message: string | null;
    };

/** Terminal restore outcome emitted by a presented screen. */
export type AppActorScreenRestoreOutcome =
  | {
      status: 'success';
      activeEntitlementCount: number | null;
      activeEntitlementKeys: string[] | null;
    }
  | {
      status: 'cancelled';
    }
  | {
      status: 'failed';
      code?: string | null;
      message: string;
    }
  | {
      status: 'unknown';
      rawOutcome: string | null;
      message: string | null;
    };

/** Lifecycle, commerce, and action events emitted for a presented screen. */
export type AppActorScreenEvent =
  | { type: 'presented'; presentationId: string }
  | { type: 'dismissed'; presentationId: string }
  | {
      type: 'answers_collected';
      presentationId: string;
      answers: Record<string, unknown>;
    }
  | {
      type: 'purchase';
      presentationId: string;
      outcome: AppActorScreenPurchaseOutcome;
    }
  | {
      type: 'restore';
      presentationId: string;
      outcome: AppActorScreenRestoreOutcome;
    }
  | {
      type: 'custom_action';
      presentationId: string;
      name: string;
      payload: string | null;
    }
  | {
      type: 'custom_action_completed';
      presentationId: string;
      name: string;
      value: string | null;
    }
  | {
      type: 'custom_action_failed';
      presentationId: string;
      name: string;
      message: string | null;
    }
  | { type: 'flow_requested'; presentationId: string; flowId: string }
  | { type: 'offer_code_redemption_requested'; presentationId: string }
  | { type: 'manage_subscriptions_requested'; presentationId: string }
  | { type: 'unknown'; presentationId: string; rawType: string };

/** Metadata describing the native UI bridge implementation. */
export type AppActorUIBridgeInfo = {
  readonly contractVersion: number;
  readonly sdkVersion: string;
  readonly platform: string;
  readonly capabilities: readonly string[];
};

/** Result of checking whether required UI bridge capabilities are supported. */
export type AppActorUICapabilityCheck = {
  readonly supported: boolean;
  readonly missing: readonly string[];
};

/** Options passed to `AppActorUI.instance.configure`. */
export type AppActorConfigureUIOptions = {
  environment?: AppActorScreenEnvironment;
  appId?: string;
  fallbackScreens?: Record<string, Uint8Array | ArrayBuffer>;
};

/** Options passed to `AppActorUI.instance.preloadPlacement`. */
export type AppActorPreloadPlacementOptions = {
  attributes?: AppActorKeyValueInput;
  timeoutMs?: number;
};

/** Options passed to `AppActorUI.instance.presentPlacement`. */
export type AppActorPresentPlacementOptions = {
  attributes?: AppActorKeyValueInput;
  timeoutMs?: number;
  animated?: boolean;
  /** Automatically dismiss after a successful/queued purchase or restore with active entitlements. Defaults to `true`. */
  dismissOnPurchase?: boolean;
  onEvent?: (event: AppActorScreenEvent) => void;
};

/** Options passed to `AppActorUI.instance.presentPreview`. */
export type AppActorPresentPreviewOptions = {
  timeoutMs?: number;
  animated?: boolean;
  /** Automatically dismiss after a successful/queued purchase or restore with active entitlements. Defaults to `true`. */
  dismissOnPurchase?: boolean;
  onEvent?: (event: AppActorScreenEvent) => void;
};

/** Global handler invoked for tracked screen events with the placement key (`null` for previews). */
export type AppActorScreenGlobalEventHandler = (
  placementKey: string | null,
  event: AppActorScreenEvent
) => void;

/** Handler invoked when a presented screen triggers a named custom action. */
export type AppActorScreenCustomActionHandler = (
  context: AppActorScreenActionContext
) =>
  | AppActorScreenCustomActionResult
  | Promise<AppActorScreenCustomActionResult>;

/** Handler invoked when a presented screen requests opening an external URL. */
export type AppActorScreenUrlOpener = (
  request: AppActorScreenUrlRequest
) => boolean | Promise<boolean>;

export const SCREEN_UI_EVENTS = {
  screenEvent: 'screen_event',
  actionRequested: 'screen_action_requested',
  urlOpenRequested: 'screen_url_open_requested',
} as const;

const VALID_ENVIRONMENTS = new Set<string>(['production', 'sandbox']);

const VALID_ACTION_RESULT_STATUSES = new Set<string>([
  'completed',
  'cancelled',
  'failed',
  'ignored',
  'denied',
  'restricted',
  'unavailable',
]);

export function isValidEnvironment(
  value: unknown
): value is AppActorScreenEnvironment {
  return typeof value === 'string' && VALID_ENVIRONMENTS.has(value);
}

export function normalizeActionResult(
  value: unknown
): AppActorScreenCustomActionResult {
  if (!isRecord(value)) {
    return { status: 'failed', message: 'Invalid action result.' };
  }
  const status = asString(value.status);
  if (!status || !VALID_ACTION_RESULT_STATUSES.has(status)) {
    return { status: 'failed', message: 'Invalid action result status.' };
  }
  if (status === 'completed') {
    const resultValue =
      typeof value.value === 'string' ? value.value : undefined;
    return resultValue !== undefined
      ? { status: 'completed', value: resultValue }
      : { status: 'completed' };
  }
  if (status === 'failed') {
    const message =
      typeof value.message === 'string' ? value.message : undefined;
    return message !== undefined
      ? { status: 'failed', message }
      : { status: 'failed' };
  }
  return {
    status: status as Exclude<
      AppActorScreenCustomActionResult['status'],
      'completed' | 'failed'
    >,
  };
}

function parseOptionalStringList(
  value: unknown,
  fieldName: string
): string[] | null {
  return value == null ? null : optionalStringArray(value, fieldName);
}

function parsePurchaseOutcome(
  json: JsonObject
): AppActorScreenPurchaseOutcome {
  const rawOutcome = optionalString(json.outcome, 'outcome');
  const packageKey = optionalString(json.package_key, 'package_key') ?? null;
  const productId = optionalString(json.product_id, 'product_id') ?? null;
  const transactionId =
    optionalString(json.transaction_id, 'transaction_id') ?? null;
  const activeEntitlementKeys = parseOptionalStringList(
    json.active_entitlement_keys,
    'active_entitlement_keys'
  );
  const code = optionalString(json.code, 'code') ?? null;
  const message = optionalString(json.message, 'message') ?? null;

  switch (rawOutcome) {
    case 'success':
      return {
        status: 'success',
        packageKey,
        productId,
        transactionId,
        activeEntitlementKeys,
      };
    case 'queued':
      return {
        status: 'queued',
        packageKey,
        productId,
        transactionId,
        activeEntitlementKeys,
      };
    case 'pending':
      return { status: 'pending', packageKey, productId };
    case 'cancelled':
      return { status: 'cancelled', packageKey, productId };
    case 'failed':
      return {
        status: 'failed',
        packageKey,
        productId,
        code,
        message: message ?? '',
      };
    default:
      return {
        status: 'unknown',
        rawOutcome: rawOutcome ?? null,
        packageKey,
        productId,
        code,
        message,
      };
  }
}

function parseRestoreOutcome(json: JsonObject): AppActorScreenRestoreOutcome {
  const rawOutcome = optionalString(json.outcome, 'outcome');
  const activeEntitlementCount =
    optionalInteger(
      json.active_entitlement_count,
      'active_entitlement_count'
    ) ?? null;
  const activeEntitlementKeys = parseOptionalStringList(
    json.active_entitlement_keys,
    'active_entitlement_keys'
  );
  const message = optionalString(json.message, 'message') ?? null;

  switch (rawOutcome) {
    case 'success':
      return {
        status: 'success',
        activeEntitlementCount,
        activeEntitlementKeys,
      };
    case 'cancelled':
      return { status: 'cancelled' };
    case 'failed':
      return {
        status: 'failed',
        code: optionalString(json.code, 'code') ?? null,
        message: message ?? '',
      };
    default:
      return {
        status: 'unknown',
        rawOutcome: rawOutcome ?? null,
        message,
      };
  }
}

/** Decodes a native `screen_event` JSON payload into a typed event object. */
export function parseScreenEvent(json: JsonObject): AppActorScreenEvent {
  const presentationId = requireString(json.presentation_id, 'presentation_id');
  const rawType = requireString(json.type, 'type');

  switch (rawType) {
    case 'presented':
      return { type: 'presented', presentationId };
    case 'dismissed':
      return { type: 'dismissed', presentationId };
    case 'answers_collected':
      return {
        type: 'answers_collected',
        presentationId,
        answers: ensureRecord(json.answers),
      };
    case 'purchase':
      return {
        type: 'purchase',
        presentationId,
        outcome: parsePurchaseOutcome(json),
      };
    case 'restore':
      return {
        type: 'restore',
        presentationId,
        outcome: parseRestoreOutcome(json),
      };
    case 'custom_action':
      return {
        type: 'custom_action',
        presentationId,
        name: optionalString(json.name, 'name') ?? '',
        payload: optionalString(json.payload, 'payload') ?? null,
      };
    case 'custom_action_completed':
      return {
        type: 'custom_action_completed',
        presentationId,
        name: optionalString(json.name, 'name') ?? '',
        value: optionalString(json.value, 'value') ?? null,
      };
    case 'custom_action_failed':
      return {
        type: 'custom_action_failed',
        presentationId,
        name: optionalString(json.name, 'name') ?? '',
        message: optionalString(json.message, 'message') ?? null,
      };
    case 'flow_requested':
      return {
        type: 'flow_requested',
        presentationId,
        flowId: optionalString(json.flow_id, 'flow_id') ?? '',
      };
    case 'offer_code_redemption_requested':
      return { type: 'offer_code_redemption_requested', presentationId };
    case 'manage_subscriptions_requested':
      return { type: 'manage_subscriptions_requested', presentationId };
    default:
      return { type: 'unknown', presentationId, rawType };
  }
}

export function parseUIBridgeInfo(json: JsonObject): AppActorUIBridgeInfo {
  return {
    contractVersion: optionalInteger(json.contract_version, 'contract_version') ?? 0,
    sdkVersion: optionalString(json.sdk_version, 'sdk_version') ?? '',
    platform: optionalString(json.platform, 'platform') ?? '',
    capabilities: optionalStringArray(json.capabilities, 'capabilities'),
  };
}

export function parseUICapabilityCheck(
  json: JsonObject
): AppActorUICapabilityCheck {
  return {
    supported: asBoolean(json.supported) === true,
    missing: optionalStringArray(json.missing, 'missing'),
  };
}
