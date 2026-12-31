import contract from '../../contract/bridge.json';
import commerceFixtures from './fixtures/screen-commerce.json';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

type ExecuteFn = (method: string, payload: string) => Promise<string | null>;
type RawEventListener = (event: { name?: string; json?: string }) => void;

var mockExecute: jest.MockedFunction<ExecuteFn>;
var mockListeners!: Array<{ callback: RawEventListener; remove: jest.Mock }>;

jest.mock('react-native', () => {
  mockExecute = jest.fn<ExecuteFn>();
  mockListeners = [];

  return {
    TurboModuleRegistry: { get: () => null },
    NativeModules: {
      AppactorReactNative: {
        execute: mockExecute,
      },
    },
    NativeEventEmitter: jest.fn().mockImplementation(() => ({
      addListener: (_eventName: string, callback: RawEventListener) => {
        const remove = jest.fn(() => {
          const idx = mockListeners.findIndex(
            (entry) => entry.callback === callback
          );
          if (idx >= 0) {
            mockListeners.splice(idx, 1);
          }
        });
        mockListeners.push({ callback, remove });
        return { remove };
      },
    })),
    Platform: {
      OS: 'ios',
      select: ({ ios, android }: { ios?: string; android?: string }) =>
        ios ?? android,
    },
  };
});

import {
  AppActor,
  AppActorError,
  AppActorUI,
  type AppActorScreenEvent,
} from '../index';
import { METHOD_NAMES } from '../bridge';
import { SCREEN_UI_EVENTS } from '../screen-models';

function success(value: unknown): string {
  return JSON.stringify({ success: value });
}

function emitNative(name: string, payload: Record<string, unknown>): void {
  const json = JSON.stringify(payload);
  for (const entry of mockListeners) {
    entry.callback({ name, json });
  }
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('AppActorUI bridge', () => {
  beforeEach(() => {
    mockExecute.mockReset();
    mockExecute.mockResolvedValue(success(true));
    AppActorUI.instance.resetForTesting();
    mockListeners.splice(0, mockListeners.length);
  });

  afterEach(() => {
    AppActorUI.instance.resetForTesting();
  });

  it('matches canonical bridge.json UI methods, events, and error codes', () => {
    const methodValues = Object.values(METHOD_NAMES) as string[];
    for (const method of contract.ui_bridge.methods) {
      expect(methodValues).toContain(method);
    }

    const eventValues = Object.values(SCREEN_UI_EVENTS) as string[];
    expect(eventValues.sort()).toEqual([...contract.ui_bridge.events].sort());

    const expectedErrorCodes = [
      ['screen_not_configured', AppActorError.codeScreenNotConfigured, 3001],
      ['screen_timeout', AppActorError.codeScreenTimeout, 3002],
      ['screen_skipped', AppActorError.codeScreenSkipped, 3003],
      ['screen_already_presented', AppActorError.codeScreenAlreadyPresented, 3004],
      ['screen_no_presenter', AppActorError.codeScreenNoPresenter, 3005],
      ['screen_failed', AppActorError.codeScreenFailed, 3006],
      ['unsupported_capability', AppActorError.codeUnsupportedCapability, 3007],
      ['process_lost', AppActorError.codeProcessLost, 3008],
    ] as const;

    for (const [key, constant, code] of expectedErrorCodes) {
      expect(contract.ui_bridge.error_codes[key]).toBe(code);
      expect(constant).toBe(code);
      const err = new AppActorError({ code, message: key });
      expect(err.isScreenError).toBe(true);
      expect(err.isSdkError).toBe(true);
      expect(err.isPluginError).toBe(false);
    }

    const sdkErr = new AppActorError({
      code: AppActorError.codeNetwork,
      message: 'network',
    });
    expect(sdkErr.isScreenError).toBe(false);
    expect(sdkErr.isSdkError).toBe(true);
  });

  it('fetches bridge info and checks capabilities', async () => {
    mockExecute
      .mockResolvedValueOnce(
        success({
          contract_version: 1,
          sdk_version: '0.1.3',
          platform: 'ios',
          capabilities: ['modal_presentation', 'preview_presentation'],
        })
      )
      .mockResolvedValueOnce(
        success({
          supported: false,
          missing: ['offline_fallbacks'],
        })
      );

    await expect(AppActorUI.instance.getBridgeInfo()).resolves.toEqual({
      contractVersion: 1,
      sdkVersion: '0.1.3',
      platform: 'ios',
      capabilities: ['modal_presentation', 'preview_presentation'],
    });

    await expect(
      AppActorUI.instance.checkCapabilities([
        'modal_presentation',
        'offline_fallbacks',
      ])
    ).resolves.toEqual({
      supported: false,
      missing: ['offline_fallbacks'],
    });

    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      'check_ui_capabilities',
      JSON.stringify({
        required: ['modal_presentation', 'offline_fallbacks'],
      })
    );
  });

  it('encodes fallback screens as base64 and validates configure options', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const arrayBuffer = new Uint8Array([65, 66, 67]).buffer;

    await AppActorUI.instance.configure({
      environment: 'sandbox',
      appId: 'app_123',
      fallbackScreens: {
        onboarding: bytes,
        paywall: arrayBuffer,
      },
    });

    expect(mockExecute).toHaveBeenCalledWith(
      'configure_ui',
      JSON.stringify({
        environment: 'sandbox',
        app_id: 'app_123',
        fallback_screens: {
          onboarding: 'AQIDBA==',
          paywall: 'QUJD',
        },
      })
    );

    mockExecute.mockClear();
    await expect(
      AppActorUI.instance.configure({
        environment: 'staging' as 'sandbox',
      })
    ).rejects.toThrow('environment');
    await expect(
      AppActorUI.instance.configure({
        fallbackScreens: { '   ': bytes },
      })
    ).rejects.toThrow('fallbackScreens key');
    await expect(
      AppActorUI.instance.configure({
        fallbackScreens: { empty: new Uint8Array(0) },
      })
    ).rejects.toThrow('must not be empty');
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('validates preloadPlacement inputs and normalizes attributes', async () => {
    await AppActorUI.instance.preloadPlacement('onboarding', {
      attributes: { tier: 'pro', visits: 3 },
      timeoutMs: 5000,
    });

    expect(mockExecute).toHaveBeenCalledWith(
      'preload_placement',
      JSON.stringify({
        placement_key: 'onboarding',
        attributes: { tier: 'pro', visits: 3 },
        timeout_ms: 5000,
      })
    );

    mockExecute.mockClear();
    await expect(AppActorUI.instance.preloadPlacement('  ')).rejects.toThrow();
    await expect(
      AppActorUI.instance.preloadPlacement('onboarding', { timeoutMs: 0 })
    ).rejects.toThrow('timeoutMs');
    await expect(
      AppActorUI.instance.preloadPlacement('onboarding', {
        timeoutMs: 3_600_001,
      })
    ).rejects.toThrow('timeoutMs');
    await expect(
      AppActorUI.instance.preloadPlacement('onboarding', { timeoutMs: 1.5 })
    ).rejects.toThrow('timeoutMs');
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('attaches listeners before presenting, replays buffered early events in order, and cleans up on dismiss', async () => {
    let resolvePresent!: (value: string) => void;
    mockExecute.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolvePresent = resolve;
        })
    );

    const events: AppActorScreenEvent[] = [];
    expect(AppActorUI.instance.isPresenting).toBe(false);
    const presentPromise = AppActorUI.instance.presentPlacement('paywall', {
      animated: false,
      timeoutMs: 10000,
      onEvent: (event) => events.push(event),
    });

    // Listeners must already be attached before present_placement resolves.
    expect(mockListeners.length).toBe(3);
    expect(AppActorUI.instance.isPresenting).toBe(false);
    expect(mockExecute).toHaveBeenCalledWith(
      'present_placement',
      JSON.stringify({
        placement_key: 'paywall',
        timeout_ms: 10000,
        animated: false,
      })
    );

    emitNative('screen_event', {
      presentation_id: 'pres_1',
      type: 'presented',
    });
    emitNative('screen_event', {
      presentation_id: 'pres_1',
      type: 'custom_action',
      name: 'login_tapped',
      payload: 'home',
    });
    emitNative('screen_event', {
      presentation_id: 'pres_1',
      type: 'custom_action_completed',
      name: 'cta',
      value: 'ok',
    });
    expect(events).toEqual([]);

    resolvePresent(success({ presentation_id: 'pres_1' }));
    const result = await presentPromise;
    expect(result).toBeUndefined();
    expect(AppActorUI.instance.isPresenting).toBe(true);
    expect(events).toEqual([
      { type: 'presented', presentationId: 'pres_1' },
      {
        type: 'custom_action',
        presentationId: 'pres_1',
        name: 'login_tapped',
        payload: 'home',
      },
      {
        type: 'custom_action_completed',
        presentationId: 'pres_1',
        name: 'cta',
        value: 'ok',
      },
    ]);

    emitNative('screen_event', {
      presentation_id: 'pres_1',
      type: 'dismissed',
    });
    expect(AppActorUI.instance.isPresenting).toBe(false);
    expect(events).toHaveLength(4);
    expect(events[3]).toEqual({ type: 'dismissed', presentationId: 'pres_1' });

    // Events after dismissal no longer invoke the cleaned-up presentation callback.
    emitNative('screen_event', {
      presentation_id: 'pres_1',
      type: 'flow_requested',
      flow_id: 'after_dismiss',
    });
    expect(events).toHaveLength(4);
  });

  it('bounds early buffered events per presentation and passes null placementKey for previews', async () => {
    let resolvePreview!: (value: string) => void;
    mockExecute.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolvePreview = resolve;
        })
    );

    const events: AppActorScreenEvent[] = [];
    const globalEvents: Array<{
      placementKey: string | null;
      event: AppActorScreenEvent;
    }> = [];
    AppActorUI.instance.onEvent = (placementKey, event) => {
      globalEvents.push({ placementKey, event });
    };

    const previewPromise = AppActorUI.instance.presentPreview(
      'https://preview.example/token',
      { onEvent: (event) => events.push(event) }
    );

    for (let i = 0; i < 20; i += 1) {
      emitNative('screen_event', {
        presentation_id: 'prev_1',
        type: 'flow_requested',
        flow_id: `flow_${i}`,
      });
    }

    resolvePreview(success({ presentation_id: 'prev_1' }));
    await expect(previewPromise).resolves.toBeUndefined();
    expect(AppActorUI.instance.isPresenting).toBe(true);
    expect(events).toHaveLength(16);
    expect(events[0]).toEqual({
      type: 'flow_requested',
      presentationId: 'prev_1',
      flowId: 'flow_4',
    });
    expect(events[15]).toEqual({
      type: 'flow_requested',
      presentationId: 'prev_1',
      flowId: 'flow_19',
    });
    expect(globalEvents).toHaveLength(16);
    expect(globalEvents.every((entry) => entry.placementKey === null)).toBe(
      true
    );

    emitNative('screen_event', {
      presentation_id: 'prev_1',
      type: 'dismissed',
    });
    expect(AppActorUI.instance.isPresenting).toBe(false);
    expect(globalEvents[16]).toEqual({
      placementKey: null,
      event: { type: 'dismissed', presentationId: 'prev_1' },
    });
  });

  it('dismisses the native screen without an ID after a JS reload', async () => {
    mockExecute.mockResolvedValueOnce(success({ dismissed: true }));
    await expect(AppActorUI.instance.dismiss()).resolves.toBe(true);
    expect(mockExecute).toHaveBeenCalledWith('dismiss_screen', '{}');
  });

  it('sends presentation_id when presenting, handles errors, and waits for dismissed event', async () => {
    mockExecute
      .mockResolvedValueOnce(success({ presentation_id: 'pres_dismiss' }))
      .mockResolvedValueOnce(success({ dismissed: true }));

    const globalEvents: Array<{
      placementKey: string | null;
      event: AppActorScreenEvent;
    }> = [];
    AppActorUI.instance.onEvent = (placementKey, event) => {
      globalEvents.push({ placementKey, event });
    };

    await AppActorUI.instance.presentPlacement('onboarding');
    expect(AppActorUI.instance.isPresenting).toBe(true);

    await expect(AppActorUI.instance.dismiss()).resolves.toBe(true);
    expect(mockExecute).toHaveBeenLastCalledWith(
      'dismiss_screen',
      JSON.stringify({ presentation_id: 'pres_dismiss' })
    );
    // Entry stays tracked until native emits dismissed.
    expect(AppActorUI.instance.isPresenting).toBe(true);

    mockExecute.mockResolvedValueOnce(success({ dismissed: false }));
    await expect(AppActorUI.instance.dismiss()).resolves.toBe(false);
    expect(AppActorUI.instance.isPresenting).toBe(true);

    mockExecute.mockRejectedValueOnce(new Error('bridge failed'));
    await expect(AppActorUI.instance.dismiss()).resolves.toBe(false);
    expect(AppActorUI.instance.isPresenting).toBe(true);

    emitNative('screen_event', {
      presentation_id: 'pres_dismiss',
      type: 'dismissed',
    });
    expect(AppActorUI.instance.isPresenting).toBe(false);
    expect(globalEvents).toEqual([
      {
        placementKey: 'onboarding',
        event: { type: 'dismissed', presentationId: 'pres_dismiss' },
      },
    ]);
  });

  it('delivers local -> global -> onScreenEvent in order, isolates throws, and preserves untracked stream events without inventing placementKey', async () => {
    const order: string[] = [];
    const globalEvents: Array<{
      placementKey: string | null;
      event: AppActorScreenEvent;
    }> = [];
    const streamEvents: AppActorScreenEvent[] = [];

    // Subscribe to onScreenEvent BEFORE presentPlacement to verify ordering isn't tied to registration order.
    const sub = AppActorUI.instance.onScreenEvent.listen((event) => {
      order.push(`stream:${event.type}`);
      streamEvents.push(event);
    });
    AppActorUI.instance.onEvent = (placementKey, event) => {
      order.push(`global:${placementKey}:${event.type}`);
      globalEvents.push({ placementKey, event });
      if (event.type === 'presented') {
        throw new Error('global boom');
      }
    };

    mockExecute.mockResolvedValueOnce(success({ presentation_id: 'pres_ord' }));
    await AppActorUI.instance.presentPlacement('paywall', {
      onEvent: (event) => {
        order.push(`local:${event.type}`);
        if (event.type === 'presented') {
          throw new Error('local boom');
        }
      },
    });

    emitNative('screen_event', {
      presentation_id: 'pres_ord',
      type: 'presented',
    });
    expect(order).toEqual([
      'local:presented',
      'global:paywall:presented',
      'stream:presented',
    ]);

    // Untracked event reaches onScreenEvent only (never global onEvent).
    order.length = 0;
    globalEvents.length = 0;
    streamEvents.length = 0;
    emitNative('screen_event', {
      presentation_id: 'untracked_id',
      type: 'presented',
    });
    expect(order).toEqual(['stream:presented']);
    expect(globalEvents).toEqual([]);
    expect(streamEvents).toEqual([
      { type: 'presented', presentationId: 'untracked_id' },
    ]);

    sub.remove();
  });

  it('keeps onScreenEvent subscriptions independent when the same callback is registered twice', () => {
    const received: AppActorScreenEvent[] = [];
    const listener = (event: AppActorScreenEvent) => {
      received.push(event);
    };

    const sub1 = AppActorUI.instance.onScreenEvent.addListener(listener);
    const sub2 = AppActorUI.instance.onScreenEvent.listen(listener);

    emitNative('screen_event', {
      presentation_id: 'pres_dup_1',
      type: 'presented',
    });
    expect(received).toHaveLength(2);

    sub1.remove();
    sub1.remove();
    emitNative('screen_event', {
      presentation_id: 'pres_dup_2',
      type: 'presented',
    });
    expect(received).toHaveLength(3);
    expect(received[2]).toEqual({
      type: 'presented',
      presentationId: 'pres_dup_2',
    });

    sub2.remove();
    emitNative('screen_event', {
      presentation_id: 'pres_dup_3',
      type: 'presented',
    });
    expect(received).toHaveLength(3);
  });

  it('auto-dismisses after delivering qualifying purchase/restore events and keeps screen open otherwise', async () => {
    const dismissCalls = () =>
      mockExecute.mock.calls.filter(([method]) => method === 'dismiss_screen');

    // 1. Purchase success: delivers local -> global -> stream BEFORE dismiss_screen,
    // deduplicates repeated qualifying events, catches dismiss rejection, keeps entry until dismissed.
    const order: string[] = [];
    const dismissCountsAtFirstPurchase: number[] = [];
    const sub = AppActorUI.instance.onScreenEvent.listen((event) => {
      order.push(`stream:${event.type}`);
      if (
        event.type === 'purchase' &&
        (event.outcome.status === 'success' ||
          event.outcome.status === 'queued') &&
        event.outcome.transactionId === 'tx_1'
      ) {
        dismissCountsAtFirstPurchase.push(dismissCalls().length);
      }
    });
    AppActorUI.instance.onEvent = (placementKey, event) => {
      order.push(`global:${placementKey}:${event.type}`);
      if (
        event.type === 'purchase' &&
        (event.outcome.status === 'success' ||
          event.outcome.status === 'queued') &&
        event.outcome.transactionId === 'tx_1'
      ) {
        dismissCountsAtFirstPurchase.push(dismissCalls().length);
      }
    };

    mockExecute
      .mockResolvedValueOnce(success({ presentation_id: 'pres_buy' }))
      .mockRejectedValueOnce(new Error('dismiss failed'));
    await AppActorUI.instance.presentPlacement('upgrade', {
      onEvent: (event) => {
        order.push(`local:${event.type}`);
        if (
          event.type === 'purchase' &&
          (event.outcome.status === 'success' ||
            event.outcome.status === 'queued') &&
          event.outcome.transactionId === 'tx_1'
        ) {
          dismissCountsAtFirstPurchase.push(dismissCalls().length);
          throw new Error('local throw must not stop auto-dismiss');
        }
      },
    });

    emitNative('screen_event', {
      presentation_id: 'pres_buy',
      type: 'purchase',
      outcome: 'success',
      package_key: 'annual',
      product_id: 'pro_annual',
      transaction_id: 'tx_1',
      active_entitlement_keys: ['pro'],
      code: null,
      message: null,
    });
    emitNative('screen_event', {
      presentation_id: 'pres_buy',
      type: 'purchase',
      outcome: 'queued',
      package_key: 'annual',
      product_id: 'pro_annual',
      transaction_id: 'tx_2',
      active_entitlement_keys: null,
      code: null,
      message: null,
    });
    await flushAsync();

    expect(dismissCountsAtFirstPurchase).toEqual([0, 0, 0]);
    expect(order.slice(0, 3)).toEqual([
      'local:purchase',
      'global:upgrade:purchase',
      'stream:purchase',
    ]);
    expect(dismissCalls()).toEqual([
      ['dismiss_screen', JSON.stringify({ presentation_id: 'pres_buy' })],
    ]);
    expect(AppActorUI.instance.isPresenting).toBe(true);

    emitNative('screen_event', {
      presentation_id: 'pres_buy',
      type: 'dismissed',
    });
    expect(AppActorUI.instance.isPresenting).toBe(false);
    expect(order.slice(-3)).toEqual([
      'local:dismissed',
      'global:upgrade:dismissed',
      'stream:dismissed',
    ]);
    sub.remove();

    // 2. Purchase queued auto-dismisses.
    mockExecute.mockReset();
    mockExecute.mockResolvedValueOnce(success({ presentation_id: 'pres_q' }));
    mockExecute.mockResolvedValueOnce(success({ dismissed: true }));
    await AppActorUI.instance.presentPlacement('upgrade');
    emitNative('screen_event', {
      presentation_id: 'pres_q',
      type: 'purchase',
      outcome: 'queued',
    });
    expect(dismissCalls()).toEqual([
      ['dismiss_screen', JSON.stringify({ presentation_id: 'pres_q' })],
    ]);
    emitNative('screen_event', {
      presentation_id: 'pres_q',
      type: 'dismissed',
    });

    // 3. Non-qualifying purchase/restore outcomes keep screen open.
    mockExecute.mockReset();
    mockExecute.mockResolvedValueOnce(success({ presentation_id: 'pres_keep' }));
    await AppActorUI.instance.presentPlacement('upgrade');
    for (const outcome of ['cancelled', 'failed', 'pending']) {
      emitNative('screen_event', {
        presentation_id: 'pres_keep',
        type: 'purchase',
        outcome,
      });
    }
    emitNative('screen_event', {
      presentation_id: 'pres_keep',
      type: 'restore',
      outcome: 'success',
      active_entitlement_count: 0,
      active_entitlement_keys: [],
    });
    emitNative('screen_event', {
      presentation_id: 'pres_keep',
      type: 'restore',
      outcome: 'no_purchases',
    });
    emitNative('screen_event', {
      presentation_id: 'pres_keep',
      type: 'restore',
      outcome: 'failed',
      message: 'err',
    });
    expect(dismissCalls()).toHaveLength(0);

    // 4. Restore success with active entitlements count > 0 or keys.length > 0 auto-dismisses.
    mockExecute.mockResolvedValueOnce(success({ dismissed: true }));
    emitNative('screen_event', {
      presentation_id: 'pres_keep',
      type: 'restore',
      outcome: 'success',
      active_entitlement_count: 1,
      active_entitlement_keys: null,
    });
    expect(dismissCalls()).toEqual([
      ['dismiss_screen', JSON.stringify({ presentation_id: 'pres_keep' })],
    ]);
    emitNative('screen_event', {
      presentation_id: 'pres_keep',
      type: 'dismissed',
    });

    mockExecute.mockReset();
    mockExecute.mockResolvedValueOnce(success({ presentation_id: 'pres_keys' }));
    mockExecute.mockResolvedValueOnce(success({ dismissed: true }));
    await AppActorUI.instance.presentPlacement('upgrade');
    emitNative('screen_event', {
      presentation_id: 'pres_keys',
      type: 'restore',
      outcome: 'success',
      active_entitlement_count: 0,
      active_entitlement_keys: ['pro'],
    });
    expect(dismissCalls()).toEqual([
      ['dismiss_screen', JSON.stringify({ presentation_id: 'pres_keys' })],
    ]);
    emitNative('screen_event', {
      presentation_id: 'pres_keys',
      type: 'dismissed',
    });

    // 5. dismissOnPurchase: false keeps screen open even on purchase success and restore success with entitlements.
    mockExecute.mockReset();
    mockExecute.mockResolvedValueOnce(success({ presentation_id: 'pres_off' }));
    await AppActorUI.instance.presentPlacement('upgrade', {
      dismissOnPurchase: false,
    });
    emitNative('screen_event', {
      presentation_id: 'pres_off',
      type: 'purchase',
      outcome: 'success',
    });
    emitNative('screen_event', {
      presentation_id: 'pres_off',
      type: 'restore',
      outcome: 'success',
      active_entitlement_count: 2,
    });
    expect(dismissCalls()).toHaveLength(0);
    expect(AppActorUI.instance.isPresenting).toBe(true);
  });

  it('retries auto-dismiss on the next qualifying event until native confirms dismissal', async () => {
    mockExecute.mockResolvedValueOnce(success({ presentation_id: 'retry' }));
    await AppActorUI.instance.presentPlacement('upgrade');
    mockExecute.mockClear();
    mockExecute
      .mockRejectedValueOnce(new Error('bridge failed'))
      .mockResolvedValueOnce(success({ dismissed: false }))
      .mockResolvedValueOnce(success({ dismissed: true }));

    for (const expectedCalls of [1, 2, 3, 3]) {
      emitNative('screen_event', {
        presentation_id: 'retry',
        type: 'purchase',
        outcome: 'success',
      });
      await flushAsync();
      expect(mockExecute).toHaveBeenCalledTimes(expectedCalls);
    }
    expect(mockExecute).toHaveBeenLastCalledWith(
      'dismiss_screen',
      JSON.stringify({ presentation_id: 'retry' })
    );
  });

  it('keeps global onEvent across configure() and resetActivePresentations(), clears it on resetForTesting()', async () => {
    const received: Array<{
      placementKey: string | null;
      event: AppActorScreenEvent;
    }> = [];
    AppActorUI.instance.onEvent = (placementKey, event) => {
      received.push({ placementKey, event });
    };

    mockExecute.mockResolvedValueOnce(success(true));
    await AppActorUI.instance.configure({ environment: 'sandbox' });
    AppActorUI.instance.resetActivePresentations();
    expect(AppActorUI.instance.onEvent).not.toBeNull();

    mockExecute.mockResolvedValueOnce(success({ presentation_id: 'pres_g' }));
    await AppActorUI.instance.presentPlacement('home');
    emitNative('screen_event', {
      presentation_id: 'pres_g',
      type: 'presented',
    });
    expect(received).toEqual([
      {
        placementKey: 'home',
        event: { type: 'presented', presentationId: 'pres_g' },
      },
    ]);

    AppActorUI.instance.resetForTesting();
    expect(AppActorUI.instance.onEvent).toBeNull();
  });

  it('does not track presentation when presentPlacement fails before starting and flushes unclaimed early events to stream', async () => {
    let rejectPresent!: (error: Error) => void;
    mockExecute.mockImplementationOnce(
      () =>
        new Promise<string>((_resolve, reject) => {
          rejectPresent = reject;
        })
    );

    const streamEvents: AppActorScreenEvent[] = [];
    const globalEvents: AppActorScreenEvent[] = [];
    const sub = AppActorUI.instance.onScreenEvent.listen((event) => {
      streamEvents.push(event);
    });
    AppActorUI.instance.onEvent = (_placementKey, event) => {
      globalEvents.push(event);
    };

    const promise = AppActorUI.instance.presentPlacement('paywall');
    emitNative('screen_event', {
      presentation_id: 'unclaimed_1',
      type: 'presented',
    });
    rejectPresent(new Error('no presenter'));
    await expect(promise).rejects.toThrow('no presenter');

    expect(AppActorUI.instance.isPresenting).toBe(false);
    expect(globalEvents).toEqual([]);
    expect(streamEvents).toEqual([
      { type: 'presented', presentationId: 'unclaimed_1' },
    ]);
    sub.remove();
  });

  it('passes collected answers to screen listeners and custom actions', async () => {
    const answers = { goals: ['fitness', 'sleep'], reminders: false, days: 3 };
    const onEvent = jest.fn();
    AppActorUI.instance.onScreenEvent.listen(onEvent);
    const handler = jest.fn(() => ({ status: 'completed' as const }));
    await AppActorUI.instance.registerScreenAction('save', handler);

    emitNative('screen_event', {
      presentation_id: 'p1',
      type: 'answers_collected',
      answers,
    });
    emitNative('screen_action_requested', { call_id: 'c1', name: 'save', answers });
    await flushAsync();

    expect(onEvent).toHaveBeenCalledWith({
      type: 'answers_collected',
      presentationId: 'p1',
      answers,
    });
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ answers }));
  });

  it('routes correlated custom action callbacks, guards throws, and completes missing actions as unavailable', async () => {
    const received: unknown[] = [];
    await AppActorUI.instance.registerScreenAction('open_docs', async (ctx) => {
      received.push(ctx);
      return { status: 'completed', value: 'opened' };
    });
    await AppActorUI.instance.registerScreenAction('boom', async () => {
      throw new Error('handler crashed');
    });

    mockExecute.mockClear();

    emitNative('screen_action_requested', {
      call_id: 'call_unknown',
      action_id: 'act_0',
      name: 'foreign_action',
      screen_id: 'scr_1',
      params: {},
      payload: null,
    });
    await flushAsync();
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(mockExecute).toHaveBeenCalledWith(
      'complete_screen_action',
      JSON.stringify({
        call_id: 'call_unknown',
        action_id: 'act_0',
        status: 'unavailable',
      })
    );

    emitNative('screen_action_requested', {
      call_id: 'call_1',
      action_id: 'act_1',
      name: 'open_docs',
      screen_id: 'scr_1',
      params: { section: 'billing' },
      payload: null,
    });
    emitNative('screen_action_requested', {
      call_id: 'call_2',
      action_id: 'act_2',
      name: 'boom',
      screen_id: 'scr_1',
      params: {},
      payload: 'raw',
    });
    await flushAsync();

    expect(received).toEqual([
      {
        actionId: 'act_1',
        name: 'open_docs',
        screenId: 'scr_1',
        params: { section: 'billing' },
        answers: {},
        payload: null,
      },
    ]);
    expect(mockExecute).toHaveBeenCalledWith(
      'complete_screen_action',
      JSON.stringify({
        call_id: 'call_1',
        action_id: 'act_1',
        status: 'completed',
        value: 'opened',
      })
    );
    expect(mockExecute).toHaveBeenCalledWith(
      'complete_screen_action',
      JSON.stringify({
        call_id: 'call_2',
        action_id: 'act_2',
        status: 'failed',
        message: 'handler crashed',
      })
    );

    mockExecute.mockClear();
    await AppActorUI.instance.unregisterScreenAction('open_docs');
    expect(mockExecute).toHaveBeenCalledWith(
      'unregister_screen_action',
      JSON.stringify({ name: 'open_docs' })
    );

    mockExecute.mockClear();
    emitNative('screen_action_requested', {
      call_id: 'call_3',
      action_id: 'act_3',
      name: 'open_docs',
      screen_id: 'scr_1',
      params: {},
      payload: null,
    });
    await flushAsync();
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(mockExecute).toHaveBeenCalledWith(
      'complete_screen_action',
      JSON.stringify({
        call_id: 'call_3',
        action_id: 'act_3',
        status: 'unavailable',
      })
    );
  });

  it('routes correlated URL open requests and guards throws', async () => {
    const requests: unknown[] = [];
    await AppActorUI.instance.registerUrlOpener(async (request) => {
      requests.push(request);
      if (request.isDeepLink) {
        throw new Error('no scheme handler');
      }
      return true;
    });

    mockExecute.mockClear();
    emitNative('screen_url_open_requested', {
      call_id: 'url_1',
      url: 'https://example.com/terms',
      is_deep_link: false,
      screen_id: 'scr_1',
    });
    emitNative('screen_url_open_requested', {
      call_id: 'url_2',
      url: 'myapp://settings',
      is_deep_link: true,
      screen_id: null,
    });
    await flushAsync();

    expect(requests).toEqual([
      {
        url: 'https://example.com/terms',
        isDeepLink: false,
        screenId: 'scr_1',
      },
      {
        url: 'myapp://settings',
        isDeepLink: true,
        screenId: null,
      },
    ]);
    expect(mockExecute).toHaveBeenCalledWith(
      'complete_url_open',
      JSON.stringify({ call_id: 'url_1', opened: true })
    );
    expect(mockExecute).toHaveBeenCalledWith(
      'complete_url_open',
      JSON.stringify({ call_id: 'url_2', opened: false })
    );

    mockExecute.mockClear();
    await AppActorUI.instance.registerUrlOpener(null);
    expect(mockExecute).toHaveBeenCalledWith(
      'set_url_opener_enabled',
      JSON.stringify({ enabled: false })
    );

    mockExecute.mockClear();
    emitNative('screen_url_open_requested', {
      call_id: 'url_after_unreg',
      url: 'https://example.com/terms',
    });
    await flushAsync();
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(mockExecute).toHaveBeenCalledWith(
      'complete_url_open',
      JSON.stringify({ call_id: 'url_after_unreg', opened: false })
    );
  });

  it.each(commerceFixtures)('decodes $description', ({ wire, expected }) => {
    const received: AppActorScreenEvent[] = [];
    const sub = AppActorUI.instance.onScreenEvent.listen((event) => {
      received.push(event);
    });
    emitNative('screen_event', wire);
    sub.remove();
    expect(received).toStrictEqual([expected]);
  });

  it('parses iOS and Android explicit-null purchase (9 keys) and restore (6 keys) payloads', () => {
    const received: AppActorScreenEvent[] = [];
    const sub = AppActorUI.instance.onScreenEvent.listen((event) => {
      received.push(event);
    });

    // iOS purchase payload (9 keys, explicit nulls)
    emitNative('screen_event', {
      presentation_id: 'ios_1',
      type: 'purchase',
      outcome: 'success',
      package_key: 'annual',
      product_id: null,
      transaction_id: 'tx_1',
      active_entitlement_keys: null,
      code: null,
      message: null,
    });

    // Android purchase failure payload (9 keys, explicit nulls)
    emitNative('screen_event', {
      presentation_id: 'and_1',
      type: 'purchase',
      outcome: 'failed',
      package_key: null,
      product_id: 'com.app.pro',
      transaction_id: null,
      active_entitlement_keys: null,
      code: 'billing_error',
      message: 'Store unavailable',
    });

    // iOS restore payload (6 keys, explicit nulls)
    emitNative('screen_event', {
      presentation_id: 'ios_1',
      type: 'restore',
      outcome: 'success',
      active_entitlement_count: 2,
      active_entitlement_keys: null,
      message: null,
    });

    // Android restore payload (6 keys, explicit nulls)
    emitNative('screen_event', {
      presentation_id: 'and_1',
      type: 'restore',
      outcome: 'success',
      active_entitlement_count: null,
      active_entitlement_keys: ['pro', 'plus'],
      message: null,
    });

    sub.remove();

    expect(received).toEqual([
      {
        type: 'purchase',
        presentationId: 'ios_1',
        outcome: {
          status: 'success',
          packageKey: 'annual',
          productId: null,
          transactionId: 'tx_1',
          activeEntitlementKeys: null,
        },
      },
      {
        type: 'purchase',
        presentationId: 'and_1',
        outcome: {
          status: 'failed',
          packageKey: null,
          productId: 'com.app.pro',
          code: 'billing_error',
          message: 'Store unavailable',
        },
      },
      {
        type: 'restore',
        presentationId: 'ios_1',
        outcome: {
          status: 'success',
          activeEntitlementCount: 2,
          activeEntitlementKeys: null,
        },
      },
      {
        type: 'restore',
        presentationId: 'and_1',
        outcome: {
          status: 'success',
          activeEntitlementCount: null,
          activeEntitlementKeys: ['pro', 'plus'],
        },
      },
    ]);
  });

  it('clears active presentations on AppActor.reset() without clearing app-wide handlers', async () => {
    await AppActorUI.instance.registerScreenAction('keep_me', async () => ({
      status: 'completed',
    }));
    const globalEvents: Array<{
      placementKey: string | null;
      event: AppActorScreenEvent;
    }> = [];
    AppActorUI.instance.onEvent = (placementKey, event) => {
      globalEvents.push({ placementKey, event });
    };
    mockExecute.mockResolvedValueOnce(success({ presentation_id: 'pres_keep' }));
    await AppActorUI.instance.presentPlacement('paywall');
    expect(AppActorUI.instance.isPresenting).toBe(true);

    mockExecute.mockResolvedValueOnce(success(null));
    await AppActor.instance.reset();
    expect(AppActorUI.instance.isPresenting).toBe(false);
    expect(AppActorUI.instance.onEvent).not.toBeNull();

    mockExecute.mockClear();
    emitNative('screen_action_requested', {
      call_id: 'call_after_reset',
      action_id: 'act_after_reset',
      name: 'keep_me',
      screen_id: 'scr_2',
      params: {},
      payload: null,
    });
    await flushAsync();

    expect(mockExecute).toHaveBeenCalledWith(
      'complete_screen_action',
      JSON.stringify({
        call_id: 'call_after_reset',
        action_id: 'act_after_reset',
        status: 'completed',
      })
    );
  });

  it('detaches old listeners on resetForTesting and re-attaches cleanly', async () => {
    await AppActorUI.instance.registerScreenAction('first', async () => ({
      status: 'completed',
    }));
    const firstBatch = [...mockListeners];
    expect(firstBatch).toHaveLength(3);

    AppActorUI.instance.resetForTesting();
    for (const entry of firstBatch) {
      expect(entry.remove).toHaveBeenCalledTimes(1);
    }
    expect(mockListeners).toHaveLength(0);

    await AppActorUI.instance.registerScreenAction('second', async () => ({
      status: 'completed',
    }));
    expect(mockListeners).toHaveLength(3);
  });

  it('trims action names on register, dispatch, and unregister', async () => {
    const receivedNames: string[] = [];
    await AppActorUI.instance.registerScreenAction(
      ' open_settings ',
      async (ctx) => {
        receivedNames.push(ctx.name);
        return { status: 'completed' };
      }
    );
    expect(mockExecute).toHaveBeenCalledWith(
      'register_screen_action',
      JSON.stringify({ name: 'open_settings' })
    );

    mockExecute.mockClear();
    emitNative('screen_action_requested', {
      call_id: 'call_trim',
      action_id: 'act_trim',
      name: 'open_settings',
      screen_id: 'scr_1',
      params: {},
      payload: null,
    });
    await flushAsync();

    expect(receivedNames).toEqual(['open_settings']);
    expect(mockExecute).toHaveBeenCalledWith(
      'complete_screen_action',
      JSON.stringify({
        call_id: 'call_trim',
        action_id: 'act_trim',
        status: 'completed',
      })
    );

    mockExecute.mockClear();
    await AppActorUI.instance.unregisterScreenAction(' open_settings ');
    expect(mockExecute).toHaveBeenCalledWith(
      'unregister_screen_action',
      JSON.stringify({ name: 'open_settings' })
    );

    mockExecute.mockClear();
    emitNative('screen_action_requested', {
      call_id: 'call_after_unreg',
      action_id: 'act_after_unreg',
      name: 'open_settings',
      screen_id: 'scr_1',
      params: {},
      payload: null,
    });
    await flushAsync();
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(mockExecute).toHaveBeenCalledWith(
      'complete_screen_action',
      JSON.stringify({
        call_id: 'call_after_unreg',
        action_id: 'act_after_unreg',
        status: 'unavailable',
      })
    );
  });

  it('dismisses late preview presentation and does not store it when reset occurs mid-flight', async () => {
    let resolvePreview!: (value: string) => void;
    mockExecute
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolvePreview = resolve;
          })
      )
      .mockResolvedValueOnce(success(null))
      .mockResolvedValueOnce(success({ dismissed: true }));

    const previewPromise = AppActorUI.instance.presentPreview(
      'https://preview.example/late'
    );
    await AppActor.instance.reset();

    resolvePreview(success({ presentation_id: 'prev_late' }));
    await expect(previewPromise).resolves.toBeUndefined();
    expect(AppActorUI.instance.isPresenting).toBe(false);
    expect(mockExecute).toHaveBeenCalledWith(
      'dismiss_screen',
      JSON.stringify({ presentation_id: 'prev_late' })
    );

    // Confirm late presentation was not registered as active.
    mockExecute.mockClear();
    mockExecute.mockResolvedValueOnce(success({ dismissed: false }));
    await expect(AppActorUI.instance.dismiss()).resolves.toBe(false);
    expect(mockExecute).toHaveBeenCalledWith('dismiss_screen', '{}');
  });

  it('preserves unknown future purchase and restore outcomes instead of coercing to failed', () => {
    const received: AppActorScreenEvent[] = [];
    const sub = AppActorUI.instance.onScreenEvent.listen((event) => {
      received.push(event);
    });

    emitNative('screen_event', {
      presentation_id: 'pres_future',
      type: 'purchase',
      outcome: 'deferred_review',
      package_key: 'pro',
      product_id: 'com.app.pro',
      transaction_id: null,
      active_entitlement_keys: null,
      code: null,
      message: 'Awaiting review',
    });

    emitNative('screen_event', {
      presentation_id: 'pres_future',
      type: 'restore',
      outcome: 'partial_sync',
      active_entitlement_count: null,
      active_entitlement_keys: null,
      message: null,
    });

    sub.remove();

    expect(received).toEqual([
      {
        type: 'purchase',
        presentationId: 'pres_future',
        outcome: {
          status: 'unknown',
          rawOutcome: 'deferred_review',
          packageKey: 'pro',
          productId: 'com.app.pro',
          code: null,
          message: 'Awaiting review',
        },
      },
      {
        type: 'restore',
        presentationId: 'pres_future',
        outcome: {
          status: 'unknown',
          rawOutcome: 'partial_sync',
          message: null,
        },
      },
    ]);
  });

  it('decouples placement attribute key validation from customer profile rules', async () => {
    const maxKey = 'k'.repeat(100);
    const attributes = {
      'locale': 'tr-TR',
      'user tier': 'pro',
      '$custom': true,
      'appactor.flag': 1,
      [maxKey]: 'ok',
    };

    mockExecute
      .mockResolvedValueOnce(success(true))
      .mockResolvedValueOnce(success({ presentation_id: 'pres_attrs' }));

    await AppActorUI.instance.preloadPlacement('onboarding', { attributes });
    await AppActorUI.instance.presentPlacement('onboarding', { attributes });

    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      'preload_placement',
      JSON.stringify({
        placement_key: 'onboarding',
        attributes,
      })
    );
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      'present_placement',
      JSON.stringify({
        placement_key: 'onboarding',
        attributes,
      })
    );

    mockExecute.mockClear();
    await expect(
      AppActorUI.instance.preloadPlacement('onboarding', {
        attributes: { '': 'empty' },
      })
    ).rejects.toThrow('Placement attribute key cannot be empty.');
    await expect(
      AppActorUI.instance.preloadPlacement('onboarding', {
        attributes: { ['k'.repeat(101)]: 'too-long' },
      })
    ).rejects.toThrow(
      'Placement attribute keys can contain at most 100 characters.'
    );
    await expect(
      AppActorUI.instance.presentPlacement('onboarding', {
        attributes: { '': 'empty' },
      })
    ).rejects.toThrow('Placement attribute key cannot be empty.');
    await expect(
      AppActorUI.instance.presentPlacement('onboarding', {
        attributes: { ['k'.repeat(101)]: 'too-long' },
      })
    ).rejects.toThrow(
      'Placement attribute keys can contain at most 100 characters.'
    );
    await expect(
      AppActor.instance.setAttributes({ locale: 'tr-TR' })
    ).rejects.toThrow(
      'Profile context fields are reserved for AppActor automatic profile context.'
    );
    expect(mockExecute).not.toHaveBeenCalled();
  });
});
