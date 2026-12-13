import {
  ProxyServer, CompiledProxyRule, CompiledProxyRuleType, SmartProfileType, SettingsConfig, ProxyRuleType,
  ProxyRuleSpecialProxyServer, ProxyServerSubscriptionFormat, getBuiltinSmartProfiles, ProxyRule, ProxyServerSubscription,
  ProxyRulesSubscription,
  SmartProfileTypeBuiltinIds
} from '../core/definitions';
import { api, environment } from '../lib/environment';
import { ProxyImporter } from '../lib/ProxyImporter';
import { RuleImporter } from '../lib/RuleImporter';
import { SettingsOperation } from '../core/SettingsOperation';
import { SubscriptionUpdater } from '../core/SubscriptionUpdater';
import { ProxyEngine } from '../core/ProxyEngine';
import { Utils } from '../lib/Utils';
import { Settings } from '../core/Settings';

// NOTE: explicit .ts extension: an untracked src/core/ProxyEngineChrome.js scratch file would otherwise shadow the module in jest.
// eslint-disable-next-line @typescript-eslint/no-require-imports
declare const require: any;
const { ProxyEngineChrome } = require('../core/ProxyEngineChrome.ts');

describe('Utils.isValidProxyHost', () => {
  const valid = ['proxy.example.com', '10.0.0.1', '::1', '[::1]', 'fe80::1', 'bücher.de', 'my_proxy.lan', 'localhost', 'PROXY.Example.COM'];
  const invalid: any[] = ['', null, undefined, 'a b', 'a\nb', 'a\tb', ' host', 'host ', 'host:80', 'host:', 'host/x', 'host?x', 'host#x', 'user@host', 'a\\b', 'a;DIRECT;b', 'host;'];

  it.each(valid)('accepts %p', (host) => {
    expect(Utils.isValidProxyHost(host)).toBe(true);
  });

  it.each(invalid)('rejects %p', (host) => {
    expect(Utils.isValidProxyHost(host)).toBe(false);
  });
});

describe('Utils.escapeHtmlSpecialChars', () => {
  it('escapes special characters', () => {
    expect(Utils.escapeHtmlSpecialChars(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
  it('returns empty string for null/undefined', () => {
    expect(Utils.escapeHtmlSpecialChars(null as any)).toBe('');
    expect(Utils.escapeHtmlSpecialChars(undefined as any)).toBe('');
  });
  it('stringifies numbers', () => {
    expect(Utils.escapeHtmlSpecialChars(42 as any)).toBe('42');
    expect(Utils.escapeHtmlSpecialChars(0 as any)).toBe('0');
  });
});

describe('Chrome PAC generation injection safety', () => {
  const hosts = ['a"b', 'a\nb', '"+alert(1)+"', '";throw 1;//'];
  const port = 8080;
  let originalActive: any;

  beforeEach(() => { originalActive = Settings.active; });
  afterEach(() => { Settings.active = originalActive; });

  function setup(host: string) {
    const server = new ProxyServer();
    server.host = host;
    server.port = port;
    server.protocol = 'HTTP' as any;

    const rule = new CompiledProxyRule();
    rule.compiledRuleType = CompiledProxyRuleType.SearchDomainSubdomain;
    rule.search = 'example.com';
    rule.proxy = server;

    Settings.active = {
      currentProxyServer: server,
      activeProfile: {
        profileType: SmartProfileType.SmartRules,
        compiledRules: {
          WhitelistRules: [],
          Rules: [rule],
          WhitelistSubscriptionRules: [],
          SubscriptionRules: []
        }
      }
    } as any;
  }

  it.each(hosts)('host %p yields a safe, compilable PAC script', (host) => {
    setup(host);
    const pac: string = (ProxyEngineChrome as any).generateChromePacScript();
    expect(() => new Function(pac)).not.toThrow();

    const alertMock = jest.fn();
    const result = new Function('alert', pac + '; return { currentProxyServer, compiledRules };')(alertMock);
    const expected = `PROXY ${host}:${port}`;
    expect(alertMock).not.toHaveBeenCalled();
    expect(result.currentProxyServer).toBe(expected);
    expect(result.compiledRules.Rules[0].proxy).toBe(expected);
  });

  it('FindProxyForURL returns only the escaped proxy for a hostile host', () => {
    setup('"+alert(1)+"');
    const pac: string = (ProxyEngineChrome as any).generateChromePacScript();
    const alertMock = jest.fn();
    const find = new Function('alert', pac + '; return FindProxyForURL;')(alertMock);

    expect(find('https://example.com/', 'example.com')).toBe(`PROXY "+alert(1)+":${port}`);
    // no rule is matched, the browser decides
    expect(find('https://other.test/', 'other.test')).toBe('');
    expect(alertMock).not.toHaveBeenCalled();
  });
});

describe('Chrome PAC Smart Rules whitelist', () => {
  let originalActive: any;

  beforeEach(() => { originalActive = Settings.active; });
  afterEach(() => { Settings.active = originalActive; });

  it.each(['WhitelistRules', 'WhitelistSubscriptionRules'])('goes direct when %s is matched', (listName) => {
    const rule = new CompiledProxyRule();
    rule.compiledRuleType = CompiledProxyRuleType.SearchDomainSubdomain;
    rule.search = 'example.com';

    Settings.active = {
      currentProxyServer: null,
      activeProfile: {
        profileType: SmartProfileType.SmartRules,
        compiledRules: { WhitelistRules: [], Rules: [], WhitelistSubscriptionRules: [], SubscriptionRules: [], [listName]: [rule] }
      }
    } as any;
    const pac: string = (ProxyEngineChrome as any).generateChromePacScript();
    const find = new Function('alert', pac + '; return FindProxyForURL;')(jest.fn());

    expect(find('https://example.com/', 'example.com')).toBe('DIRECT');
  });
});

function server(id: string, name: string, host: string, port: any = 8080): any {
  return { id, name, host, port, protocol: 'HTTP' };
}

describe('Backup restore validation', () => {
  let originalCurrent: any;

  beforeEach(() => {
    originalCurrent = Settings.current;
    environment.extensionVersion = '2.4.0';
    const current = new SettingsConfig();
    Settings.setDefaultSettings(current);
    current.proxyServers = [server('current-1', 'Server 1', 'current.test')];
    Settings.current = current;
  });
  afterEach(() => { Settings.current = originalCurrent; });

  function rule(values: any): any {
    return { ruleType: ProxyRuleType.DomainSubdomain, hostName: 'example.com', ruleSearch: 'example.com', enabled: true, ...values };
  }

  function restore(values: any, rules: any[] = []): SettingsConfig {
    const proxyProfiles: any[] = JSON.parse(JSON.stringify(getBuiltinSmartProfiles()));
    proxyProfiles.find(p => p.profileType == SmartProfileType.SmartRules).proxyRules = rules;

    const result = (SettingsOperation as any).restoreBackupFromFile(JSON.stringify({ version: '2.4.0', proxyProfiles, ...values }));
    expect(result.success).toBe(true);
    return result.config;
  }

  function restoredRule(config: SettingsConfig) {
    const rules = config.proxyProfiles.find(p => p.profileType == SmartProfileType.SmartRules).proxyRules;
    expect(rules).toHaveLength(1);
    return rules[0];
  }

  it('drops servers and subscription proxies with an invalid host', () => {
    const config = restore({
      proxyServers: [server('bad', 'Bad', 'a;DIRECT;b'), server('good', 'Good', 'good.test')],
      proxyServerSubscriptions: [{
        name: 'sub', url: 'https://sub.test/', proxies: [server('sub-bad', 'sub-bad', 'a"b;'), server('sub-good', 'sub-good', 'sub.test')]
      }]
    });

    expect(config.proxyServers.map(s => s.id)).toEqual(['good']);
    expect(config.proxyServerSubscriptions[0].proxies.map(s => s.id)).toEqual(['sub-good']);
  });

  it.each([
    ['host', server('s1', 'Server 1', 'evil.test;DIRECT')],
    ['port', server('s1', 'Server 1', 'evil.test', '8080; DIRECT')]
  ])('replaces a rule proxy with a hostile %s by the validated server', (_name, proxy) => {
    const config = restore({ proxyServers: [server('s1', 'Server 1', 'good.test')] }, [rule({ proxyServerId: 's1', proxy })]);

    expect(restoredRule(config).proxy).toBe(config.proxyServers[0]);
    expect(restoredRule(config).proxy.host).toBe('good.test');
    expect(restoredRule(config).proxy.port).toBe(8080);
  });

  it('clears a rule proxy which has no restored server', () => {
    const config = restore({ proxyServers: [server('s2', 'Server 2', 'good.test')] },
      [rule({ proxyServerId: 's1', proxy: server('s1', 'Server 1', 'evil.test;DIRECT') })]);

    expect(restoredRule(config).proxy).toBeNull();
    expect(restoredRule(config).proxyServerId).toBeNull();
  });

  it('resolves a rule proxy when its name is not in the current servers', () => {
    const config = restore({ proxyServers: [server('s9', 'New server', 'new.test')] },
      [rule({ proxyServerId: 's9', proxy: server('s9', 'New server', 'new.test') })]);

    expect(restoredRule(config).proxy).toBe(config.proxyServers[0]);
  });

  describe.each([
    ['fresh', []],
    ['having the same server name', [server('current-1', 'Server 1', 'current.test')]]
  ])('old backup without proxyServerId, current settings %s', (_name, currentServers) => {
    const proxy = server('s1', 'Server 1', 'evil.test;DIRECT');

    beforeEach(() => { Settings.current.proxyServers = currentServers; });

    it.each([
      ['id', 's1', 'Renamed'],
      ['name', 'other-id', 'Server 1']
    ])('resolves the rule by the proxy %s', (_by, id, restoredName) => {
      const config = restore({ proxyServers: [server('s0', 'Server 0', 'zero.test'), server(id, restoredName, 'good.test')] }, [rule({ proxy })]);

      expect(restoredRule(config).proxy.host).toBe('good.test');
      expect(restoredRule(config).proxyServerId).toBe(id);
    });

    it('resolves the rule when the servers have no id', () => {
      const config = restore({ proxyServers: [server(undefined, 'Server 1', 'good.test')] }, [rule({ proxy: { ...proxy, id: undefined } })]);

      expect(restoredRule(config).proxy).toBe(config.proxyServers[0]);
    });

    it('resolves the top level rules of the oldest format', () => {
      const config = restore({ proxyProfiles: undefined, proxyServers: [server('s1', 'Server 1', 'good.test')], proxyRules: [rule({ proxy })] });

      expect(restoredRule(config).proxy).toBe(config.proxyServers[0]);
    });
  });

  it.each([ProxyRuleSpecialProxyServer.DefaultGeneral, ProxyRuleSpecialProxyServer.ProfileProxy])('keeps the special proxy id %s of a rule', (proxyServerId) => {
    const config = restore({ proxyServers: [server('s1', 'Server 1', 'good.test')] }, [rule({ proxyServerId })]);
    expect(restoredRule(config).proxyServerId).toBe(proxyServerId);
    expect(restoredRule(config).proxy).toBeNull();

    // the same function is used after saving the servers
    Settings.current = config;
    SettingsOperation.updateSmartProfilesRulesProxyServer();
    expect(restoredRule(config).proxyServerId).toBe(proxyServerId);
  });

  it('selects the first server when the default one is dropped', () => {
    const config = restore({
      defaultProxyServerId: 'bad',
      proxyServers: [server('bad', 'Bad', 'a;DIRECT;b'), server('good', 'Good', 'good.test')]
    });
    expect(config.defaultProxyServerId).toBe('good');
  });

  it('keeps a valid default server', () => {
    const config = restore({
      defaultProxyServerId: 'sub-good',
      proxyServers: [server('good', 'Good', 'good.test')],
      proxyServerSubscriptions: [{ name: 'sub', url: 'https://sub.test/', proxies: [server('sub-good', 'sub-good', 'sub.test')] }]
    });
    expect(config.defaultProxyServerId).toBe('sub-good');
  });

  it('restores the active proxy of a backup older than 1.0, which has no server ids', () => {
    const config = restore({
      version: '0.9.9', proxyProfiles: undefined, proxyMode: 2,
      proxyServers: [server(undefined, 'A', 'a.test'), server(undefined, 'B', 'b.test')],
      activeProxyServer: server(undefined, 'B', 'b.test')
    });

    expect(config.proxyServers.map(s => s.host)).toEqual(['a.test', 'b.test']);
    expect(config.defaultProxyServerId).toBe(config.proxyServers[1].id);
  });

  it('trims the hosts instead of dropping the servers', () => {
    const config = restore({
      proxyServers: [server('s1', 'Server 1', ' a.test ')],
      proxyServerSubscriptions: [{ name: 'sub', url: 'https://sub.test/', proxies: [server('p1', 'p1', 'b.test ')] }]
    });

    expect(config.proxyServers.map(s => s.host)).toEqual(['a.test']);
    expect(config.proxyServerSubscriptions[0].proxies.map(s => s.host)).toEqual(['b.test']);
  });

  it('does not keep the previous default server when the backup has none', () => {
    Settings.current.defaultProxyServerId = 'current-1';
    const config = restore({
      proxyServers: [server('good', 'Good', 'good.test')],
      proxyServerSubscriptions: [{ name: 'sub', url: 'https://sub.test/', enabled: true, proxies: [] }]
    });
    expect(config.defaultProxyServerId).toBe('good');
  });

  it('keeps the current default server when the backup has only the options', () => {
    Settings.current.proxyServers = [server('current-0', 'Server 0', 'zero.test'), server('current-1', 'Server 1', 'current.test')];
    Settings.current.defaultProxyServerId = 'current-1';

    expect(restore({ options: {} }).defaultProxyServerId).toBe('current-1');
  });

  it('matches the ids even if their types are different', () => {
    const config = restore({
      defaultProxyServerId: '5',
      proxyServers: [server('1', 'One', 'one.test'), server(5 as any, 'Five', 'five.test')]
    }, [rule({ proxyServerId: '5' })]);

    expect(config.defaultProxyServerId).toBe('5');
    expect(restoredRule(config).proxy.host).toBe('five.test');
  });

  it('does not match a missing id with a server which has no id', () => {
    const servers = [server(undefined, 'No id', 'a.test')];

    expect(SettingsOperation.findProxyServerByIdFromList(null, servers, [])).toBeNull();
    Settings.current.proxyServers = servers;
    expect(SettingsOperation.findProxyServerById(null)).toBeNull();
  });

  it('keeps the incognito profile', () => {
    Settings.current.options.activeIncognitoProfileId = SmartProfileTypeBuiltinIds.SmartRules;
    const backup = JSON.stringify(SettingsOperation.getBackupOfSettings(Settings.current));
    Settings.current.options.activeIncognitoProfileId = undefined;

    const result = (SettingsOperation as any).restoreBackupFromFile(backup);
    expect(result.config.options.activeIncognitoProfileId).toBe(SmartProfileTypeBuiltinIds.SmartRules);
  });

  it('keeps the current servers when the backup has no servers section', () => {
    const config = restore({});
    expect(config.proxyServers.map(s => s.id)).toEqual(['current-1']);
  });

  it('does not wait for a subscription when the default server itself is rejected', () => {
    const config = restore({
      defaultProxyServerId: 'bad',
      proxyServers: [server('bad', 'Bad', 'a;DIRECT;b'), server('good', 'Good', 'good.test')],
      proxyServerSubscriptions: [{ name: 'sub', url: 'https://sub.test/', enabled: true, proxies: [] }]
    });
    expect(config.defaultProxyServerId).toBe('good');
  });

  describe('real backup with subscription proxies', () => {
    const spies: jest.SpyInstance[] = [];
    let activeWhenApplied: any;
    let originalActive: any;
    let reloadServers: jest.SpyInstance;
    let reloadRules: jest.SpyInstance;
    let serverTimers: jest.SpyInstance;
    let rulesTimers: jest.SpyInstance;

    beforeEach(() => {
      originalActive = Settings.active;
      Settings.active = null;
      activeWhenApplied = undefined;
      reloadServers = jest.spyOn(SubscriptionUpdater, 'reloadEmptyServerSubscriptions').mockResolvedValue(undefined);
      reloadRules = jest.spyOn(SubscriptionUpdater, 'reloadEmptyRulesSubscriptions').mockResolvedValue(undefined);
      serverTimers = jest.spyOn(SubscriptionUpdater, 'setServerSubscriptionsRefreshTimers').mockImplementation(() => { });
      rulesTimers = jest.spyOn(SubscriptionUpdater, 'setRulesSubscriptionsRefreshTimers').mockImplementation(() => { });
      spies.push(reloadServers, reloadRules, serverTimers, rulesTimers,
        jest.spyOn(SettingsOperation, 'saveAllSync').mockImplementation(() => { }),
        jest.spyOn(ProxyEngine, 'updateBrowsersProxyConfig').mockImplementation(() => { activeWhenApplied = Settings.active?.activeProfile?.profileType; }));
    });
    afterEach(() => {
      spies.splice(0).forEach(s => s.mockRestore());
      Settings.active = originalActive;
    });

    function createBackup(manualServers: any[]): string {
      const config = Settings.current;
      const subscription = new ProxyServerSubscription();
      subscription.CopyFrom({ name: 'sub', url: 'https://sub.test/', enabled: true, proxies: [server('subp', 'subp', 'subp.test')] });
      config.proxyServers = manualServers;
      config.proxyServerSubscriptions = [subscription];
      config.defaultProxyServerId = 'subp';

      const profile = config.proxyProfiles.find(p => p.profileType == SmartProfileType.SmartRules);
      const newRule = new ProxyRule();
      newRule.CopyFrom(rule({ proxyServerId: 'subp' }));
      profile.proxyRules = [newRule];
      config.activeProfileId = profile.profileId;

      return JSON.stringify(SettingsOperation.getBackupOfSettings(config));
    }

    it.each([
      ['no manual server', []],
      ['a manual server', [server('s1', 'Server 1', 'one.test')]]
    ])('keeps the selected proxies until the subscription is loaded, with %s', (_name, manualServers) => {
      const backup = createBackup(manualServers);
      expect(JSON.parse(backup).proxyServerSubscriptions[0].proxies).toEqual([]);

      expect(SettingsOperation.restoreBackup(backup).success).toBe(true);
      const config = Settings.current;
      expect(config.defaultProxyServerId).toBe('subp');
      expect(restoredRule(config).proxyServerId).toBe('subp');
      expect(restoredRule(config).proxy).toBeNull();
      expect(reloadServers).toHaveBeenCalledTimes(1);
      expect(reloadRules).toHaveBeenCalledTimes(1);
      expect(serverTimers).toHaveBeenCalledTimes(1);
      expect(rulesTimers).toHaveBeenCalledTimes(1);

      // subscription is loaded
      config.proxyServerSubscriptions[0].proxies = [server('subp', 'subp', 'subp.test')];
      Settings.updateActiveSettings();
      expect(Settings.active.currentProxyServer.host).toBe('subp.test');
      SettingsOperation.updateSmartProfilesRulesProxyServer();
      expect(restoredRule(config).proxy.host).toBe('subp.test');
    });

    it('applies the restored settings to the browser, not the previous ones', () => {
      const backup = createBackup([]);
      Settings.current.activeProfileId = SmartProfileTypeBuiltinIds.Direct;
      Settings.updateActiveSettings();

      SettingsOperation.restoreBackup(backup);
      expect(activeWhenApplied).toBe(SmartProfileType.SmartRules);

      SettingsOperation.factoryReset();
      expect(activeWhenApplied).toBe(SmartProfileType.Direct);
    });
  });
});

describe('Rules subscription refresh timer', () => {
  let originalCurrent: any;
  let readSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    originalCurrent = Settings.current;
    environment.extensionVersion = '2.4.0';
    readSpy = jest.spyOn(RuleImporter, 'readFromServerAndImport').mockImplementation((() => { }) as any);
  });
  afterEach(() => {
    // removes the timers
    Settings.current = createConfig(null);
    SubscriptionUpdater.setRulesSubscriptionsRefreshTimers();

    readSpy.mockRestore();
    Settings.current = originalCurrent;
    jest.useRealTimers();
  });

  function createConfig(lastTryIsoDate: string, withSubscription = false): SettingsConfig {
    const config = new SettingsConfig();
    Settings.setDefaultSettings(config);
    if (withSubscription) {
      const subscription = new ProxyRulesSubscription();
      Object.assign(subscription, { id: 'rules-1', name: 'rules', url: 'https://rules.test/', enabled: true, refreshRate: 10, stats: { lastTryIsoDate } });
      config.proxyProfiles[0].rulesSubscriptions = [subscription];
    }
    return config;
  }

  it.each([
    ['without a previous try', () => null as string],
    ['with a previous try', () => new Date(Date.now() - 4 * 60 * 1000).toISOString()]
  ])('updates the subscription of the replaced settings, %s', (_name, lastTry) => {
    Settings.current = createConfig(lastTry(), true);
    SubscriptionUpdater.setRulesSubscriptionsRefreshTimers();

    // same subscription, but another object. Like after restoring a backup
    Settings.current = createConfig(lastTry(), true);
    SubscriptionUpdater.setRulesSubscriptionsRefreshTimers();
    jest.advanceTimersByTime(21 * 60 * 1000);

    expect(readSpy).toHaveBeenCalledTimes(2);
    for (const call of readSpy.mock.calls)
      expect(call[0]).toBe(Settings.current.proxyProfiles[0].rulesSubscriptions[0]);
  });

  it('does not read a removed subscription', () => {
    Settings.current = createConfig(null, true);
    SubscriptionUpdater.setRulesSubscriptionsRefreshTimers();
    Settings.current = createConfig(null);
    jest.advanceTimersByTime(11 * 60 * 1000);

    expect(readSpy).not.toHaveBeenCalled();
  });
});

describe('Proxy server subscriptions with the default options', () => {
  // no default protocol and plain text format
  const subscription = { name: 'sub', url: 'https://sub.test/', enabled: true, proxyProtocol: '', format: ProxyServerSubscriptionFormat.PlainText, proxies: [] as any[] };
  let originalCurrent: any;

  function createConfig(subscriptions: any[]): SettingsConfig {
    const config = new SettingsConfig();
    Settings.setDefaultSettings(config);
    config.proxyServerSubscriptions = subscriptions;
    return config;
  }

  beforeEach(() => {
    originalCurrent = Settings.current;
    environment.extensionVersion = '2.4.0';
  });
  afterEach(() => { Settings.current = originalCurrent; });

  it('validates the required fields only', () => {
    const isValid = (values: any) => {
      const item = new ProxyServerSubscription();
      item.CopyFrom({ ...subscription, ...values });
      return item.isValid();
    };
    expect(isValid({})).toBe(true);
    expect(isValid({ proxyProtocol: 'SOCKS5', format: ProxyServerSubscriptionFormat.Json })).toBe(true);
    expect(isValid({ name: '' })).toBe(false);
    expect(isValid({ url: '' })).toBe(false);
  });

  it('are kept when the backup has no subscriptions section', () => {
    Settings.current = createConfig([subscription]);
    const result = (SettingsOperation as any).restoreBackupFromFile(JSON.stringify({ version: '2.4.0' }));

    expect(result.success).toBe(true);
    expect(result.config.proxyServerSubscriptions.map((s: any) => s.name)).toEqual(['sub']);
  });

  it('are kept when the sync is enabled while there is already synced data', () => {
    const merged = SettingsOperation.mergeSettingsForInitialSync(createConfig([]), createConfig([subscription]));

    expect(merged.proxyServerSubscriptions.map(s => s.name)).toEqual(['sub']);
  });
});

describe('Proxy import validation', () => {
  let originalCurrent: any;
  let messageSpy: jest.SpyInstance;

  beforeEach(() => {
    originalCurrent = Settings.current;
    Settings.current = new SettingsConfig();
    messageSpy = jest.spyOn(api.i18n, 'getMessage').mockImplementation(() => '{0}/{1}');
  });
  afterEach(() => {
    messageSpy.mockRestore();
    Settings.current = originalCurrent;
  });

  function importJson(list: any[], append: boolean): any {
    const success = jest.fn();
    ProxyImporter.importText(JSON.stringify(list), null, append, [], success, undefined, { format: ProxyServerSubscriptionFormat.Json } as any);
    expect(success).toHaveBeenCalledTimes(1);
    return success.mock.calls[0][0];
  }

  it.each([true, false])('rejects invalid hosts and counts them in the total, append=%p', (append) => {
    const result = importJson([{ ip: '1.2.3.4', port: 80 }, { ip: 'a";alert(1);//', port: 80 }, { ip: 'a;DIRECT;b', port: 80 }, { port: 80 }], append);

    expect(result.result.map((p: ProxyServer) => p.host)).toEqual(['1.2.3.4']);
    // the entry without any host is already dropped by the parser
    expect(result.message).toBe('1/3');
  });

  it('trims the host but keeps the name and the id', () => {
    const [proxy] = importJson([{ ip: '1.2.3.4 ', port: 80 }], false).result;

    expect(proxy.host).toBe('1.2.3.4');
    expect(proxy.id).toBe('1.2.3.4 :80');
    expect(proxy.name).toBe('1.2.3.4 :80');
  });
});
