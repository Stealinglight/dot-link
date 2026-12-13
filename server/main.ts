import { HomeDesignationConversation } from './switchbot/designation-conversation.ts';
import { HomeDesignations, validateHomeTarget } from './switchbot/designations.ts';
import { SwitchBotContext } from './switchbot/context.ts';
import { switchBotCredentials, switchBotGeneration } from './switchbot/credentials.ts';
import { HealthContext } from './health/context.ts';
import { healthKeychain } from './health/vault.ts';
import { fileURLToPath } from 'node:url';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { WeatherContext } from './weather/context.ts';
import { WeatherService } from './weather/service.ts';
import { RainRateService } from './weather/rain-rate/service.ts';
import { resolve } from 'node:path';
import { Bridge } from './bridge.ts';
import { bridgeServer } from './http.ts';
import { safePost, WebhookSender } from './webhook.ts';
import { NotificationInbox } from './notifications.ts';
import { LatencyLog } from './latency.ts';
import { LocationContext } from './location.ts';
import { MobilityAcquisition } from './mobility/context.ts';
import { LocalGeography } from './geography/loader.ts';
import { PairingAuthority } from './pairing-authority.ts';
import { LocationHistoryStore } from './history/store.ts';
import { ArchiveAuthority } from './history/archive-authority.ts';
import { AssertionStore } from './relationships/assertion-store.ts';
import { PlaceAssociations, validatePlace } from './relationships/place-associations.ts';
import { archiveKeyProvider } from './history/archive-key.ts';
import { EnvironmentHistory } from './history/environment-history.ts';
import type { FactorArchives } from './history/archive-controls.ts';
import { createHash } from 'node:crypto';
import { SharingActivation } from './sharing-activation.ts';
import { G2DeliveryAvailability } from './g2-availability.ts';
import { DeliveryRouting } from './delivery-routing.ts';
import { RoutingDiagnostics } from './routing-diagnostics.ts';
import { macClientVersion } from './mac-client-version.ts';

try {writeFileSync(resolve('.runtime/health-admin-key'),randomBytes(32).toString('base64url'),{flag:'wx',mode:0o600});} catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;}
const tokens = {
  healthAdmin: readFileSync(resolve('.runtime/health-admin-key'),'utf8').trim(),
  mcp: readFileSync(resolve('.runtime/mcp-key'), 'utf8').trim(),
  device: readFileSync(resolve('.runtime/device-key'), 'utf8').trim(),
  notification: existsSync(resolve('.runtime/notification-key')) ? readFileSync(resolve('.runtime/notification-key'), 'utf8').trim() : undefined,
};
const hosts = (process.env.DOT_CALLBACK_HOSTS ?? '').split(',').map(value => value.trim()).filter(Boolean);
// An empty allowlist permits discovery but rejects every callback subscription.
const port = Number(process.env.DOT_BRIDGE_PORT ?? 3460);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid port');
const pairing = new PairingAuthority(resolve('.runtime/pairing'));
const availability = new G2DeliveryAvailability((owner, runtime) => pairing.currentRuntime(owner, runtime));
const legacyLocationOwner = createHash('sha256').update(tokens.device).digest('hex');
const macVersion = process.env.DOT_LINK_APP_RUNTIME === '1' ? await macClientVersion(new URL('../../../Info.plist', import.meta.url), true) : undefined;
const routing = new DeliveryRouting(resolve('.runtime/chat-handoffs.json'), availability,
  owner => owner === legacyLocationOwner || pairing.authorizedSubject(owner), new RoutingDiagnostics(resolve('.runtime/routing-diagnostics.json'), macVersion));
const bridge = new Bridge(resolve('.runtime/bridge-state.json'), new WebhookSender(safePost(hosts)), hosts, new LatencyLog(resolve('.runtime/latency-bridge.jsonl')), {routing});
let notifications: NotificationInbox | undefined;
if (tokens.notification) {
  try {
    const path = resolve('.runtime/notification-state.json');
    // Only a missing file is a first start. A broken link must not be
    // replaced with an empty inbox that forgets the recipient or a stop.
    const file = lstatSync(path, {throwIfNoEntry:false});
    if (file && !file.isFile()) throw new Error('Invalid notification storage');
    notifications = new NotificationInbox(path, new WebhookSender(safePost(hosts)), hosts, Date.now, routing);
  } catch { console.error('Mac notification storage unavailable; ordinary conversation remains available'); }
}
const appExecutable = process.env.DOT_LINK_APP_RUNTIME === '1' ? fileURLToPath(new URL('../../../MacOS/DotLink', import.meta.url)) : undefined;
const archiveDirectory = resolve('.runtime/factor-history');
let history: LocationHistoryStore | undefined;
let archives: FactorArchives | undefined;
let archiveTimer: NodeJS.Timeout | undefined;
if (appExecutable || existsSync(resolve(archiveDirectory, 'authority.sqlite'))) {
  try {
    const archive = new ArchiveAuthority(archiveDirectory, archiveKeyProvider(appExecutable), {
      locationContinuity: () => history?.continuity(),
      ownerStatus: owner => owner === legacyLocationOwner ? 'authorized' : pairing.subjectStatus(owner),
    });
    archives = {authority: archive, environment: new EnvironmentHistory(archive)};
    let running = false, failed = false;
    const maintain = async () => {
      if (running) return;
      running = true;
      try { await archive.maintain(); failed = false; }
      catch {
        if (!failed) console.error('Protected history maintenance unavailable; ordinary conversation remains available');
        failed = true;
      } finally { running = false; }
    };
    void maintain();
    archiveTimer = setInterval(maintain, 60_000);
    archiveTimer.unref();
  } catch { console.error('Protected history unavailable; ordinary conversation remains available'); }
}
try {
  history = new LocationHistoryStore(resolve('.runtime/location-history'), {
    archive: () => archives?.authority,
    ownerAuthorized: owner => owner === legacyLocationOwner || pairing.authorizedSubject(owner),
    ownerRevoked: owner => owner !== legacyLocationOwner && pairing.subjectStatus(owner) === 'revoked',
    announce: (input, guard) => bridge.sendMessage(input, guard, undefined, guard, history?.historyOwner()),
  });
} catch { console.error('Location history unavailable; ordinary conversation remains available'); }
const locations = new LocationContext(resolve('.runtime/location-subscription.json'), new WebhookSender(safePost(hosts)), hosts,
  bridge.sendMessage.bind(bridge), Date.now,
  owner => owner === legacyLocationOwner || pairing.authorizedSubject(owner),
  output=>new LocalGeography(resolve('.runtime/geography'),output),()=>new MobilityAcquisition(), {
    attachGeography: (fix, evidence, owner) => history?.attachGeography(fix, evidence, owner),
    archiveMobility: owner => archives?.environment.capture(owner, 'mobility'),
  });
let weather: WeatherContext | undefined;
try {
  weather = new WeatherContext(resolve('.runtime/weather-consent.json'),
    new WeatherService(resolve('.runtime/weather-cache.json')), locations,
    {ownerAuthorized: owner => owner === legacyLocationOwner || pairing.authorizedSubject(owner),
      satellite: new RainRateService(resolve('.runtime/weather-rain-frames')),
      archive: owner => archives?.environment.capture(owner, 'weather'),
      ownerRevoked: owner => owner !== legacyLocationOwner && pairing.subjectStatus(owner) === 'revoked'});
} catch { console.error('Weather unavailable; ordinary conversation remains available'); }
const health = new HealthContext(resolve('.runtime/health/state.enc'), {
  archivePeriod: owner => archives?.authority.periodFor(owner),
  phoneTime: (dates,owner) => history?.readPhoneTime(dates,owner) ?? {evidence:{status:'unavailable'}},
  key: healthKeychain(appExecutable),
  ownerAuthorized: owner => owner === legacyLocationOwner || pairing.authorizedSubject(owner),
  ownerRevoked: owner => owner !== legacyLocationOwner && pairing.subjectStatus(owner) === 'revoked',
  announce: bridge.sendMessage.bind(bridge), sender: new WebhookSender(safePost(hosts)),hosts,
});
let switchbot: SwitchBotContext | undefined;
if (appExecutable) {
  try {
    const runtime = resolve('.runtime');
    switchbot = new SwitchBotContext(resolve(runtime, 'switchbot-consent.json'), {
      credentials: switchBotCredentials(appExecutable),
      generation: () => switchBotGeneration(runtime),
      ownerAuthorized: owner => pairing.authorizedSubject(owner),
      ownerRevoked: owner => pairing.subjectStatus(owner) === 'revoked',
    });
  } catch { console.error('SwitchBot sharing unavailable; ordinary conversation remains available'); }
}
const activation: SharingActivation[] = [];
try {activation.push(new SharingActivation(health.activationStore,bridge,health,Date.now,'health'));}
catch {console.error('Health activation unavailable; ordinary conversation remains available');}
try { activation.push(new SharingActivation(resolve('.runtime/sharing-activation.json'), bridge, locations)); }
catch { console.error('Sharing activation unavailable; ordinary conversation remains available'); }
notifications?.connectConversation(bridge);
let places: PlaceAssociations | undefined;
let placeTimer: NodeJS.Timeout | undefined;
if (appExecutable) {
  try {
    const store = new AssertionStore(resolve('.runtime/associations'), archiveKeyProvider(appExecutable), {
      namespace:'places', validate:validatePlace, ownerStatus:owner => pairing.subjectStatus(owner),
    });
    places = new PlaceAssociations(store, archives?.environment, (id, confirming) => bridge.currentDesignationQuestion(id, confirming),
      Date.now, subject => pairing.isSoleAuthorizedSubject(subject));
    let busy = false;
    const maintain = async () => {
      if (busy) return;
      busy = true;
      try { await places?.maintain(); } catch { /* A locked source stays unavailable until the next maintenance pass. */ }
      finally { busy = false; }
    };
    void maintain();
    placeTimer = setInterval(maintain, 60_000);
    placeTimer.unref();
  } catch { console.error('Saved places unavailable; ordinary conversation remains available'); }
}
let home: HomeDesignations | undefined;
let homeConversation: HomeDesignationConversation | undefined;
let homeTimer: NodeJS.Timeout | undefined;
if (appExecutable && switchbot) {
  try {
    const store = new AssertionStore(resolve('.runtime/associations'), archiveKeyProvider(appExecutable), {
      namespace:'home', validate:validateHomeTarget, ownerStatus:owner => pairing.subjectStatus(owner),
    });
    home = new HomeDesignations(store, switchbot);
    homeConversation = new HomeDesignationConversation(home, bridge, owner => pairing.isSoleAuthorizedSubject(owner));
    let maintaining = false;
    const maintain = async () => {
      if (maintaining) return;
      maintaining = true;
      try { await home?.maintain(); } catch { /* Retry when the owner store or source becomes available. */ }
      finally { maintaining = false; }
    };
    void maintain();
    homeTimer = setInterval(maintain,60_000);
    homeTimer.unref();
  } catch { console.error('Saved Home devices unavailable; ordinary Home sharing remains available'); }
}
const server = bridgeServer(bridge, tokens, notifications, locations, history, weather, activation, health, archives, availability, switchbot, undefined, places, homeConversation);
server.requestTimeout = 15_000;
server.headersTimeout = 10_000;
server.listen(port, '127.0.0.1', () => console.log(`Private Dot bridge listening on 127.0.0.1:${port}; Dot connection not verified`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {clearInterval(homeTimer);home?.close();clearInterval(placeTimer);places?.close();clearInterval(archiveTimer);archives?.authority.close();weather?.close();history?.close();locations.close();server.close(() => process.exit(0));});
