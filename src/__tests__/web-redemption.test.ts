import { describe, expect, it, jest } from '@jest/globals';
import {
  AppActor,
  AppActorCustomerInfo,
  AppActorStore,
  AppActorWebPurchaseRedemption,
} from '../index';

const mockExecute = jest.fn<
  (method: string, payload: string) => Promise<string | null>
>();

jest.mock('../NativeAppActor', () => ({
  __esModule: true,
  default: {
    execute: (method: string, payload: string) => mockExecute(method, payload),
    addListener: jest.fn(),
    removeListeners: jest.fn(),
  },
}));

describe('web purchase redemption and customer info parity', () => {
  it('parses camelCase managementUrl and duplicateSubscriptionStores with snake_case fallback', () => {
    const camel = AppActorCustomerInfo.fromJson({
      managementUrl: 'https://billing.stripe.com/camel',
      duplicateSubscriptionStores: ['app_store', 'stripe'],
      entitlements: {
        pro: { identifier: 'pro', is_active: true, store: 'stripe' },
      },
    });
    expect(camel.managementUrl).toBe('https://billing.stripe.com/camel');
    expect(camel.duplicateSubscriptionStores).toEqual(['app_store', 'stripe']);
    expect(camel.entitlements.pro?.store).toBe(AppActorStore.Stripe);

    const snake = AppActorCustomerInfo.fromJson({
      management_url: 'https://billing.stripe.com/snake',
      duplicate_subscription_stores: ['play_store', 'stripe'],
    });
    expect(snake.managementUrl).toBe('https://billing.stripe.com/snake');
    expect(snake.duplicateSubscriptionStores).toEqual(['play_store', 'stripe']);
  });

  it('prefers URL fragment token over query and rejects invalid tokens', () => {
    const frag = 'A'.repeat(43);
    const query = 'B'.repeat(43);
    expect(
      AppActor.instance.parseAsWebPurchaseRedemption(
        `https://shop.example/open?token=${query}#a=1&token=${frag}`
      )?.token
    ).toBe(frag);
    expect(
      AppActor.instance.parseAsWebPurchaseRedemption(
        `myapp://redeem#token=${frag}`
      )?.token
    ).toBe(frag);
    expect(
      AppActor.instance.parseAsWebPurchaseRedemption(
        `https://shop.example/open?redemption_token=${query}`
      )?.token
    ).toBe(query);
    expect(
      AppActor.instance.parseAsWebPurchaseRedemption(
        'https://shop.example/open#token='
      )
    ).toBeNull();
    expect(AppActorWebPurchaseRedemption.fromToken('bad token!')).toBeNull();
  });

  it('bridges redeem_web_purchase and maps typed outcomes', async () => {
    const token = 'c'.repeat(43);
    const redemption = AppActorWebPurchaseRedemption.fromToken(token)!;
    mockExecute.mockResolvedValueOnce(
      JSON.stringify({
        success: {
          result: 'success',
          customer_info: {
            management_url: 'https://billing.stripe.com/p',
            duplicate_subscription_stores: ['app_store', 'stripe'],
          },
        },
      })
    );
    const ok = await AppActor.instance.redeemWebPurchase(redemption);
    expect(mockExecute).toHaveBeenCalledWith(
      'redeem_web_purchase',
      JSON.stringify({ token })
    );
    expect(ok.isSuccess).toBe(true);
    expect(ok.customerInfo?.managementUrl).toBe('https://billing.stripe.com/p');
    expect(ok.customerInfo?.duplicateSubscriptionStores).toEqual([
      'app_store',
      'stripe',
    ]);

    mockExecute.mockResolvedValueOnce(
      JSON.stringify({ success: { result: 'already_owned' } })
    );
    expect(
      (await AppActor.instance.redeemWebPurchase(redemption)).isAlreadyOwned
    ).toBe(true);

    mockExecute.mockResolvedValueOnce(
      JSON.stringify({ success: { result: 'invalid_token' } })
    );
    expect(
      (await AppActor.instance.redeemWebPurchase(redemption)).isInvalidToken
    ).toBe(true);

    mockExecute.mockResolvedValueOnce(
      JSON.stringify({ success: { result: 'expired' } })
    );
    const expired = await AppActor.instance.redeemWebPurchase(redemption);
    expect(expired.status).toBe('expired');
    expect(expired.isExpired).toBe(true);
    expect(expired.isInvalidToken).toBe(false);
    expect(expired.isAlreadyOwned).toBe(false);
  });
});
