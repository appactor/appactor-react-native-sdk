import { fromByteArray } from 'base64-js';
import { normalizePlacementAttributes } from './attributes';
import {
  METHOD_NAMES,
  addNativeEventListener,
  execute,
  hasNativeEventEmitter,
} from './bridge';
import {
  SCREEN_UI_EVENTS,
  isValidEnvironment,
  normalizeActionResult,
  parseScreenEvent,
  parseUIBridgeInfo,
  parseUICapabilityCheck,
  type AppActorConfigureUIOptions,
  type AppActorPreloadPlacementOptions,
  type AppActorPresentPlacementOptions,
  type AppActorPresentPreviewOptions,
  type AppActorScreenCustomActionHandler,
  type AppActorScreenCustomActionResult,
  type AppActorScreenEvent,
  type AppActorScreenGlobalEventHandler,
  type AppActorScreenUrlOpener,
  type AppActorUIBridgeInfo,
  type AppActorUICapabilityCheck,
} from './screen-models';
import {
  AppActorError,
  asBoolean,
  asString,
  isRecord,
  requireRecord,
  requireString,
  type AppActorEventSubscription,
  type JsonObject,
} from './types';

const APP_ACTOR_UI_SINGLETON_GUARD = Symbol('AppActorUI.singleton');
const MIN_TIMEOUT_MS = 1;
const MAX_TIMEOUT_MS = 3_600_000;
const MAX_EARLY_BUFFER_IDS = 8;
const MAX_EARLY_EVENTS_PER_ID = 16;

type PresentationEntry = {
  readonly presentationId: string;
  readonly placementKey: string | null;
  readonly dismissOnPurchase: boolean;
  readonly onEvent?: (event: AppActorScreenEvent) => void;
  autoDismissRequested: boolean;
};

type ScreenEventListener = (event: AppActorScreenEvent) => void;

function requireNonBlank(value: string, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${fieldName} must not be empty.`);
  }
  return value;
}

function validateTimeoutMs(timeoutMs?: number): number | undefined {
  if (timeoutMs === undefined) {
    return undefined;
  }
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < MIN_TIMEOUT_MS ||
    timeoutMs > MAX_TIMEOUT_MS
  ) {
    throw new Error(
      `timeoutMs must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}.`
    );
  }
  return timeoutMs;
}

function encodeFallbackScreens(
  fallbackScreens: Record<string, Uint8Array | ArrayBuffer>
): Record<string, string> {
  const record = requireRecord(fallbackScreens, 'fallbackScreens');
  const encoded: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    requireNonBlank(key, 'fallbackScreens key');
    let bytes: Uint8Array;
    if (value instanceof Uint8Array) {
      bytes = value;
    } else if (value instanceof ArrayBuffer) {
      bytes = new Uint8Array(value);
    } else {
      throw new Error(
        `fallbackScreens["${key}"] must be a Uint8Array or ArrayBuffer.`
      );
    }
    if (bytes.byteLength === 0) {
      throw new Error(`fallbackScreens["${key}"] must not be empty.`);
    }
    encoded[key] = fromByteArray(bytes);
  }
  return encoded;
}

function isDevelopmentRuntime(): boolean {
  return typeof __DEV__ === 'boolean' ? __DEV__ : false;
}

function logCallbackError(label: string, error: unknown): void {
  if (isDevelopmentRuntime()) {
    const logger =
      typeof console.debug === 'function' ? console.debug : console.log;
    logger(
      `[AppActorUI] ${label}: ` +
        (error instanceof Error ? error.message : String(error))
    );
  }
}

function safeInvokeEventCallback(
  callback: ((event: AppActorScreenEvent) => void) | undefined,
  event: AppActorScreenEvent
): void {
  if (!callback) {
    return;
  }
  try {
    callback(event);
  } catch (error) {
    logCallbackError('Screen event callback failed', error);
  }
}

function safeInvokeGlobalEventCallback(
  callback: AppActorScreenGlobalEventHandler | null,
  placementKey: string | null,
  event: AppActorScreenEvent
): void {
  if (!callback) {
    return;
  }
  try {
    callback(placementKey, event);
  } catch (error) {
    logCallbackError('Global screen event callback failed', error);
  }
}

function shouldAutoDismiss(event: AppActorScreenEvent): boolean {
  if (event.type === 'purchase') {
    return (
      event.outcome.status === 'success' || event.outcome.status === 'queued'
    );
  }
  if (event.type === 'restore') {
    return (
      event.outcome.status === 'success' &&
      ((event.outcome.activeEntitlementCount ?? 0) > 0 ||
        (event.outcome.activeEntitlementKeys?.length ?? 0) > 0)
    );
  }
  return false;
}

/**
 * Cross-platform modal screen bridge for presenting placements, previews, and
 * handling custom actions and external URL opens.
 */
export class AppActorUI {
  static readonly instance = new AppActorUI(APP_ACTOR_UI_SINGLETON_GUARD);

  /** Stream of all screen lifecycle, commerce, and action events from native. */
  readonly onScreenEvent = {
    addListener: (listener: ScreenEventListener): AppActorEventSubscription =>
      this.subscribeToScreenEvents(listener),
    listen: (listener: ScreenEventListener): AppActorEventSubscription =>
      this.subscribeToScreenEvents(listener),
  };

  private _onEvent: AppActorScreenGlobalEventHandler | null = null;
  private listenersAttached = false;
  private listenerSubscriptions: AppActorEventSubscription[] = [];
  private readonly screenEventListeners = new Set<{
    readonly listener: ScreenEventListener;
  }>();
  private pendingPresentations = 0;
  private presentationGeneration = 0;
  private readonly presentations = new Map<string, PresentationEntry>();
  private readonly earlyEvents = new Map<string, AppActorScreenEvent[]>();
  private readonly earlyEventOrder: string[] = [];
  private readonly actionHandlers = new Map<
    string,
    AppActorScreenCustomActionHandler
  >();
  private urlOpener: AppActorScreenUrlOpener | null = null;

  private constructor(guard: symbol) {
    if (guard !== APP_ACTOR_UI_SINGLETON_GUARD) {
      throw new Error(
        'AppActorUI cannot be instantiated directly. Use AppActorUI.instance.'
      );
    }
  }

  /** Whether at least one tracked screen presentation is currently active. */
  get isPresenting(): boolean {
    return this.presentations.size > 0;
  }

  /**
   * Optional global listener invoked for every tracked screen event after any
   * presentation-local `onEvent` callback and before `onScreenEvent`.
   * `placementKey` is `null` for previews.
   */
  get onEvent(): AppActorScreenGlobalEventHandler | null {
    return this._onEvent;
  }

  set onEvent(handler: AppActorScreenGlobalEventHandler | null) {
    this._onEvent = handler ?? null;
    if (this._onEvent) {
      this.ensureUiEventListeners();
    }
  }

  /** Returns version, platform, and supported capability metadata from native. */
  async getBridgeInfo(): Promise<AppActorUIBridgeInfo> {
    return parseUIBridgeInfo(await execute(METHOD_NAMES.getUiBridgeInfo));
  }

  /** Checks whether the native UI bridge supports all required capabilities. */
  async checkCapabilities(
    required: readonly string[]
  ): Promise<AppActorUICapabilityCheck> {
    if (!Array.isArray(required)) {
      throw new Error('required must be an array of capability names.');
    }
    const list = required.map((item, index) =>
      requireString(item, `required[${index}]`)
    );
    const response = await execute(METHOD_NAMES.checkUiCapabilities, {
      required: list,
    });
    return parseUICapabilityCheck(response);
  }

  /** Configures environment, optional app identifier, and offline fallback payloads. */
  async configure(options: AppActorConfigureUIOptions = {}): Promise<void> {
    const payload: JsonObject = {};
    if (options.environment !== undefined) {
      if (!isValidEnvironment(options.environment)) {
        throw new Error('environment must be "production" or "sandbox".');
      }
      payload.environment = options.environment;
    }
    if (options.appId !== undefined) {
      payload.app_id = requireString(options.appId, 'appId');
    }
    if (options.fallbackScreens !== undefined) {
      payload.fallback_screens = encodeFallbackScreens(options.fallbackScreens);
    }
    await execute(METHOD_NAMES.configureUi, payload);
  }

  /** Preloads the eligible screen for a placement key. */
  async preloadPlacement(
    placementKey: string,
    options: AppActorPreloadPlacementOptions = {}
  ): Promise<void> {
    requireNonBlank(placementKey, 'placementKey');
    const timeoutMs = validateTimeoutMs(options.timeoutMs);
    const payload: JsonObject = {
      placement_key: placementKey,
      ...(options.attributes !== undefined
        ? { attributes: normalizePlacementAttributes(options.attributes) }
        : {}),
      ...(timeoutMs !== undefined ? { timeout_ms: timeoutMs } : {}),
    };
    await execute(METHOD_NAMES.preloadPlacement, payload);
  }

  /** Presents the eligible screen for a placement key. */
  async presentPlacement(
    placementKey: string,
    options: AppActorPresentPlacementOptions = {}
  ): Promise<void> {
    requireNonBlank(placementKey, 'placementKey');
    const timeoutMs = validateTimeoutMs(options.timeoutMs);
    const payload: JsonObject = {
      placement_key: placementKey,
      ...(options.attributes !== undefined
        ? { attributes: normalizePlacementAttributes(options.attributes) }
        : {}),
      ...(timeoutMs !== undefined ? { timeout_ms: timeoutMs } : {}),
      ...(options.animated !== undefined
        ? { animated: options.animated }
        : {}),
    };
    await this.presentWithMethod(
      METHOD_NAMES.presentPlacement,
      payload,
      placementKey,
      options.dismissOnPurchase ?? true,
      options.onEvent
    );
  }

  /** Presents a preview screen from a preview token or URL. */
  async presentPreview(
    tokenOrUrl: string,
    options: AppActorPresentPreviewOptions = {}
  ): Promise<void> {
    requireNonBlank(tokenOrUrl, 'tokenOrUrl');
    const timeoutMs = validateTimeoutMs(options.timeoutMs);
    const payload: JsonObject = {
      token_or_url: tokenOrUrl,
      ...(timeoutMs !== undefined ? { timeout_ms: timeoutMs } : {}),
      ...(options.animated !== undefined
        ? { animated: options.animated }
        : {}),
    };
    await this.presentWithMethod(
      METHOD_NAMES.presentPreview,
      payload,
      null,
      options.dismissOnPurchase ?? true,
      options.onEvent
    );
  }

  /**
   * Dismisses the active tracked screen presentation, if any.
   * Returns `false` when no presentation is tracked or if native dismissal fails.
   */
  async dismiss(): Promise<boolean> {
    const presentationId = this.getActivePresentationId();
    if (presentationId === undefined) {
      return false;
    }
    try {
      const response = await execute(METHOD_NAMES.dismissScreen, {
        presentation_id: presentationId,
      });
      return asBoolean(response.dismissed) === true;
    } catch {
      return false;
    }
  }

  /** Registers a handler for a named screen custom action. */
  async registerScreenAction(
    name: string,
    handler: AppActorScreenCustomActionHandler
  ): Promise<void> {
    const normalizedName = requireNonBlank(name, 'Action name').trim();
    this.ensureUiEventListeners();
    const hadPrevious = this.actionHandlers.has(normalizedName);
    const previous = this.actionHandlers.get(normalizedName);
    this.actionHandlers.set(normalizedName, handler);
    try {
      await execute(METHOD_NAMES.registerScreenAction, {
        name: normalizedName,
      });
    } catch (error) {
      if (this.actionHandlers.get(normalizedName) === handler) {
        if (hadPrevious && previous) {
          this.actionHandlers.set(normalizedName, previous);
        } else {
          this.actionHandlers.delete(normalizedName);
        }
      }
      throw error;
    }
  }

  /** Unregisters a previously registered screen custom action handler. */
  async unregisterScreenAction(name: string): Promise<void> {
    const normalizedName = requireNonBlank(name, 'Action name').trim();
    this.actionHandlers.delete(normalizedName);
    await execute(METHOD_NAMES.unregisterScreenAction, {
      name: normalizedName,
    });
  }

  /** Installs or clears the host app handler for external URLs opened by screens. */
  async registerUrlOpener(
    handler: AppActorScreenUrlOpener | null
  ): Promise<void> {
    if (handler == null) {
      this.urlOpener = null;
      await execute(METHOD_NAMES.setUrlOpenerEnabled, { enabled: false });
      return;
    }
    this.ensureUiEventListeners();
    const previous = this.urlOpener;
    this.urlOpener = handler;
    try {
      await execute(METHOD_NAMES.setUrlOpenerEnabled, { enabled: true });
    } catch (error) {
      if (this.urlOpener === handler) {
        this.urlOpener = previous;
      }
      throw error;
    }
  }

  /**
   * Clears active presentations and buffered events without removing
   * app-wide `onEvent`, action, or URL opener handlers.
   * @internal
   */
  resetActivePresentations(): void {
    this.presentationGeneration += 1;
    this.presentations.clear();
    this.clearEarlyEvents();
  }

  /**
   * Resets all in-memory state and detaches internal native listeners.
   * Intended for unit tests.
   */
  resetForTesting(): void {
    this.resetActivePresentations();
    this.pendingPresentations = 0;
    this._onEvent = null;
    this.screenEventListeners.clear();
    this.actionHandlers.clear();
    this.urlOpener = null;
    this.detachUiEventListeners();
  }

  private getActivePresentationId(): string | undefined {
    let activeId: string | undefined;
    for (const id of this.presentations.keys()) {
      activeId = id;
    }
    return activeId;
  }

  private subscribeToScreenEvents(
    listener: ScreenEventListener
  ): AppActorEventSubscription {
    if (!hasNativeEventEmitter()) {
      throw new AppActorError({
        code: AppActorError.codeNativeBridge,
        message: 'AppActor native event emitter is not linked.',
      });
    }
    this.ensureUiEventListeners();
    const entry = { listener };
    this.screenEventListeners.add(entry);
    return {
      remove: () => {
        this.screenEventListeners.delete(entry);
      },
    };
  }

  private async presentWithMethod(
    method: string,
    payload: JsonObject,
    placementKey: string | null,
    dismissOnPurchase: boolean,
    onEvent?: (event: AppActorScreenEvent) => void
  ): Promise<void> {
    this.ensureUiEventListeners();
    this.pendingPresentations += 1;
    const generation = this.presentationGeneration;
    try {
      const response = await execute(method, payload);
      const presentationId = requireNonBlank(
        requireString(response.presentation_id, 'presentation_id'),
        'presentation_id'
      );
      if (generation !== this.presentationGeneration) {
        void execute(METHOD_NAMES.dismissScreen, {
          presentation_id: presentationId,
        }).catch(() => undefined);
        return;
      }
      const entry: PresentationEntry = {
        presentationId,
        placementKey,
        dismissOnPurchase,
        onEvent,
        autoDismissRequested: false,
      };
      this.presentations.set(presentationId, entry);

      const buffered = this.takeEarlyEvents(presentationId);
      for (const event of buffered) {
        this.deliverTrackedEvent(entry, event);
      }
    } finally {
      this.pendingPresentations = Math.max(0, this.pendingPresentations - 1);
      if (this.pendingPresentations === 0) {
        this.flushUnclaimedEarlyEvents();
      }
    }
  }

  private ensureUiEventListeners(): void {
    if (this.listenersAttached) {
      return;
    }
    this.listenerSubscriptions = [
      addNativeEventListener(SCREEN_UI_EVENTS.screenEvent, (payload) => {
        this.handleScreenEventPayload(payload);
      }),
      addNativeEventListener(SCREEN_UI_EVENTS.actionRequested, (payload) => {
        void this.handleActionRequested(payload);
      }),
      addNativeEventListener(SCREEN_UI_EVENTS.urlOpenRequested, (payload) => {
        void this.handleUrlOpenRequested(payload);
      }),
    ];
    this.listenersAttached = true;
  }

  private detachUiEventListeners(): void {
    for (const subscription of this.listenerSubscriptions) {
      subscription.remove();
    }
    this.listenerSubscriptions = [];
    this.listenersAttached = false;
  }

  private handleScreenEventPayload(payload: JsonObject): void {
    let event: AppActorScreenEvent;
    try {
      event = parseScreenEvent(payload);
    } catch (error) {
      logCallbackError('Dropped malformed screen event', error);
      return;
    }

    const entry = this.presentations.get(event.presentationId);
    if (entry) {
      this.deliverTrackedEvent(entry, event);
      return;
    }

    if (this.pendingPresentations > 0) {
      this.bufferEarlyEvent(event);
      return;
    }

    this.emitToScreenEventListeners(event);
  }

  private deliverTrackedEvent(
    entry: PresentationEntry,
    event: AppActorScreenEvent
  ): void {
    if (event.type === 'dismissed') {
      if (this.presentations.get(entry.presentationId) === entry) {
        this.presentations.delete(entry.presentationId);
      }
      this.takeEarlyEvents(entry.presentationId);
    }

    safeInvokeEventCallback(entry.onEvent, event);
    safeInvokeGlobalEventCallback(this._onEvent, entry.placementKey, event);
    this.emitToScreenEventListeners(event);

    if (
      this.presentations.get(entry.presentationId) === entry &&
      entry.dismissOnPurchase &&
      !entry.autoDismissRequested &&
      shouldAutoDismiss(event)
    ) {
      entry.autoDismissRequested = true;
      void execute(METHOD_NAMES.dismissScreen, {
        presentation_id: entry.presentationId,
      }).catch(() => undefined);
    }
  }

  private emitToScreenEventListeners(event: AppActorScreenEvent): void {
    for (const entry of Array.from(this.screenEventListeners)) {
      safeInvokeEventCallback(entry.listener, event);
    }
  }

  private bufferEarlyEvent(event: AppActorScreenEvent): void {
    const id = event.presentationId;
    let queue = this.earlyEvents.get(id);
    if (!queue) {
      if (this.earlyEventOrder.length >= MAX_EARLY_BUFFER_IDS) {
        const oldestId = this.earlyEventOrder.shift();
        if (oldestId !== undefined) {
          this.earlyEvents.delete(oldestId);
        }
      }
      queue = [];
      this.earlyEventOrder.push(id);
      this.earlyEvents.set(id, queue);
    }
    queue.push(event);
    if (queue.length > MAX_EARLY_EVENTS_PER_ID) {
      queue.shift();
    }
  }

  private takeEarlyEvents(presentationId: string): AppActorScreenEvent[] {
    const buffered = this.earlyEvents.get(presentationId);
    if (!buffered) {
      return [];
    }
    this.earlyEvents.delete(presentationId);
    const index = this.earlyEventOrder.indexOf(presentationId);
    if (index >= 0) {
      this.earlyEventOrder.splice(index, 1);
    }
    return buffered;
  }

  private flushUnclaimedEarlyEvents(): void {
    for (const id of this.earlyEventOrder) {
      const queue = this.earlyEvents.get(id);
      if (!queue) {
        continue;
      }
      for (const event of queue) {
        this.emitToScreenEventListeners(event);
      }
    }
    this.clearEarlyEvents();
  }

  private clearEarlyEvents(): void {
    this.earlyEvents.clear();
    this.earlyEventOrder.length = 0;
  }

  private async handleActionRequested(payload: JsonObject): Promise<void> {
    const callId = asString(payload.call_id);
    const name = asString(payload.name)?.trim();
    if (!callId || !name) {
      return;
    }

    const handler = this.actionHandlers.get(name);
    if (!handler) {
      return;
    }

    const actionId = asString(payload.action_id);
    const screenId = asString(payload.screen_id) ?? '';
    const params = isRecord(payload.params) ? payload.params : {};
    const actionPayload = asString(payload.payload) ?? null;

    let result: AppActorScreenCustomActionResult;
    try {
      const rawResult = await handler({
        actionId: actionId ?? '',
        name,
        screenId,
        params,
        payload: actionPayload,
      });
      result = normalizeActionResult(rawResult);
    } catch (error) {
      result = {
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      };
    }

    const completion: JsonObject = {
      call_id: callId,
      ...(actionId !== undefined ? { action_id: actionId } : {}),
      status: result.status,
      ...(result.status === 'completed' && result.value != null
        ? { value: result.value }
        : {}),
      ...(result.status === 'failed' && result.message != null
        ? { message: result.message }
        : {}),
    };

    try {
      await execute(METHOD_NAMES.completeScreenAction, completion);
    } catch {
      // Ignore bridge teardown or expired-call errors after native completion.
    }
  }

  private async handleUrlOpenRequested(payload: JsonObject): Promise<void> {
    const callId = asString(payload.call_id);
    const url = asString(payload.url);
    if (!callId || !url) {
      return;
    }

    const handler = this.urlOpener;
    if (!handler) {
      return;
    }

    let opened = false;
    try {
      const result = await handler({
        url,
        isDeepLink: asBoolean(payload.is_deep_link) === true,
        screenId: asString(payload.screen_id) ?? null,
      });
      opened = result === true;
    } catch {
      opened = false;
    }

    try {
      await execute(METHOD_NAMES.completeUrlOpen, {
        call_id: callId,
        opened,
      });
    } catch {
      // Ignore bridge teardown or expired-call errors after native completion.
    }
  }
}
