import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { request, type RequestOptions } from 'node:https';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import ipaddr from 'ipaddr.js';

export type Destination = { id: string; url: string; secret: string };
export type Delivery = { status: number; body: string };
export type Post = (url: string, body: string, headers: Record<string, string>) => Promise<Delivery>;
export class CallbackVerificationError extends Error {
  constructor() { super('Callback verification failed'); }
}

/** Raised before any network work when too many callback checks are already running. */
export class CallbackVerificationBusyError extends Error {}

// One relay process serves a single MCP principal. Each subscribe/renew waits for a
// callback check of up to 10 seconds; bound how many may run at once across all
// event features, and let identical concurrent renewals share one check.
export const MAX_CALLBACK_VERIFICATIONS = 4;
let verificationsInFlight = 0;
export class CallbackDestinationError extends Error {
  readonly hostname: string;
  constructor(hostname: string) {
    super('Callback destination is not allowed');
    this.hostname = /^[a-z0-9.-]{1,253}$/i.test(hostname) ? hostname : '[invalid hostname]';
  }
}

export function publicAddress(address: string): boolean {
  try { return ipaddr.process(address).range() === 'unicast'; } catch { return false; }
}

export function callbackUrl(value: string, allowedHosts: readonly string[]): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      (url.port && url.port !== '443') || !allowedHosts.includes(url.hostname)) {
    throw new CallbackDestinationError(url.hostname);
  }
  return url;
}

/** The transport failed before the signed HTTP request could be written. */
export class CallbackNotSentError extends Error {
  constructor(cause?: unknown) { super('Callback was not sent', {cause}); }
}

type CallbackNetwork = {
  lookup(hostname: string, options: {all: true}): Promise<LookupAddress[]>;
  request(url: URL, options: RequestOptions & {autoSelectFamily: boolean; autoSelectFamilyAttemptTimeout: number},
    receive: (response: IncomingMessage) => void): ClientRequest;
};

// Keep DNS within the request deadline. A late DNS result cannot start a POST.
function resolveCallback(hostname: string, signal: AbortSignal, resolveHost: CallbackNetwork['lookup']) {
  return new Promise<LookupAddress[]>((resolve, reject) => {
    const expired = () => reject(signal.reason);
    signal.addEventListener('abort', expired, {once: true});
    resolveHost(hostname, {all: true}).then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', expired));
  });
}

export function safePost(allowedHosts: readonly string[], network: CallbackNetwork = {lookup, request}): Post {
  return async (value, body, headers) => {
    let submitted = false;
    try {
      const url = callbackUrl(value, allowedHosts);
      const signal = AbortSignal.timeout(10_000);
      const addresses = await resolveCallback(url.hostname, signal, network.lookup);
      if (!addresses.length || addresses.some(item => !publicAddress(item.address))) {
        throw new Error('Callback DNS has no exclusively public address set');
      }
      return await new Promise<Delivery>((resolve, reject) => {
        // Node selects a working TCP address before TLS and before the one HTTP
        // request. Supply only this validated DNS snapshot, keeping Host and SNI.
        const req = network.request(url, {
          method: 'POST', agent: false, signal, rejectUnauthorized: true,
          autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 250,
          headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) },
          lookup: (_host, options, done) => {
            if (options.all) done(null, addresses);
            else done(null, addresses[0].address, addresses[0].family);
          },
        }, response => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > 16_384) { response.destroy(); reject(new Error('Callback response too large')); }
            else chunks.push(chunk);
          });
          response.on('error', reject);
          response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('error', reject);
        req.once('socket', socket => socket.once('secureConnect', () => {
          submitted = true;
          req.end(body); // A missing acknowledgement after this point can mean delivery.
        }));
      });
    } catch (error) {
      if (!submitted) throw new CallbackNotSentError(error);
      throw error;
    }
  };
}

/**
 * Standard Webhooks symmetric (v1) signature: HMAC-SHA256 with the decoded
 * `whsec_` key over `id.timestamp.body`, base64-encoded.
 * https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md#signature-scheme
 */
export function signWebhook(secret: string, id: string, at: Date, body: string): string {
  const key = Buffer.from(signingSecret(secret).slice(6), 'base64');
  return 'v1,' + createHmac('sha256', key).update(`${id}.${Math.floor(at.getTime() / 1000)}.${body}`).digest('base64');
}

export function signingSecret(value: string): string {
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('Invalid signing secret');
  const bytes = Buffer.from(value.slice(6), 'base64');
  if (bytes.length < 24 || bytes.length > 64 || bytes.toString('base64') !== value.slice(6)) {
    throw new Error('Invalid signing secret');
  }
  return value;
}

export class WebhookSender {
  private post: Post;
  constructor(post: Post) { this.post = post; }
  async send(destination: Destination, id: string, payload: unknown, previousSecret?: string): Promise<Delivery> {
    let body: string;
    let headers: Record<string, string>;
    try {
      body = JSON.stringify(payload);
      if (Buffer.byteLength(body) > 262_144) throw new Error('Event payload too large');
      const now = new Date();
      let signature = signWebhook(destination.secret, id, now, body);
      if (previousSecret !== undefined && previousSecret !== destination.secret) {
        signature += ' ' + signWebhook(previousSecret, id, now, body);
      }
      headers = {
        'Content-Type': 'application/json',
        'webhook-id': id, 'webhook-timestamp': String(Math.floor(now.getTime() / 1000)),
        'webhook-signature': signature, 'X-MCP-Subscription-Id': destination.id,
      };
    } catch (error) {
      throw new CallbackNotSentError(error);
    }
    // Only the transport can tell whether a failure after this call preceded the write.
    return this.post(destination.url, body, headers);
  }
  private readonly verifications = new Map<string, Promise<void>>();
  verify(destination: Destination): Promise<void> {
    const key = createHash('sha256').update(JSON.stringify([destination.id, destination.url, destination.secret])).digest('hex');
    const shared = this.verifications.get(key);
    if (shared) return shared;
    if (verificationsInFlight >= MAX_CALLBACK_VERIFICATIONS) return Promise.reject(new CallbackVerificationBusyError());
    verificationsInFlight++;
    const run = this.challenge(destination).finally(() => { verificationsInFlight--; this.verifications.delete(key); });
    this.verifications.set(key, run);
    return run;
  }
  private async challenge(destination: Destination): Promise<void> {
    const challenge = randomUUID();
    let response: Delivery;
    try { response = await this.send(destination, `verify_${randomUUID()}`, { type: 'verification', challenge }); }
    catch { throw new CallbackVerificationError(); }
    let echoed: unknown;
    try { echoed = JSON.parse(response.body).challenge; } catch { /* rejected below */ }
    if (response.status < 200 || response.status >= 300 || typeof echoed !== 'string' ||
      Buffer.byteLength(echoed) !== Buffer.byteLength(challenge) ||
      !timingSafeEqual(Buffer.from(echoed), Buffer.from(challenge))) throw new CallbackVerificationError();
  }
}
