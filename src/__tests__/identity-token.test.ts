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
  AppActorCustomerInfo,
  AppActorLogLevel,
  AppActorOptions,
  type AppActorIdentityTokenProvider,
} from '../index';

function success(value: unknown): string {
  return JSON.stringify({ success: value });
}

function emitIdentityTokenRequest(payload: Record<string, unknown>): void {
  const json = JSON.stringify(payload);
  for (const entry of mockListeners) {
    entry.callback({ name: 'identity_token_requested', json });
  }
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('AppActor identity token provider bridge', () => {
  const baselineListeners = mockListeners.length;

  beforeEach(async () => {
    mockExecute.mockReset();
    mockExecute.mockResolvedValue(success(true));
    await AppActor.instance.reset();
    mockExecute.mockReset();
    mockExecute.mockResolvedValue(success(true));
  });

  afterEach(async () => {
    await AppActor.instance.reset();
  });

  it('attaches one listener before enabling native and handles token, null, undefined, and throw round-trips', async () => {
    const order: string[] = [];
    let listenerCountAtEnable = -1;
    mockExecute.mockImplementation(async (method) => {
      if (method === 'set_identity_token_provider_enabled') {
        listenerCountAtEnable = mockListeners.length;
        order.push('enable');
      }
      return success({ completed: true });
    });

    const provider = jest.fn<AppActorIdentityTokenProvider>();
    await AppActor.instance.setIdentityTokenProvider(provider);
    // Calling again keeps a single subscription.
    await AppActor.instance.setIdentityTokenProvider(provider);

    expect(order).toEqual(['enable', 'enable']);
    expect(listenerCountAtEnable).toBe(baselineListeners + 1);
    expect(mockListeners).toHaveLength(baselineListeners + 1);
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      'set_identity_token_provider_enabled',
      JSON.stringify({ enabled: true })
    );

    mockExecute.mockClear();

    // Missing call_id is ignored.
    emitIdentityTokenRequest({ call_id: '   ', force_refresh: true });
    await flushAsync();
    expect(provider).not.toHaveBeenCalled();
    expect(mockExecute).not.toHaveBeenCalled();

    // forceRefresh true + string token.
    provider.mockImplementationOnce(async () => 'jwt-token-value');
    emitIdentityTokenRequest({ call_id: 'c1', force_refresh: true });
    await flushAsync();
    expect(provider).toHaveBeenLastCalledWith(true);
    expect(mockExecute).toHaveBeenLastCalledWith(
      'complete_identity_token_request',
      JSON.stringify({ call_id: 'c1', token: 'jwt-token-value' })
    );

    // forceRefresh omitted -> false + undefined -> null.
    provider.mockReturnValueOnce(undefined);
    emitIdentityTokenRequest({ call_id: 'c2' });
    await flushAsync();
    expect(provider).toHaveBeenLastCalledWith(false);
    expect(mockExecute).toHaveBeenLastCalledWith(
      'complete_identity_token_request',
      JSON.stringify({ call_id: 'c2', token: null })
    );

    // forceRefresh false + null -> null.
    provider.mockImplementationOnce(async () => null);
    emitIdentityTokenRequest({ call_id: 'c3', force_refresh: false });
    await flushAsync();
    expect(provider).toHaveBeenLastCalledWith(false);
    expect(mockExecute).toHaveBeenLastCalledWith(
      'complete_identity_token_request',
      JSON.stringify({ call_id: 'c3', token: null })
    );

    // Error thrown by provider -> sanitized static error string (never echoes raw exception text).
    provider.mockImplementationOnce(async () => {
      throw new Error('sensitive-jwt-secret-value');
    });
    emitIdentityTokenRequest({ call_id: 'c4', force_refresh: true });
    await flushAsync();
    expect(mockExecute).toHaveBeenLastCalledWith(
      'complete_identity_token_request',
      JSON.stringify({ call_id: 'c4', error: 'Identity token provider failed' })
    );

    // Empty Error message still sends a non-empty static error string.
    provider.mockImplementationOnce(async () => {
      throw new Error();
    });
    emitIdentityTokenRequest({ call_id: 'c5', force_refresh: false });
    await flushAsync();
    expect(mockExecute).toHaveBeenLastCalledWith(
      'complete_identity_token_request',
      JSON.stringify({ call_id: 'c5', error: 'Identity token provider failed' })
    );

    // Non-string return value sends a sanitized static error string.
    provider.mockImplementationOnce(
      async () => 12345 as unknown as string
    );
    emitIdentityTokenRequest({ call_id: 'c6', force_refresh: false });
    await flushAsync();
    expect(mockExecute).toHaveBeenLastCalledWith(
      'complete_identity_token_request',
      JSON.stringify({
        call_id: 'c6',
        error: 'Identity token provider returned a non-string value',
      })
    );
  });

  it('rolls back local provider and subscription when native enable fails', async () => {
    mockExecute.mockResolvedValueOnce(
      JSON.stringify({ error: { code: 1099, message: 'enable failed' } })
    );

    const provider = jest.fn<AppActorIdentityTokenProvider>();
    await expect(
      AppActor.instance.setIdentityTokenProvider(provider)
    ).rejects.toMatchObject({ message: 'enable failed' });

    expect(mockListeners).toHaveLength(baselineListeners);
  });

  it('clears provider on null and reports cleared error for in-flight requests', async () => {
    let resolveToken!: (value: string) => void;
    const provider = jest.fn<AppActorIdentityTokenProvider>(
      () =>
        new Promise<string>((resolve) => {
          resolveToken = resolve;
        })
    );

    await AppActor.instance.setIdentityTokenProvider(provider);
    expect(mockListeners).toHaveLength(baselineListeners + 1);
    mockExecute.mockClear();

    emitIdentityTokenRequest({ call_id: 'inflight', force_refresh: false });
    await AppActor.instance.setIdentityTokenProvider(null);
    expect(mockListeners).toHaveLength(baselineListeners);
    expect(mockExecute).toHaveBeenCalledWith(
      'set_identity_token_provider_enabled',
      JSON.stringify({ enabled: false })
    );

    resolveToken('late-jwt');
    await flushAsync();
    expect(mockExecute).toHaveBeenCalledWith(
      'complete_identity_token_request',
      JSON.stringify({
        call_id: 'inflight',
        error: 'Identity token provider cleared',
      })
    );
  });

  it('enables provider from AppActorOptions before configure without serializing it', async () => {
    const provider = jest.fn<AppActorIdentityTokenProvider>(() => 'jwt');
    const options = new AppActorOptions({
      logLevel: AppActorLogLevel.Debug,
      identityTokenProvider: provider,
    });

    expect(options.toJson()).toEqual({ log_level: 'debug' });
    expect('identityTokenProvider' in options.toJson()).toBe(false);

    await AppActor.instance.configure('pk_test_123', { options });

    expect(mockExecute.mock.calls.map(([method]) => method)).toEqual([
      'set_identity_token_provider_enabled',
      'configure',
    ]);
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      'set_identity_token_provider_enabled',
      JSON.stringify({ enabled: true })
    );
    const configurePayload = JSON.parse(mockExecute.mock.calls[1]![1]);
    expect(configurePayload.options).toEqual({
      log_level: 'debug',
      platform_info: expect.objectContaining({ flavor: 'react-native' }),
    });
  });

  it('rolls back identityTokenProvider to null or previous provider when configure fails', async () => {
    const firstProvider = jest.fn<AppActorIdentityTokenProvider>(() => 'jwt-1');
    const secondProvider = jest.fn<AppActorIdentityTokenProvider>(() => 'jwt-2');

    // Case 1: no previous provider -> rollback disables native and removes listener.
    mockExecute.mockImplementation(async (method) => {
      if (method === 'configure') {
        return JSON.stringify({ error: { code: 1099, message: 'cfg fail 1' } });
      }
      return success(true);
    });
    await expect(
      AppActor.instance.configure('pk_test_123', {
        options: new AppActorOptions({ identityTokenProvider: firstProvider }),
      })
    ).rejects.toMatchObject({ message: 'cfg fail 1' });
    // configure() also attaches the debug sdk_log listener once; verify the identity listener was removed.
    const nonDebugListeners = () =>
      mockListeners.filter(
        (entry) => entry.callback.name !== 'maybeLogSdkEventInDebug'
      );
    expect(nonDebugListeners()).toHaveLength(baselineListeners);
    expect(mockExecute.mock.calls).toEqual([
      ['set_identity_token_provider_enabled', JSON.stringify({ enabled: true })],
      ['configure', expect.any(String)],
      ['set_identity_token_provider_enabled', JSON.stringify({ enabled: false })],
    ]);
    mockExecute.mockClear();
    emitIdentityTokenRequest({ call_id: 'after-cfg-fail-1', force_refresh: false });
    await flushAsync();
    expect(firstProvider).not.toHaveBeenCalled();
    expect(mockExecute).not.toHaveBeenCalled();

    // Case 2: prior provider existed -> rollback restores prior provider and keeps listener.
    mockExecute.mockReset();
    mockExecute.mockResolvedValue(success(true));
    await AppActor.instance.setIdentityTokenProvider(firstProvider);
    mockExecute.mockClear();
    mockExecute.mockImplementation(async (method) => {
      if (method === 'configure') {
        return JSON.stringify({ error: { code: 1099, message: 'cfg fail 2' } });
      }
      return success(true);
    });
    await expect(
      AppActor.instance.configure('pk_test_123', {
        options: new AppActorOptions({ identityTokenProvider: secondProvider }),
      })
    ).rejects.toMatchObject({ message: 'cfg fail 2' });
    expect(nonDebugListeners()).toHaveLength(baselineListeners + 1);
    expect(mockExecute).toHaveBeenLastCalledWith(
      'set_identity_token_provider_enabled',
      JSON.stringify({ enabled: true })
    );

    mockExecute.mockClear();
    emitIdentityTokenRequest({ call_id: 'after-rollback', force_refresh: false });
    await flushAsync();
    expect(firstProvider).toHaveBeenCalledWith(false);
    expect(secondProvider).not.toHaveBeenCalled();
    expect(mockExecute).toHaveBeenLastCalledWith(
      'complete_identity_token_request',
      JSON.stringify({ call_id: 'after-rollback', token: 'jwt-1' })
    );
  });

  it('cleans up local provider subscription on reset and calls log_in_with_identity_token', async () => {
    const provider = jest.fn<AppActorIdentityTokenProvider>(() => 'jwt');
    await AppActor.instance.setIdentityTokenProvider(provider);
    expect(mockListeners).toHaveLength(baselineListeners + 1);

    await AppActor.instance.reset();
    expect(mockListeners).toHaveLength(baselineListeners);

    mockExecute.mockResolvedValueOnce(
      success({ app_user_id: 'user_jwt_123', is_anonymous: false })
    );
    const info = await AppActor.instance.logInWithIdentityToken();
    expect(info).toBeInstanceOf(AppActorCustomerInfo);
    expect(info.appUserId).toBe('user_jwt_123');
    expect(mockExecute).toHaveBeenLastCalledWith(
      'log_in_with_identity_token',
      '{}'
    );
  });
});
