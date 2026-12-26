/**
 * Long polling: a server that holds the heartbeat open until it has something to say is
 * answered with the next heartbeat at once, so an action from the dashboard reaches the
 * tablet without waiting for the 30 s interval (which stops while the screen is off).
 * A server that answers at once keeps the interval alone, as before.
 */
export {};

const { NativeModules } = require('react-native');
NativeModules.HttpServerModule = {
  executeNativeCommand: jest.fn(),
  captureScreenshotBase64: jest.fn(),
};

jest.mock('../src/services/DeviceControlService', () => ({
  __esModule: true,
  default: { getStatus: () => Promise.reject(new Error('no telemetry in this test')) },
}));

jest.mock('../src/utils/capabilities', () => ({
  getCapabilities: () => Promise.resolve([]),
}));

jest.mock('../src/utils/secureStorage', () => ({
  ...jest.requireActual('../src/utils/secureStorage'),
  getCloudCredentials: jest.fn(() => Promise.resolve(null)),
  clearCloudCredentials: jest.fn(() => Promise.resolve()),
}));

const { CloudSyncService } = require('../src/utils/CloudSyncService');

const CREDS = {
  deviceId: 'dev-1',
  apiKey: 'fk_test',
  cloudUrl: 'https://cloud.test',
  organizationName: 'Test Org',
};

let clock = 1_800_000_000_000;
let heartbeats = 0;

/** Each heartbeat takes `holdMs` on the server clock; the next ones never answer. */
function serverHolding(holdMs: number, reply: object = {}) {
  heartbeats = 0;
  (globalThis as any).fetch = jest.fn((url: string) => {
    if (!url.includes('/heartbeat/')) { // the command poll a reply with work starts
      const body = url.includes('/updates/') ? [] : { commands: [] };
      return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve(body) });
    }
    heartbeats += 1;
    if (heartbeats > 1) return new Promise(() => {}); // the chained one stays held
    clock += holdMs;
    return Promise.resolve({
      status: 200,
      ok: true,
      json: () => Promise.resolve({ config_version: 0, pending_commands: 0, sync_action: 'none', ...reply }),
    });
  });
}

/** Wall-clock ms; Date.now is mocked in these tests. */
const realDateNow = Date.now.bind(Date); // taken before beforeEach mocks it
const realNow = () => realDateNow();
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
/** Lets the chain run; a busy machine needs more turns, so wait on the outcome, up to 2 s. */
async function until(done: () => boolean) {
  const end = realNow() + 2000;
  while (!done() && realNow() < end) await settle();
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
  clock += 60_000; // clear of the gap between two scheduled heartbeats
  Object.assign(CloudSyncService as any, { isRunning: true, serverHoldsReplies: false, heartbeatInFlight: false });
});

afterEach(() => {
  (CloudSyncService as any).isRunning = false;
  jest.restoreAllMocks();
});

describe('heartbeat long polling', () => {
  it('asks again at once when the server held the reply', async () => {
    serverHolding(25_000);
    await CloudSyncService.sendHeartbeat(CREDS);
    await until(() => heartbeats >= 2);
    expect(heartbeats).toBe(2);
  });

  it('leaves a server that answers at once to the interval', async () => {
    serverHolding(200);
    await CloudSyncService.sendHeartbeat(CREDS);
    await until(() => heartbeats >= 2);
    expect(heartbeats).toBe(1);
  });

  it('after a held reply, asks again at once when a reply is answered early with work', async () => {
    (CloudSyncService as any).serverHoldsReplies = true;
    serverHolding(300, { pending_commands: 1 });
    await CloudSyncService.sendHeartbeat(CREDS);
    await until(() => heartbeats >= 2);
    expect(heartbeats).toBe(2);
  });

  it('does not chain once the service is stopped', async () => {
    (CloudSyncService as any).isRunning = false;
    serverHolding(25_000);
    await CloudSyncService.sendHeartbeat(CREDS);
    await until(() => heartbeats >= 2);
    expect(heartbeats).toBe(1);
  });
});
