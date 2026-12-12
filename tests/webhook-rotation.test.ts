import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { CallbackNotSentError, WebhookSender } from '../server/webhook.ts';
import { verifyWebhook } from './webhook-verifier.ts';

const secret = () => 'whsec_' + randomBytes(32).toString('base64');
const destination = {id: 'sub_test', url: 'https://callback.example.test/events', secret: secret()};
const event = {name: 'notification.created', data: {notification_id: 'test'}};

test('a rotating webhook sends one payload with current and previous signatures over the same bytes', async () => {
  const previous = secret();
  let posts = 0;
  const sender = new WebhookSender(async (url, body, headers) => {
    posts++;
    assert.equal(url, destination.url);
    assert.equal(headers['X-MCP-Subscription-Id'], destination.id);
    assert.equal(headers['webhook-id'], 'evt_test');
    const signatures = headers['webhook-signature'].split(' ');
    assert.equal(signatures.length, 2);
    for (const [index, key] of [destination.secret, previous].entries()) {
      assert.deepEqual(verifyWebhook(key, body, headers), event);
      assert.deepEqual(verifyWebhook(key, body, {...headers, 'webhook-signature': signatures[index]}), event);
    }
    return {status: 202, body: ''};
  });
  await sender.send(destination, 'evt_test', event, previous);
  assert.equal(posts, 1);
});

test('ordinary sends, unchanged keys and callback verification use only the current signature', async () => {
  const sender = new WebhookSender(async (_url, body, headers) => {
    assert.equal(headers['webhook-signature'].split(' ').length, 1);
    assert.deepEqual(verifyWebhook(destination.secret, body, headers), JSON.parse(body));
    return {status: 200, body};
  });
  await sender.send(destination, 'evt_test', event);
  await sender.send(destination, 'evt_test', event, destination.secret);
  await sender.verify(destination);
});

test('an invalid previous signing key fails before transmission', async () => {
  const sender = new WebhookSender(async () => assert.fail('unexpected POST'));
  await assert.rejects(sender.send(destination, 'evt_test', event, 'invalid'), CallbackNotSentError);
});
