jest.mock('../lib/environment', () => ({
  environment: { chrome: false, notSupported: {}, notAllowed: {}, bugFreeVersions: {}, initialConfig: {}, browserConfig: {} },
  api: {
    runtime: { lastError: null },
    i18n: { getMessage: (key: string) => key },
    webRequest: {
      onAuthRequired: { addListener: jest.fn() },
      onCompleted: { addListener: jest.fn() },
      onErrorOccurred: { addListener: jest.fn() },
    }
  }
}));
jest.mock('../core/ProfileOperations', () => ({ ProfileOperations: {} }));
jest.mock('../lib/PolyFill', () => ({ PolyFill: {} }));
jest.mock('../core/Settings', () => ({
  Settings: {
    current: { proxyServers: [], proxyServerSubscriptions: [] },
    active: { activeProfile: null, currentProxyServer: null },
  }
}));

import { ProxyAuthentication } from '../core/ProxyAuthentication';
import { Settings } from '../core/Settings';
import { SmartProfileType } from '../core/definitions';

const auth = ProxyAuthentication as any;

function proxy(host: string, port: number, username = '', password = ''): any {
  return { id: host, name: host, host, port, protocol: 'HTTP', username, password };
}

const mainProxy = proxy('main.example.com', 8080, 'main-user', 'main-pass');
const ruleProxy = proxy('rule.example.com', 3128, 'rule-user', 'rule-pass');
const openProxy = proxy('open.example.com', 3128);
const subProxy = proxy('sub.example.com', 1080, 'sub-user', 'sub-pass');

let nextRequestId = 1;
function challenge(host: string, port: number, extra: any = {}) {
  return auth.onAuthRequired({ requestId: String(nextRequestId++), isProxy: true, challenger: { host, port }, ...extra });
}

function credentials(p: any) {
  return { authCredentials: { username: p.username, password: p.password } };
}

describe('ProxyAuthentication', () => {
  beforeEach(() => {
    auth.pendingRequests = {};
    (Settings as any).active.activeProfile = { profileType: SmartProfileType.SmartRules };
    (Settings as any).active.currentProxyServer = mainProxy;
    (Settings as any).current.proxyServers = [mainProxy, ruleProxy, openProxy];
    (Settings as any).current.proxyServerSubscriptions = [{ name: 'sub', proxies: [subProxy] }];
  });

  it('answers the current proxy with its credentials', () => {
    expect(challenge('main.example.com', 8080)).toEqual(credentials(mainProxy));
  });

  it('answers a rule proxy with its own credentials, not the current proxy', () => {
    expect(challenge('rule.example.com', 3128)).toEqual(credentials(ruleProxy));
  });

  it('does not leak current proxy credentials to a proxy without username', () => {
    expect(challenge('open.example.com', 3128)).toEqual({});
  });

  it('does not leak credentials to an unknown challenger', () => {
    expect(challenge('evil.example.com', 8080)).toEqual({});
    expect(challenge('main.example.com', 9999)).toEqual({});
  });

  it('returns nothing when there is no challenger', () => {
    expect(auth.onAuthRequired({ requestId: 'x', isProxy: true })).toEqual({});
  });

  it('answers a subscription proxy with its credentials', () => {
    expect(challenge('sub.example.com', 1080)).toEqual(credentials(subProxy));
  });

  it('answers concurrent requests challenged by the same rule proxy', () => {
    expect(challenge('rule.example.com', 3128)).toEqual(credentials(ruleProxy));
    expect(challenge('rule.example.com', 3128)).toEqual(credentials(ruleProxy));
  });

  it('cancels a second challenge for the same request until it finishes', () => {
    const details = { requestId: 'same', isProxy: true, challenger: { host: 'main.example.com', port: 8080 } };

    expect(auth.onAuthRequired(details)).toEqual(credentials(mainProxy));
    expect(auth.onAuthRequired(details)).toEqual({ cancel: true });

    auth.onRequestFinished({ requestId: 'same' });
    expect(auth.onAuthRequired(details)).toEqual(credentials(mainProxy));
  });

  it.each([SmartProfileType.Direct, SmartProfileType.SystemProxy, null])('firefox still answers the asking proxy when the active profile is %s', (profileType) => {
    // e.g. the incognito profile uses rule proxies while the active profile is Direct
    (Settings as any).active.activeProfile = profileType == null ? null : { profileType };
    expect(challenge('rule.example.com', 3128)).toEqual(credentials(ruleProxy));
  });

  it.each([SmartProfileType.Direct, SmartProfileType.SystemProxy, null])('chrome returns nothing when the active profile is %s', (profileType) => {
    (Settings as any).active.activeProfile = profileType == null ? null : { profileType };
    const callback = jest.fn();

    auth.onAuthRequiredChromeAsync({ requestId: 'chrome-p', isProxy: true, challenger: { host: 'main.example.com', port: 8080 } }, callback);

    expect(callback).toHaveBeenCalledWith({});
  });

  it('chrome returns nothing when there is no current proxy', () => {
    (Settings as any).active.currentProxyServer = null;
    const callback = jest.fn();

    auth.onAuthRequiredChromeAsync({ requestId: 'chrome-n', isProxy: true, challenger: { host: 'rule.example.com', port: 3128 } }, callback);

    expect(callback).toHaveBeenCalledWith({});
  });

  it('chrome cancels a second challenge for the same request', () => {
    const details = { requestId: 'chrome-same', isProxy: true, challenger: { host: 'main.example.com', port: 8080 } };
    const callback = jest.fn();

    auth.onAuthRequiredChromeAsync(details, callback);
    auth.onAuthRequiredChromeAsync(details, callback);

    expect(callback).toHaveBeenNthCalledWith(1, credentials(mainProxy));
    expect(callback).toHaveBeenNthCalledWith(2, { cancel: true });
  });

  it('ignores non-proxy authentication', () => {
    expect(challenge('main.example.com', 8080, { isProxy: false })).toEqual({});
  });

  it('chrome answers a rule proxy with its own credentials, not the current proxy', () => {
    const callback = jest.fn();
    auth.onAuthRequiredChromeAsync(
      { requestId: 'chrome-1', isProxy: true, challenger: { host: 'rule.example.com', port: 3128 } }, callback);

    expect(callback).toHaveBeenCalledWith(credentials(ruleProxy));

    const leak = jest.fn();
    auth.onAuthRequiredChromeAsync(
      { requestId: 'chrome-2', isProxy: true, challenger: { host: 'open.example.com', port: 3128 } }, leak);
    expect(leak).toHaveBeenCalledWith({});
  });

  it('chrome works without a callback', () => {
    expect(auth.onAuthRequiredChromeAsync(
      { requestId: 'chrome-3', isProxy: true, challenger: { host: 'main.example.com', port: 8080 } })).toEqual(credentials(mainProxy));
  });

  it('normalizes host case, IPv6 brackets and string ports', () => {
    const ipv6Proxy = proxy('[2001:db8::1]', 8888, 'v6-user', 'v6-pass');
    (Settings as any).current.proxyServers.push(ipv6Proxy);

    expect(challenge('MAIN.Example.COM', 8080)).toEqual(credentials(mainProxy));
    expect(challenge('2001:db8::1', '8888' as any)).toEqual(credentials(ipv6Proxy));
  });
});
