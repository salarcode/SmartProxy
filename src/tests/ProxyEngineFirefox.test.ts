import { ProxyRule, ProxyRuleType, ProxyServer, SettingsConfig, SmartProfile, SmartProfileType, getBuiltinSmartProfiles } from '../core/definitions';
import { ProxyEngineFirefox } from '../core/ProxyEngineFirefox';
import { Settings } from '../core/Settings';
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
});
