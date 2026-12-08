jest.mock('../lib/environment', () => ({
  environment: {
    chrome: true,
    name: 'chrome',
    version: 1,
    manifestV3: false,
    notSupported: {},
    notAllowed: {},
    bugFreeVersions: {},
    initialConfig: {},
    storageQuota: { syncQuotaBytesPerItem: () => 8000 },
    browserConfig: {}
  },
  api: {
    runtime: { lastError: null },
    browserAction: {},
    i18n: { getMessage: (key: string) => key },
    tabs: {}
  }
}));

import { RequestMonitorEvent, WebRequestMonitor } from '../core/WebRequestMonitor';

const monitor = WebRequestMonitor as any;
const events = monitor.events;

let calls: { type: RequestMonitorEvent; requestId: string }[];

function eventsOf(type: RequestMonitorEvent) {
  return calls.filter(c => c.type === type);
}

function startRequest(requestId: string, extra: any = {}) {
  events.onBeforeRequest({
    requestId,
    tabId: 1,
    url: `https://example.com/${requestId}`,
    type: 'xmlhttprequest',
    ...extra
  });
}

function tickAt(msFromStart: number) {
  jest.setSystemTime(START + msFromStart);
  monitor.timerTick();
}

const START = new Date('2026-01-01T00:00:00Z').getTime();

describe('WebRequestMonitor', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START);

    if (monitor.timer)
      clearInterval(monitor.timer);
    monitor.timer = null;
    monitor.requests = {};

    calls = [];
    monitor.monitorCallback = (type: RequestMonitorEvent, req: any) => calls.push({ type, requestId: req.requestId });
  });

  afterEach(() => {
    if (monitor.timer)
      clearInterval(monitor.timer);
    monitor.timer = null;
    jest.useRealTimers();
  });

  it('does not report fresh requests as timed out', () => {
    startRequest('1');

    tickAt(1500);
    tickAt(4500);

    expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(0);
    expect(monitor.requests['1']).toBeDefined();
  });

  it('reports slow requests as timed out on every tick and keeps them', () => {
    startRequest('1');

    tickAt(6000);
    tickAt(7500);

    expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(2);
    expect(monitor.requests['1']).toBeDefined();
  });

  it('does not report requests that already received headers', () => {
    startRequest('1');
    events.onHeadersReceived({ requestId: '1', tabId: 1, url: 'https://example.com/1' });

    tickAt(6000);
    tickAt(30000);

    expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(0);
  });

  it('stops reporting timeout once headers arrive', () => {
    startRequest('1');
    tickAt(6000);
    events.onHeadersReceived({ requestId: '1', tabId: 1, url: 'https://example.com/1' });
    tickAt(7500);

    expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(1);
    expect(eventsOf(RequestMonitorEvent.RequestRevertTimeout)).toHaveLength(1);
  });

  it('evicts stuck requests after max lifetime with one final timeout', () => {
    startRequest('1');

    tickAt(60000);

    expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(1);
    expect(monitor.requests['1']).toBeUndefined();
  });

  it('evicts healthy long requests silently', () => {
    startRequest('1');
    events.onHeadersReceived({ requestId: '1', tabId: 1, url: 'https://example.com/1' });

    tickAt(60000);

    expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(0);
    expect(monitor.requests['1']).toBeUndefined();
  });

  it('does not track websocket requests', () => {
    startRequest('1', { type: 'websocket', url: 'wss://example.com/socket' });

    expect(monitor.requests['1']).toBeUndefined();
    expect(eventsOf(RequestMonitorEvent.RequestStart)).toHaveLength(0);
  });

  it('does not track ws:// urls even without the websocket type', () => {
    startRequest('1', { type: 'other', url: 'ws://example.com/socket' });
    startRequest('2', { type: 'other', url: 'wss://example.com/socket' });

    expect(monitor.requests['1']).toBeUndefined();
    expect(monitor.requests['2']).toBeUndefined();
  });

  it('stops the timer when nothing is tracked and restarts it on a new request', () => {
    startRequest('1');
    expect(monitor.timer).not.toBeNull();

    events.onCompleted({ requestId: '1', tabId: 1, url: 'https://example.com/1' });
    jest.advanceTimersByTime(1500);
    expect(monitor.timer).toBeNull();

    startRequest('2');
    expect(monitor.timer).not.toBeNull();
  });

  it('completes related background requests along with the tab request', () => {
    startRequest('1');
    events.onBeforeRequest({ requestId: 'bg', tabId: -1, url: 'https://example.com/1', type: 'xmlhttprequest' });
    expect(monitor.requests['bg']).toBeDefined();

    events.onCompleted({ requestId: '1', tabId: 1, url: 'https://example.com/1' });

    expect(monitor.requests['1']).toBeUndefined();
    expect(monitor.requests['bg']).toBeUndefined();
  });

  it('detaches related requests when a tab is removed', () => {
    startRequest('1');
    events.onBeforeRequest({ requestId: 'bg', tabId: -1, url: 'https://example.com/1', type: 'xmlhttprequest' });
    const bg = monitor.requests['bg'];

    events.onTabRemovedInternal({ tabId: 1 });

    expect(monitor.requests['1']).toBeUndefined();
    expect(bg._relatedRequests).toHaveLength(0);
  });
});
