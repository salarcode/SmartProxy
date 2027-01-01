import { ProxyRule, ProxyRuleType, ProxyServer, SettingsConfig, SmartProfile, SmartProfileType, TabProxyStatus, getBuiltinSmartProfiles } from '../core/definitions';
import { ProxyEngineFirefox } from '../core/ProxyEngineFirefox';
import { Settings } from '../core/Settings';
import { TabManager } from '../core/TabManager';
import { environment } from '../lib/environment';

const engine = ProxyEngineFirefox as any;

beforeEach(() => {
  environment.extensionVersion = '2.5';
  jest.spyOn(console, 'log').mockImplementation(() => { });
});
afterEach(() => {
  jest.restoreAllMocks();
  Settings.current = null;
  Settings.active = null;
});

function server(id: string, host: string): ProxyServer {
  return Object.assign(new ProxyServer(), { id, name: id, host, port: 8080, protocol: 'HTTP' });
}

function rule(hostName: string, whiteList = false): ProxyRule {
  return Object.assign(new ProxyRule(), {
    enabled: true, ruleType: ProxyRuleType.DomainSubdomain, ruleSearch: hostName, hostName, whiteList
  });
}

function findProfile(settings: SettingsConfig, type: SmartProfileType): SmartProfile {
  return settings.proxyProfiles.find(p => p.profileType == type);
}

/** Uses one profile for the normal windows and another one for the private windows */
function useProfiles(normal: SmartProfileType, incognito: SmartProfileType, change?: (settings: SettingsConfig) => void) {
  const settings = new SettingsConfig();
  Settings.setDefaultSettings(settings);
  settings.proxyProfiles = getBuiltinSmartProfiles();
  settings.proxyServers = [server('default', 'default.proxy.test'), server('private', 'private.proxy.test')];
  settings.defaultProxyServerId = 'default';
  settings.activeProfileId = findProfile(settings, normal).profileId;
  settings.options.activeIncognitoProfileId = findProfile(settings, incognito).profileId;
  change?.(settings);

  Settings.current = settings;
  Settings.active = null;
  Settings.updateActiveSettings();
}

function proxyFor(url: string, incognito: boolean) {
  return engine.handleProxyRequest({ url, incognito, tabId: -1, type: 'main_frame', method: 'GET' });
}

describe('ProxyEngineFirefox private browsing profile', () => {
  it('uses the rules of the private profile while the active profile is Direct', () => {
    useProfiles(SmartProfileType.Direct, SmartProfileType.SmartRules, settings => {
      findProfile(settings, SmartProfileType.SmartRules).proxyRules = [rule('blocked.test')];
    });

    expect(proxyFor('https://blocked.test/', true)).toMatchObject({ host: 'default.proxy.test' });
    expect(proxyFor('https://other.test/', true)).toEqual({ type: 'direct' });
    expect(proxyFor('https://blocked.test/', false)).toEqual({ type: 'direct' });
  });

  it('does not apply the bypass rules of the active profile to private windows', () => {
    useProfiles(SmartProfileType.SmartRules, SmartProfileType.AlwaysEnabledBypassRules, settings => {
      findProfile(settings, SmartProfileType.SmartRules).proxyRules = [rule('direct.test', true)];
    });

    expect(proxyFor('https://direct.test/', true)).toMatchObject({ host: 'default.proxy.test' });
    expect(proxyFor('https://direct.test/', false)).toEqual({ type: 'direct' });
  });

  it('uses the proxy server of the private profile', () => {
    useProfiles(SmartProfileType.AlwaysEnabledBypassRules, SmartProfileType.SmartRules, settings => {
      const profile = findProfile(settings, SmartProfileType.SmartRules);
      profile.proxyRules = [rule('blocked.test')];
      profile.profileProxyServerId = 'private';
    });

    expect(proxyFor('https://blocked.test/', true)).toMatchObject({ host: 'private.proxy.test' });
    expect(proxyFor('https://blocked.test/', false)).toMatchObject({ host: 'default.proxy.test' });
  });

  it('uses the default proxy server when the private profile has no server, not the one of the active profile', () => {
    useProfiles(SmartProfileType.AlwaysEnabledBypassRules, SmartProfileType.SmartRules, settings => {
      findProfile(settings, SmartProfileType.SmartRules).proxyRules = [rule('blocked.test')];
      findProfile(settings, SmartProfileType.AlwaysEnabledBypassRules).profileProxyServerId = 'private';
    });

    expect(proxyFor('https://blocked.test/', true)).toMatchObject({ host: 'default.proxy.test' });
    expect(proxyFor('https://blocked.test/', false)).toMatchObject({ host: 'private.proxy.test' });
  });
});

describe('ProxyEngineFirefox requests of a page in private browsing', () => {
  const pageUrl = 'https://page.test/';
  const tabId = 7;
  const tabs = TabManager as any;

  beforeEach(() => {
    jest.replaceProperty(environment, 'chrome', false);
    tabs.tabs = {};
  });
  afterEach(() => {
    tabs.tabs = {};
    tabs.currentTab = null;
  });

  const request = (url: string, incognito: boolean, documentUrl?: string) =>
    engine.handleProxyRequest({ url, incognito, tabId, documentUrl, type: documentUrl ? 'script' : 'main_frame', method: 'GET' });
  const updateTab = (incognito: boolean) => TabManager.updateTabData(null, { id: tabId, index: 0, url: pageUrl, incognito });
  const navigate = (url = pageUrl) => tabs.handleNavigationStarted({ tabId, frameId: 0, url });
  const notifyTab = (incognito: boolean, url: string, changes: any) => tabs.handleTabUpdated(tabId, changes, { id: tabId, index: 0, url, incognito });

  it.each([true, false])('keep the status of a new tab, which is used for the icon, proxyPerOrigin=%s', (proxyPerOrigin) => {
    useProfiles(SmartProfileType.Direct, SmartProfileType.SmartRules, settings => {
      settings.options.proxyPerOrigin = proxyPerOrigin;
      findProfile(settings, SmartProfileType.SmartRules).proxyRules = [rule('page.test')];
    });

    navigate();
    request(pageUrl, true);
    updateTab(true);

    expect(TabManager.getTab(tabId)).toMatchObject({ incognito: true, proxified: TabProxyStatus.Proxified, status: { statsHasProxifiedRequest: true } });
  });

  /** Each one opens the page in a different way */
  const opens: [string, (incognito: boolean) => void][] = [
    ['a known tab', incognito => { updateTab(incognito); navigate(); request(pageUrl, incognito); updateTab(incognito); }],
    ['a new tab', incognito => { navigate(); request(pageUrl, incognito); updateTab(incognito); }],
    ['a new tab without a request for the page', incognito => { navigate(); updateTab(incognito); }],
    ['a background tab which is redirected', incognito => {
      // `updateTabData` is only called for the active tab
      navigate('http://page.test/');
      notifyTab(incognito, 'about:blank', { status: 'loading' });
      request('http://page.test/', incognito);
      request(pageUrl, incognito);
      notifyTab(incognito, pageUrl, { url: pageUrl, status: 'loading' });
    }]
  ];

  describe.each(opens)('%s', (_name, open) => {
    it('do not follow the proxy rule of the active profile', () => {
      useProfiles(SmartProfileType.SmartRules, SmartProfileType.SmartRules, settings => {
        const other = findProfile({ proxyProfiles: getBuiltinSmartProfiles() } as SettingsConfig, SmartProfileType.SmartRules);
        other.profileId = 'private-rules';
        other.proxyRules = [rule('other.test')];
        settings.proxyProfiles.push(other);
        settings.options.activeIncognitoProfileId = other.profileId;
        findProfile(settings, SmartProfileType.SmartRules).proxyRules = [rule('page.test')];
      });

      open(true);
      expect(request('https://cdn.test/a.js', true, pageUrl)).toEqual({ type: 'direct' });

      tabs.tabs = {};
      open(false);
      expect(request('https://cdn.test/a.js', false, pageUrl)).toMatchObject({ host: 'default.proxy.test' });
    });

    it('do not follow the bypass rule of the active profile', () => {
      useProfiles(SmartProfileType.SmartRules, SmartProfileType.AlwaysEnabledBypassRules, settings => {
        settings.options.bypassPerOrigin = true;
        findProfile(settings, SmartProfileType.SmartRules).proxyRules = [rule('page.test', true), rule('cdn.test')];
      });

      open(true);
      expect(request('https://cdn.test/a.js', true, pageUrl)).toMatchObject({ host: 'default.proxy.test' });

      tabs.tabs = {};
      open(false);
      expect(request('https://cdn.test/a.js', false, pageUrl)).toEqual({ type: 'direct' });
    });
  });
});
