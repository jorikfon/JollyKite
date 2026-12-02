import assert from 'node:assert/strict';
import test from 'node:test';
import { NotificationManager } from '../src/NotificationManager.js';

test('push status confirms only saved subscriptions with matching browser keys', () => {
  const manager = Object.create(NotificationManager.prototype);
  manager.subscriptions = [];
  const subscription = {
    endpoint: 'https://example.test/push',
    keys: { auth: 'test-auth', p256dh: 'test-public-key' }
  };

  manager.saveSubscriptions = () => false;
  assert.throws(() => manager.addSubscription(subscription), /Could not persist push subscription/);
  assert.equal(manager.hasSubscription(subscription), false);

  manager.saveSubscriptions = () => true;
  assert.equal(manager.addSubscription(subscription), true);
  assert.equal(manager.addSubscription(subscription), false);
  assert.equal(manager.addSubscription({ endpoint: subscription.endpoint }), false);
  assert.equal(manager.addSubscription({ ...subscription, keys: { ...subscription.keys, auth: 'wrong' } }), false);
  assert.equal(manager.hasSubscription(subscription), true);
  assert.equal(manager.hasSubscription({ endpoint: subscription.endpoint }), false);
  assert.equal(manager.hasSubscription({ ...subscription, keys: { ...subscription.keys, auth: 'wrong' } }), false);

  manager.saveSubscriptions = () => false;
  assert.equal(manager.removeSubscription(subscription.endpoint), false);
  assert.equal(manager.hasSubscription(subscription), true);
});
