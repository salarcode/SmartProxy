import {
  CompiledProxyRuleType, ExternalRulesFormat, ImportedProxyRule, ProxyRule, ProxyRulesSubscription, ProxyServer,
  ProxyServerSubscription, RulesSubscriptionListType, SettingsConfig, SmartProfileType, getBuiltinSmartProfiles
} from '../core/definitions';
import { ProfileOperations } from '../core/ProfileOperations';
import { ProxyEngine } from '../core/ProxyEngine';
import { Settings } from '../core/Settings';
import { SettingsOperation } from '../core/SettingsOperation';
import { SubscriptionUpdater } from '../core/SubscriptionUpdater';
import { CountryCode } from '../lib/CountryCode';
import { api, environment } from '../lib/environment';
import { PolyFill } from '../lib/PolyFill';
import { ProxyImporter } from '../lib/ProxyImporter';
import { RuleImporter } from '../lib/RuleImporter';
import { Utils } from '../lib/Utils';

const updater = SubscriptionUpdater as any;
const MINUTE = 60 * 1000;
const originalFetch = (globalThis as any).fetch;

let saveLocal: jest.SpyInstance;

beforeEach(() => {
  environment.extensionVersion = '2.5';
  jest.spyOn(api.i18n, 'getMessage').mockImplementation((key: any) => key);
  jest.spyOn(console, 'log').mockImplementation(() => { });
  jest.spyOn(console, 'warn').mockImplementation(() => { });
  jest.spyOn(ProxyEngine, 'updateBrowsersProxyConfig').mockImplementation(() => { });
  jest.spyOn(PolyFill, 'storageLocalRemove').mockImplementation(() => { });
  saveLocal = jest.spyOn(PolyFill, 'storageLocalSet').mockImplementation(() => { });
});
afterEach(() => {
  jest.restoreAllMocks();
  (globalThis as any).fetch = originalFetch;
});

function importedRule(search: string): ImportedProxyRule {
  return Object.assign(new ImportedProxyRule(), { name: search, search, importedRuleType: CompiledProxyRuleType.SearchDomainSubdomain });
}

function rulesSubscription(values: any = {}): ProxyRulesSubscription {
  return Object.assign(new ProxyRulesSubscription(), {
    id: 'rules-1', name: 'rules', url: 'https://rules.test/', enabled: true, format: ExternalRulesFormat.AutoProxy,
    proxyRules: [importedRule('old.test')], whitelistRules: []
  }, values);
}

function serverSubscription(values: any = {}): ProxyServerSubscription {
  return Object.assign(new ProxyServerSubscription(), { name: 'servers', url: 'https://servers.test/', enabled: true, proxies: [] }, values);
}

function smartProfile(settings: SettingsConfig) {
  return settings.proxyProfiles.find(p => p.profileType == SmartProfileType.SmartRules);
}

function createSettings(rules: ProxyRulesSubscription[] = [], servers: ProxyServerSubscription[] = []): SettingsConfig {
  const settings = new SettingsConfig();
  Settings.setDefaultSettings(settings);
  settings.proxyProfiles = getBuiltinSmartProfiles();
  smartProfile(settings).rulesSubscriptions = rules;
  settings.proxyServerSubscriptions = servers;
  settings.activeProfileId = smartProfile(settings).profileId;
  return settings;
}

const currentSubscription = () => smartProfile(Settings.current).rulesSubscriptions[0];

describe('RuleImporter.readFromServerAndImport', () => {
  const list = '[AutoProxy 0.2.9]\n||new.test\n';

  it.each([
    ['a rules list', 200, list, null],
    ['an error status', 404, list, 'HTTP 404 Reason'],
    ['a HTML page', 200, '<!DOCTYPE html>\n<html></html>', 'HTML'],
    ['a HTML page without doctype', 200, '\uFEFF\r\n <HTML lang="en">', 'HTML']
  ])('handles %s', async (_name, status, body, error) => {
    (globalThis as any).fetch = jest.fn().mockResolvedValue({ ok: status == 200, status, statusText: 'Reason', text: () => Promise.resolve(body) });

    // the list format accepts any text
    const outcome: any = await new Promise(resolve => RuleImporter.readFromServerAndImport(
      rulesSubscription(), (result: any) => resolve({ result }), (failure: any) => resolve({ failure })));

    if (error)
      expect(outcome.failure?.message).toContain(error);
    else
      expect(outcome.result.rules.blackList).toHaveLength(1);
  });
});

describe('Subscriptions refresh timers', () => {
  let readSpies: { [type: string]: jest.SpyInstance };

  beforeEach(() => {
    jest.useFakeTimers();
    readSpies = {
      rules: jest.spyOn(RuleImporter, 'readFromServerAndImport').mockImplementation(() => { }),
      servers: jest.spyOn(ProxyImporter, 'readFromServer').mockImplementation((() => { }) as any)
    };
  });
  afterEach(() => {
    start('rules', null);
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  function start(type: string, values: any) {
    Settings.current = createSettings(
      values && type == 'rules' ? [rulesSubscription(values)] : [],
      values && type == 'servers' ? [serverSubscription(values)] : []);
    SubscriptionUpdater.setRulesSubscriptionsRefreshTimers();
    SubscriptionUpdater.setServerSubscriptionsRefreshTimers();
  }

  const triedBefore = (minutes: number) => ({ lastTryIsoDate: new Date(Date.now() - minutes * MINUTE).toISOString() });

  describe.each(['rules', 'servers'])('%s', (type) => {
    it.each([
      ['overdue', () => triedBefore(60), 1000],
      ['due in 4 minutes', () => triedBefore(6), 4 * MINUTE],
      ['never tried', () => null, 10 * MINUTE],
      ['tried in the future because of a clock change', () => triedBefore(-600), 10 * MINUTE]
    ])('reads after the expected delay and then every interval, when it is %s', (_name, stats, delay) => {
      start(type, { refreshRate: 10, stats: stats() });

      jest.advanceTimersByTime(delay - 1);
      expect(readSpies[type]).toHaveBeenCalledTimes(0);
      jest.advanceTimersByTime(1);
      expect(readSpies[type]).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(10 * MINUTE);
      expect(readSpies[type]).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['never tried', () => null],
      ['just tried', () => triedBefore(0)]
    ])('never passes a delay which browsers can not handle, when it is %s', (_name, stats) => {
      const delays = [jest.spyOn(globalThis, 'setTimeout'), jest.spyOn(globalThis, 'setInterval')];
      start(type, { refreshRate: 60 * 24 * 365, stats: stats() });

      expect(delays.flatMap(spy => spy.mock.calls.map((call: any[]) => call[1]))).toEqual([0x7FFFFFFF]);
    });
  });
});

describe('Rules subscription refresh', () => {
  let notify: jest.SpyInstance;
  let finish: { success: Function, fail: Function };

  beforeEach(() => {
    notify = jest.spyOn(ProxyEngine, 'notifyProxyRulesChanged').mockImplementation(() => { });
    jest.spyOn(RuleImporter, 'readFromServerAndImport').mockImplementation((_config: any, success: Function, fail: Function) => {
      finish = { success, fail };
    });
    Settings.current = createSettings([rulesSubscription()]);
    updater.readRulesSubscription(currentSubscription());
  });

  const download = (...rules: ImportedProxyRule[]) => finish.success({ success: true, rules: { blackList: rules, whiteList: [] } });

  it('updates the subscription of the settings which are replaced while downloading', () => {
    Settings.current = createSettings([rulesSubscription()]);
    download(importedRule('new.test'));

    expect(currentSubscription().proxyRules.map(r => r.search)).toEqual(['new.test']);
    expect(currentSubscription().stats.lastStatus).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['is removed', []],
    ['uses another url', [rulesSubscription({ url: 'https://other.test/' })]]
  ])('ignores the result when the subscription %s while downloading', (_name, subscriptions) => {
    Settings.current = createSettings(subscriptions);
    download(importedRule('new.test'));
    finish.fail(new Error('failed'));

    expect(saveLocal).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    for (const subscription of subscriptions)
      expect(subscription.proxyRules.map((r: any) => r.search)).toEqual(['old.test']);
  });
});

describe('Server subscription refresh', () => {
  let finish: { success: Function, fail: Function };

  beforeEach(() => {
    jest.spyOn(ProxyEngine, 'notifyProxyRulesChanged').mockImplementation(() => { });
    jest.spyOn(SubscriptionUpdater, 'updateProxyServersCountryCode').mockResolvedValue(false);
    jest.spyOn(ProxyImporter, 'readFromServer').mockImplementation(((_config: any, success: Function, fail: Function) => {
      finish = { success, fail };
    }) as any);
    Settings.current = createSettings([], [serverSubscription()]);
    updater.readServerSubscription('servers');
  });

  const proxy = Object.assign(new ProxyServer(), { id: 'new', host: 'new.test' });
  const download = () => finish.success({ success: true, result: [proxy] });

  it('updates the subscription of the settings which are replaced while downloading', () => {
    Settings.current = createSettings([], [serverSubscription()]);
    download();

    const [subscription] = Settings.current.proxyServerSubscriptions;
    expect(subscription.proxies).toEqual([proxy]);
    expect(subscription.stats.lastStatus).toBe(true);
    expect(saveLocal).toHaveBeenCalledTimes(1);

    Settings.current = createSettings([], [serverSubscription()]);
    finish.fail(new Error('failed'));
    expect(Settings.current.proxyServerSubscriptions[0].stats.lastStatus).toBe(false);
  });

  it.each([
    ['is removed', []],
    ['uses another url', [serverSubscription({ url: 'https://other.test/' })]]
  ])('ignores the result when the subscription %s while downloading', (_name, subscriptions) => {
    Settings.current = createSettings([], subscriptions);
    download();
    finish.fail(new Error('failed'));

    expect(saveLocal).not.toHaveBeenCalled();
    for (const subscription of subscriptions)
      expect(subscription.proxies).toEqual([]);
  });
});

describe('Failed subscription refresh', () => {
  const failures: [string, (success: Function, fail: Function) => void][] = [
    ['an error', (_success, fail) => fail(new Error('failed'))],
    ['an unsuccessful result', (success) => success({ success: false })]
  ];

  it.each(failures)('saves the stats of both types after %s', (_name, respond) => {
    jest.spyOn(RuleImporter, 'readFromServerAndImport').mockImplementation((_config: any, success: Function, fail: Function) => respond(success, fail));
    jest.spyOn(ProxyImporter, 'readFromServer').mockImplementation(((_config: any, success: Function, fail: Function) => respond(success, fail)) as any);
    Settings.current = createSettings([rulesSubscription()], [serverSubscription()]);

    updater.readRulesSubscription(currentSubscription());
    expect(saveLocal).toHaveBeenCalledTimes(1);
    updater.readServerSubscription('servers');
    expect(saveLocal).toHaveBeenCalledTimes(2);

    for (const subscription of [currentSubscription(), Settings.current.proxyServerSubscriptions[0]]) {
      expect(subscription.stats.lastStatus).toBe(false);
      expect(subscription.stats.lastTryIsoDate).toBeTruthy();
    }
  });
});

describe('Compiled subscription rules', () => {
  it.each([
    [RulesSubscriptionListType.Normal, 'black.test', 'white.test'],
    [RulesSubscriptionListType.Reversed, 'white.test', 'black.test']
  ])('have the whitelist flag of the list they are in, rulesListType=%p', (rulesListType, proxied, whitelisted) => {
    const profile = smartProfile(createSettings([
      rulesSubscription({ rulesListType, proxyRules: [importedRule('black.test')], whitelistRules: [importedRule('white.test')] })
    ]));
    const { SubscriptionRules, WhitelistSubscriptionRules } = ProfileOperations.compileSmartProfile(profile).compiledRules;

    expect(SubscriptionRules.map(r => [...r.domainList, !!r.whiteList])).toEqual([[proxied, false]]);
    expect(WhitelistSubscriptionRules.map(r => [...r.domainList, !!r.whiteList])).toEqual([[whitelisted, true]]);
  });
});

describe('Settings saves', () => {
  it.each([
    // saveToSyncServer, syncAutoDisabled, is the error cleared
    [true, false, true],
    [true, true, false],
    [false, false, false]
  ])('saveAllSync writes once when the sync is off, saveToSyncServer=%p syncAutoDisabled=%p', (saveToSyncServer, syncAutoDisabled, cleared) => {
    Settings.current = Object.assign(createSettings(), { syncLastError: 'error', syncErrorCount: 3, syncAutoDisabled });
    const saved: any[] = [];
    saveLocal.mockImplementation((data: any) => { saved.push({ ...data }); });

    SettingsOperation.saveAllSync(saveToSyncServer);

    expect(saved).toHaveLength(1);
    expect(saved[0].syncLastError).toBe(cleared ? null : 'error');
    expect(saved[0].syncErrorCount).toBe(cleared ? 0 : 3);
  });

  it.each([
    ['no error', {}, 1],
    ['an error', { syncLastError: 'error' }, 2],
    ['a counted error', { syncErrorCount: 1 }, 2],
    ['a disabled sync', { syncAutoDisabled: true }, 2]
  ])('a successful sync saves the local settings again only to clear the error: %s', (_name, values, saves) => {
    Settings.current = Object.assign(createSettings(), values);
    Settings.current.options.syncSettings = true;
    jest.spyOn(SettingsOperation as any, 'saveToBrowserSyncStorage').mockImplementation((...args: any[]) => args[1]());

    SettingsOperation.saveAllSync();

    expect(saveLocal).toHaveBeenCalledTimes(saves);
    expect(Settings.current).toMatchObject({ syncLastError: null, syncErrorCount: 0, syncAutoDisabled: false });
  });

  it.each([
    ['empty', () => ({}), false],
    ['another data', () => ({ error: 'maintenance' }), false],
    ['settings', () => createSettings(), true]
  ])('the WebDAV restore only accepts a settings data: %s', async (_name, answer, success) => {
    Settings.current = createSettings([rulesSubscription()]);
    jest.spyOn(SettingsOperation, 'readFromWebDavServer').mockImplementation(((_url: any, _file: any, _user: any, _password: any, onSuccess: Function) =>
      onSuccess(answer())) as any);

    const result = await SettingsOperation.handleWebDavRestoreNow('https://dav.test/', 'file', 'user', 'password');

    expect(result.success).toBe(success);
    expect(!!result.message).toBe(!success);
    expect(saveLocal).toHaveBeenCalledTimes(success ? 1 : 0);
    expect(smartProfile(Settings.current).rulesSubscriptions).toHaveLength(success ? 0 : 1);
  });

  it.each([
    ['is the same', {}, 0],
    ['uses another url on this device', { url: 'https://old.test/' }, 1],
    ['is not on this device', null, 1]
  ])('the WebDAV restore downloads the empty subscriptions, when the subscription %s', async (_name, local, downloads) => {
    const restored = createSettings([rulesSubscription({ proxyRules: [] })], [serverSubscription()]);
    Settings.current = createSettings(local ? [rulesSubscription(local)] : [], [serverSubscription({ proxies: [new ProxyServer()], ...local })]);
    // the builtin profiles have the same id in all devices
    smartProfile(Settings.current).profileId = smartProfile(restored).profileId;
    if (!local)
      Settings.current.proxyServerSubscriptions = [];
    jest.spyOn(SettingsOperation, 'readFromWebDavServer').mockImplementation(((_url: any, _file: any, _user: any, _password: any, onSuccess: Function) =>
      onSuccess(restored)) as any);
    jest.spyOn(SubscriptionUpdater, 'updateProxyServerSubscriptionsCountryCode').mockResolvedValue();
    const readRules = jest.spyOn(RuleImporter, 'readFromServerAndImport').mockImplementation(() => { });
    const readServers = jest.spyOn(ProxyImporter, 'readFromServer').mockImplementation((() => { }) as any);

    await SettingsOperation.handleWebDavRestoreNow('https://dav.test/', 'file', 'user', 'password');

    expect(readRules).toHaveBeenCalledTimes(downloads);
    expect(readServers).toHaveBeenCalledTimes(downloads);
  });

  it('saveUpdateInfo saves only the changes', () => {
    const info = { updateIsAvailable: false, downloadPage: null as any, version: null as string, versionName: null as string, isBrowserSpecific: false };
    Settings.current = createSettings();

    const update = { ...info, updateIsAvailable: true, version: '9.0', downloadPage: 'https://old.test/' as any };
    const fixedLink = { ...update, downloadPage: 'https://new.test/' as any };

    // each one is checked twice and saved at most once, there is nothing to save for no update at first
    for (const [checked, saves] of [[info, 0], [update, 1], [fixedLink, 2], [info, 3]] as const) {
      SettingsOperation.saveUpdateInfo({ ...checked });
      SettingsOperation.saveUpdateInfo({ ...checked });
      expect(saveLocal).toHaveBeenCalledTimes(saves);
    }
    expect(Settings.current.updateInfo).toEqual(info);
  });

  it.each([
    ['known country', { host: '8.8.8.8', countryCode: 'US' }, 'US', 0],
    ['no country found', { host: '9.9.9.9' }, undefined, 0],
    ['country found', { host: '8.8.8.8' }, 'US', 1],
    ['local address', { host: '127.0.0.1' }, 'LOCAL', 1]
  ])('the country codes are saved only if changed: %s', async (_name, proxy, countryCode, saves) => {
    // the database is loaded later
    let loaded = false;
    jest.spyOn(CountryCode, 'ensureInitialized').mockImplementation(async (callback: Function) => {
      await new Promise(resolve => setTimeout(resolve, 5));
      loaded = true;
      callback?.();
    });
    jest.spyOn(CountryCode, 'getRecord').mockImplementation(((ip: string) => loaded && ip == '8.8.8.8' ? { isoCode: 'US' } : null) as any);
    const savedCodes: string[] = [];
    saveLocal.mockImplementation((data: any) => { savedCodes.push(data.proxyServerSubscriptions[0].proxies[0].countryCode); });
    const server: ProxyServer = Object.assign(new ProxyServer(), proxy);
    Settings.current = createSettings([], [serverSubscription({ proxies: [server] })]);

    await SubscriptionUpdater.updateProxyServerSubscriptionsCountryCode();
    await new Promise(resolve => setTimeout(resolve, 10));

    expect(server.countryCode).toBe(countryCode);
    expect(savedCodes).toHaveLength(saves);
    expect(savedCodes).toEqual(Array(saves).fill(countryCode));
  });

  it('the stripped settings keep everything except the content of subscriptions', () => {
    const rule = new ProxyRule();
    rule.CopyFrom({ hostName: 'user.test', ruleSearch: 'user.test', enabled: true });
    const settings = createSettings(
      [rulesSubscription(), rulesSubscription({ id: 'rules-2', proxyRules: null, whitelistRules: undefined })],
      [serverSubscription({ proxies: [new ProxyServer()] }), serverSubscription({ proxies: undefined })]);
    smartProfile(settings).proxyRules = [rule];

    const expected = JSON.parse(JSON.stringify(settings));
    Object.assign(expected, { syncLastError: '', syncErrorCount: 0, syncAutoDisabled: false });
    Object.assign(expected.options, { syncWebDavServerUrl: '', syncWebDavBackupFilename: '', syncWebDavServerUser: '', syncWebDavServerPassword: '' });
    smartProfile(expected).rulesSubscriptions.forEach(s => { s.proxyRules = []; s.whitelistRules = []; });
    expected.proxyServerSubscriptions.forEach((s: any) => { s.proxies = []; });

    const parse = jest.spyOn(JSON, 'parse');
    const stripped = SettingsOperation.getStrippedSyncableSettings(settings);

    // the content is not cloned
    expect(parse.mock.calls[0][0]).not.toContain('old.test');
    expect(stripped).toEqual(expected);
    expect(smartProfile(stripped).proxyRules[0].hostName).toBe('user.test');
    expect(currentRulesOf(settings)).toEqual(['old.test']);
  });

  const currentRulesOf = (settings: SettingsConfig) => smartProfile(settings).rulesSubscriptions[0].proxyRules.map(r => r.search);
});

describe('Settings start-up', () => {
  afterEach(() => {
    Settings.onInitializedLocally = null;
    Settings.onInitializedRemoteSync = null;
  });

  it.each([
    ['same', 'hash-1', 1],
    ['different', 'hash-2', 2]
  ])('keeps a local copy of the synced settings only if needed, %s hash', (_name, remoteHash, saves) => {
    const plain = (hash: string) => {
      const settings = createSettings([rulesSubscription()]);
      settings.options.syncSettings = true;
      settings.syncHash = hash;
      return JSON.parse(JSON.stringify(settings));
    };
    const local = plain('hash-1');
    let reads = 0;
    // the first read is the settings, the later ones are the residue cleanup
    jest.spyOn(PolyFill, 'storageLocalGet').mockImplementation((_keys: any, success: Function) => { if (!reads++) success(local); });
    jest.spyOn(PolyFill, 'storageSyncGet').mockImplementation((_keys: any, success: Function) => success({}));
    jest.spyOn(Utils, 'decodeSyncData').mockImplementation(() => plain(remoteHash));
    const stringify = jest.spyOn(JSON, 'stringify');

    Settings.initialize();

    expect(Settings.current.syncHash).toBe(remoteHash);
    expect(saveLocal).toHaveBeenCalledTimes(saves);
    // not stringified for the debug logs
    expect(stringify.mock.calls.some(call => call[0] === local)).toBe(false);
  });
});

describe('Settings start-up with sync', () => {
  const plain = (data: any) => JSON.parse(JSON.stringify(data));
  let local: any;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => { });
    jest.spyOn(ProxyEngine, 'notifyProxyRulesChanged').mockImplementation(() => { });
    jest.spyOn(PolyFill, 'storageLocalGet').mockImplementation((_keys: any, success: Function) => success(plain(local)));
    saveLocal.mockImplementation((data: any) => { local = { ...local, ...plain(data) }; });
  });
  afterEach(() => {
    Settings.onInitializedLocally = null;
    Settings.onInitializedRemoteSync = null;
    stopTimers();
    jest.useRealTimers();
  });

  function stopTimers() {
    Settings.current = createSettings();
    SubscriptionUpdater.setRulesSubscriptionsRefreshTimers();
    SubscriptionUpdater.setServerSubscriptionsRefreshTimers();
  }

  it('reads the overdue subscriptions only once when the browser is restarted', () => {
    const overdue = () => ({ refreshRate: 1440, stats: { lastTryIsoDate: new Date(Date.now() - 3 * 1440 * MINUTE).toISOString() } });
    const settings = createSettings([rulesSubscription(overdue())], [serverSubscription(overdue())]);
    settings.options.syncSettings = true;
    settings.syncHash = 'hash-1';
    local = plain(settings);
    const synced = plain(SettingsOperation.getStrippedSyncableSettings(settings));
    jest.spyOn(PolyFill, 'storageSyncGet').mockImplementation((_keys: any, success: Function) => success({}));
    jest.spyOn(Utils, 'decodeSyncData').mockImplementation(() => plain(synced));
    const readRules = jest.spyOn(RuleImporter, 'readFromServerAndImport').mockImplementation((_config: any, success: Function) =>
      success({ success: true, rules: { blackList: [importedRule('new.test')], whiteList: [] } }));
    const readServers = jest.spyOn(ProxyImporter, 'readFromServer').mockImplementation(((_config: any, success: Function) =>
      success({ success: true, result: [] })) as any);
    Settings.onInitializedLocally = Settings.onInitializedRemoteSync = () => {
      SubscriptionUpdater.setRulesSubscriptionsRefreshTimers();
      SubscriptionUpdater.setServerSubscriptionsRefreshTimers();
    };

    for (let start = 0; start < 4; start++) {
      stopTimers();
      Settings.initialize();
      jest.advanceTimersByTime(MINUTE);
    }

    expect(readRules).toHaveBeenCalledTimes(1);
    expect(readServers).toHaveBeenCalledTimes(1);
    expect(currentSubscription().proxyRules.map(r => r.search)).toEqual(['new.test']);
  });

  it.each([{}, { error: 'maintenance' }])('keeps the local settings when the WebDAV answer is not a settings data: %j', (answer) => {
    const settings = createSettings([rulesSubscription()]);
    Object.assign(settings.options, { syncSettings: true, syncWebDavServerEnabled: true, syncWebDavServerUrl: 'https://dav.test/' });
    local = plain(settings);
    jest.spyOn(SettingsOperation, 'readFromWebDavServer').mockImplementation(((_url: any, _file: any, _user: any, _password: any, success: Function) =>
      success(plain(answer))) as any);

    Settings.initialize();

    expect(currentSubscription()?.url).toBe('https://rules.test/');
    expect(smartProfile(local).rulesSubscriptions).toHaveLength(1);
  });
});

describe('Empty and overdue subscriptions', () => {
  const overdue = () => ({ refreshRate: 1440, stats: { lastTryIsoDate: new Date(Date.now() - 3 * 1440 * MINUTE).toISOString() } });
  const createEmpty = () => createSettings([rulesSubscription({ ...overdue(), proxyRules: [] })], [serverSubscription(overdue())]);

  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    Settings.current = createSettings();
    SubscriptionUpdater.setRulesSubscriptionsRefreshTimers();
    SubscriptionUpdater.setServerSubscriptionsRefreshTimers();
    jest.useRealTimers();
  });

  it.each([
    ['restoring a backup', () => {
      const backup = JSON.stringify({ ...SettingsOperation.getBackupOfSettings(createEmpty()), version: '2.5' });
      expect(SettingsOperation.restoreBackup(backup).success).toBe(true);
    }],
    ['the sync merge', () => {
      Settings.current = createEmpty();
      (SettingsOperation as any).reloadSubscriptionsAfterSyncMerge();
    }]
  ])('are read once after %s, then every interval', (_name, run) => {
    // these never finish, like a slow server
    const readRules = jest.spyOn(RuleImporter, 'readFromServerAndImport').mockImplementation(() => { });
    const readServers = jest.spyOn(ProxyImporter, 'readFromServer').mockImplementation((() => { }) as any);
    Settings.current = createSettings();
    run();

    jest.advanceTimersByTime(1439 * MINUTE);
    expect(readRules).toHaveBeenCalledTimes(1);
    expect(readServers).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(2 * MINUTE);
    expect(readRules).toHaveBeenCalledTimes(2);
    expect(readServers).toHaveBeenCalledTimes(2);
  });
});

describe('Rules subscription changed on another device', () => {
  it.each([
    ['same url', 'https://rules.test/', ['old.test'], 'local'],
    ['another url', 'https://other.test/', [], 'synced']
  ])('keeps the local rules and stats only for the same list: %s', (_name, url, rules, stats) => {
    const local = createSettings([rulesSubscription({ stats: { lastStatusMessage: 'local' } })]);
    const synced = createSettings([rulesSubscription({ url, proxyRules: [], stats: { lastStatusMessage: 'synced' } })]);

    SettingsOperation.copyNonSyncableSettings(synced, local);

    const [subscription] = smartProfile(synced).rulesSubscriptions;
    expect(subscription.proxyRules.map(r => r.search)).toEqual(rules);
    expect(subscription.stats.lastStatusMessage).toBe(stats);
  });
});

describe('Restoring a backup', () => {
  it('keeps the subscription ids, so the rules on the synced devices are kept', () => {
    Settings.current = createSettings([rulesSubscription()]);
    const backup = JSON.stringify({ ...SettingsOperation.getBackupOfSettings(Settings.current), version: '2.5' });
    const restored: SettingsConfig = (SettingsOperation as any).restoreBackupFromFile(backup).config;
    expect(smartProfile(restored).rulesSubscriptions[0].proxyRules).toEqual([]);

    SettingsOperation.copyNonSyncableSettings(restored, Settings.current);
    expect(smartProfile(restored).rulesSubscriptions[0].proxyRules.map(r => r.search)).toEqual(['old.test']);
  });

  it('creates an id when it is missing', () => {
    const subscription = new ProxyRulesSubscription();
    subscription.CopyFrom({ name: 'rules', url: 'https://rules.test/' });
    expect(subscription.id).toBeTruthy();
  });
});
