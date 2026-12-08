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

function idsOf(type: RequestMonitorEvent) {
  return eventsOf(type).map(c => c.requestId).sort();
}

function tracked(requestId: string) {
  return monitor.requests.get(requestId);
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

function startBackgroundRequest(requestId: string, url: string) {
  events.onBeforeRequest({ requestId, tabId: -1, url, type: 'xmlhttprequest' });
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
    monitor.requests = new Map();
    monitor.isEnabled = () => true;

    calls = [];
    monitor.monitorCallback = (type: RequestMonitorEvent, req: any) => calls.push({ type, requestId: req.requestId });
  });

  afterEach(() => {
    if (monitor.timer)
      clearInterval(monitor.timer);
    monitor.timer = null;
    jest.useRealTimers();
  });

  describe('timeouts', () => {
    it('does not report fresh requests as timed out', () => {
      startRequest('1');

      tickAt(1500);
      tickAt(4500);

      expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(0);
      expect(tracked('1')).toBeDefined();
    });

    it('reports slow requests as timed out on every tick and keeps them', () => {
      startRequest('1');

      tickAt(6000);
      tickAt(7500);

      expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(2);
      expect(tracked('1')).toBeDefined();
    });

    it('does not report requests that already received headers', () => {
      startRequest('1');
      events.onHeadersReceived({ requestId: '1' });

      tickAt(6000);
      tickAt(30000);

      expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(0);
    });

    it('stops reporting timeout once headers arrive', () => {
      startRequest('1');
      tickAt(6000);
      events.onHeadersReceived({ requestId: '1' });
      tickAt(7500);

      expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(1);
      expect(eventsOf(RequestMonitorEvent.RequestRevertTimeout)).toHaveLength(1);
    });

    it('evicts stuck requests after max lifetime with one final timeout', () => {
      startRequest('1');

      tickAt(60000);

      expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(1);
      expect(tracked('1')).toBeUndefined();
    });

    it('evicts healthy long requests silently', () => {
      startRequest('1');
      events.onHeadersReceived({ requestId: '1' });

      tickAt(60000);

      expect(eventsOf(RequestMonitorEvent.RequestTimeout)).toHaveLength(0);
      expect(tracked('1')).toBeUndefined();
    });

    it('stops the timer when nothing is tracked and restarts it on a new request', () => {
      startRequest('1');
      expect(monitor.timer).not.toBeNull();

      events.onCompleted({ requestId: '1' });
      jest.advanceTimersByTime(1500);
      expect(monitor.timer).toBeNull();

      startRequest('2');
      expect(monitor.timer).not.toBeNull();
    });
  });

  describe('tracking', () => {
    it('tracks nothing while disabled', () => {
      monitor.isEnabled = () => false;

      startRequest('1');

      expect(tracked('1')).toBeUndefined();
      expect(monitor.timer).toBeNull();
      expect(calls).toHaveLength(0);
    });

    it('keeps only the fields it needs', () => {
      startRequest('1', { frameAncestors: [{ url: 'https://a.example/' }], originUrl: 'https://a.example/' });

      expect(Object.keys(tracked('1')).sort()).toEqual(
        ['isHealthy', 'isTimedOut', 'related', 'requestId', 'startTime', 'tabId', 'url']);
    });

    it('does not track websocket requests', () => {
      startRequest('1', { type: 'websocket', url: 'wss://example.com/socket' });

      expect(tracked('1')).toBeUndefined();
      expect(eventsOf(RequestMonitorEvent.RequestStart)).toHaveLength(0);
    });

    it('does not track ws:// urls even without the websocket type', () => {
      startRequest('1', { type: 'other', url: 'ws://example.com/socket' });
      startRequest('2', { type: 'other', url: 'wss://example.com/socket' });

      expect(tracked('1')).toBeUndefined();
      expect(tracked('2')).toBeUndefined();
    });
  });

  describe('background requests', () => {
    it('are not tracked without a matching tab request', () => {
      startBackgroundRequest('bg', 'https://other.example/');

      expect(tracked('bg')).toBeUndefined();
    });

    it('link only to tab requests, not to other background requests', () => {
      startRequest('1');
      startBackgroundRequest('a', 'https://example.com/1');
      startBackgroundRequest('b', 'https://example.com/1');

      expect(tracked('b').related.map((r: any) => r.requestId)).toEqual(['1']);
    });

    it('raise no events', () => {
      startRequest('1');
      events.onHeadersReceived({ requestId: '1' });
      startBackgroundRequest('bg', 'https://example.com/1');

      tickAt(6000);

      expect(calls.filter(c => c.requestId === 'bg')).toHaveLength(0);
    });

    it('are removed when their tab request is gone', () => {
      startRequest('1');
      startBackgroundRequest('bg', 'https://example.com/1');

      events.onCompleted({ requestId: '1' });

      expect(monitor.requests.size).toBe(0);
    });

    it('stay while another tab request still uses them', () => {
      startRequest('1', { url: 'https://example.com/shared' });
      startRequest('2', { tabId: 2, url: 'https://example.com/shared' });
      startBackgroundRequest('bg', 'https://example.com/shared');

      events.onCompleted({ requestId: '1' });

      expect(tracked('2')).toBeDefined();
      expect(tracked('bg').related.map((r: any) => r.requestId)).toEqual(['2']);
    });

    it('complete all their tab requests when completed', () => {
      startRequest('1', { url: 'https://example.com/shared' });
      startRequest('2', { tabId: 2, url: 'https://example.com/shared' });
      startBackgroundRequest('bg', 'https://example.com/shared');

      events.onCompleted({ requestId: 'bg' });

      expect(idsOf(RequestMonitorEvent.RequestComplete)).toEqual(['1', '2']);
      expect(monitor.requests.size).toBe(0);
    });

    it('do not fail their tab requests when they fail', () => {
      startRequest('1');
      startBackgroundRequest('bg', 'https://example.com/1');

      events.onErrorOccurred({ requestId: 'bg', error: 'NS_ERROR_NET_TIMEOUT' });

      expect(eventsOf(RequestMonitorEvent.RequestError)).toHaveLength(0);
      expect(tracked('bg')).toBeUndefined();
      expect(tracked('1')).toBeDefined();
    });

    it('detach on redirect and leave the tab request tracked', () => {
      startRequest('1');
      startBackgroundRequest('bg', 'https://example.com/1');

      startBackgroundRequest('bg', 'https://example.com/elsewhere');

      expect(tracked('bg')).toBeUndefined();
      expect(tracked('1').related).toBeNull();
    });

    it('are removed when their tab request is evicted', () => {
      startRequest('1');
      startBackgroundRequest('bg', 'https://example.com/1');

      tickAt(60000);

      expect(monitor.requests.size).toBe(0);
    });

    it('do not hide timeout-aborted for their tab request', () => {
      startRequest('1');
      startBackgroundRequest('bg', 'https://example.com/1');
      tickAt(6000);

      events.onErrorOccurred({ requestId: '1', error: 'net::ERR_ABORTED' });

      expect(idsOf(RequestMonitorEvent.RequestTimeoutAborted)).toEqual(['1']);
      expect(monitor.requests.size).toBe(0);
    });

    it('are removed when their tab is removed', () => {
      startRequest('1');
      startBackgroundRequest('bg', 'https://example.com/1');

      events.onTabRemovedInternal({ tabId: 1 });

      expect(monitor.requests.size).toBe(0);
    });
  });

  describe('redirects', () => {
    it('restart the request for the new url and drop the old entry', () => {
      startRequest('1');
      startBackgroundRequest('bg', 'https://example.com/1');

      events.onBeforeRedirect({ requestId: '1', redirectUrl: 'https://example.com/new' });
      startRequest('1', { url: 'https://example.com/new' });

      expect(idsOf(RequestMonitorEvent.RequestRedirected)).toEqual(['1']);
      expect(tracked('1').url).toBe('https://example.com/new');
      expect(tracked('bg')).toBeUndefined();
    });

    it('drop the old entry even while disabled', () => {
      startRequest('1');
      monitor.isEnabled = () => false;

      startRequest('1', { url: 'https://example.com/new' });

      expect(monitor.requests.size).toBe(0);
    });

    it('complete the request when redirected to the same url', () => {
      startRequest('1');

      events.onBeforeRedirect({ requestId: '1', redirectUrl: 'https://example.com/1' });

      expect(tracked('1')).toBeUndefined();
      expect(idsOf(RequestMonitorEvent.RequestComplete)).toEqual(['1']);
    });

    it('complete the request when redirected to a local page', () => {
      startRequest('1');

      events.onBeforeRedirect({ requestId: '1', redirectUrl: 'about:blank' });

      expect(tracked('1')).toBeUndefined();
      expect(idsOf(RequestMonitorEvent.RequestComplete)).toEqual(['1']);
    });

    it('are not reported for untracked requests', () => {
      events.onBeforeRedirect({ requestId: 'x', redirectUrl: 'https://example.com/new' });

      expect(calls).toHaveLength(0);
    });
  });

  describe('errors', () => {
    it('are reported for a tab request', () => {
      startRequest('1');

      events.onErrorOccurred({ requestId: '1', error: 'NS_ERROR_NET_TIMEOUT' });

      expect(idsOf(RequestMonitorEvent.RequestError)).toEqual(['1']);
      expect(tracked('1')).toBeUndefined();
    });

    it('are reported for a tab request that has background requests', () => {
      startRequest('1');
      startBackgroundRequest('bg', 'https://example.com/1');

      events.onErrorOccurred({ requestId: '1', error: 'NS_ERROR_NET_TIMEOUT' });

      expect(idsOf(RequestMonitorEvent.RequestError)).toEqual(['1']);
      expect(monitor.requests.size).toBe(0);
    });

    it('are reported even without an error text', () => {
      startRequest('1');

      events.onErrorOccurred({ requestId: '1' });

      expect(idsOf(RequestMonitorEvent.RequestError)).toEqual(['1']);
    });

    it('are ignored when blocked or local', () => {
      startRequest('1');
      startRequest('2', { url: 'http://127.0.0.1:8080/' });

      events.onErrorOccurred({ requestId: '1', error: 'NS_ERROR_BLOCKED_BY_POLICY' });
      events.onErrorOccurred({ requestId: '2', error: 'NS_ERROR_NET_TIMEOUT' });

      expect(eventsOf(RequestMonitorEvent.RequestError)).toHaveLength(0);
    });

    it('report timeout-aborted only for requests that timed out', () => {
      startRequest('1');
      tickAt(6000);
      startRequest('2');

      events.onErrorOccurred({ requestId: '1', error: 'net::ERR_ABORTED' });
      events.onErrorOccurred({ requestId: '2', error: 'net::ERR_ABORTED' });

      expect(idsOf(RequestMonitorEvent.RequestTimeoutAborted)).toEqual(['1']);
      expect(eventsOf(RequestMonitorEvent.RequestError)).toHaveLength(0);
    });
  });
});
