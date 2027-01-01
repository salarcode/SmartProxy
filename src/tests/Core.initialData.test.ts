// Keep browser startup side effects out of these message/storage integration tests.
jest.mock('../core/KeyboardShortcuts', () => ({ KeyboardShortcuts: { startMonitor: jest.fn() } }));
jest.mock('../core/WebFailedRequestMonitor', () => ({
  WebFailedRequestMonitor: {
    startMonitor: jest.fn(),
    enableFailedRequestNotification: jest.fn()
  }
}));

import { api, environment } from '../lib/environment';
import { PolyFill } from '../lib/PolyFill';
import { Debug } from '../lib/Debug';
import { Settings } from '../core/Settings';
import { ProxyEngine } from '../core/ProxyEngine';
import { SubscriptionUpdater } from '../core/SubscriptionUpdater';
import { UpdateManager } from '../core/UpdateManager';
import { TabManager } from '../core/TabManager';
import { TabRequestLogger } from '../core/TabRequestLogger';
import { ProxyAuthentication } from '../core/ProxyAuthentication';
import { CommandMessages, SmartProfileTypeBuiltinIds } from '../core/definitions';

describe('Core initial data during background startup', () => {
  let core: typeof import('../core/Core').Core;
  let readLocal: Function;
  let listener: (message: any, sender: any, sendResponse: Function) => any;

  beforeAll(() => {
    // Core initializes on import; hold the actual local-storage callback until the test releases it.
    jest.spyOn(PolyFill, 'storageLocalGet').mockImplementation((_keys, success) => { readLocal = success; });
    jest.spyOn(PolyFill, 'getExtensionVersion').mockImplementation((success) => success('2.4.3'));
    jest.spyOn(PolyFill, 'runtimeSendMessage').mockImplementation(() => {});
    jest.spyOn(ProxyEngine, 'configureEnginePrematurely').mockImplementation(() => {});
    jest.spyOn(ProxyEngine, 'registerEngine').mockImplementation(() => {});
    jest.spyOn(TabManager, 'initializeTracking').mockImplementation(() => {});
    jest.spyOn(TabManager, 'getCurrentTab').mockReturnValue(null);
    jest.spyOn(TabRequestLogger, 'startTracking').mockImplementation(() => {});
    jest.spyOn(ProxyAuthentication, 'startMonitor').mockImplementation(() => {});
    jest.spyOn(SubscriptionUpdater, 'setServerSubscriptionsRefreshTimers').mockImplementation(() => {});
    jest.spyOn(SubscriptionUpdater, 'reloadEmptyServerSubscriptions').mockResolvedValue(undefined);
    jest.spyOn(SubscriptionUpdater, 'setRulesSubscriptionsRefreshTimers').mockImplementation(() => {});
    jest.spyOn(SubscriptionUpdater, 'reloadEmptyRulesSubscriptions').mockResolvedValue(undefined);
    jest.spyOn(SubscriptionUpdater, 'updateProxyServerSubscriptionsCountryCode').mockResolvedValue(undefined);
    jest.spyOn(UpdateManager, 'readUpdateInfo').mockImplementation(() => {});
    jest.spyOn(api.runtime.onMessage, 'addListener').mockImplementation((handler) => {
      listener = handler as typeof listener;
    });
    core = jest.requireActual<typeof import('../core/Core')>('../core/Core').Core;
    jest.spyOn(core, 'setBrowserActionStatus').mockImplementation(() => {});
  });

  beforeEach(() => {
    jest.useFakeTimers();
    environment.chrome = true;
    core.initializeApp();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(() => jest.restoreAllMocks());

  it('registers the listener synchronously and holds a cold popup request until local settings load', async () => {
    expect(listener).toEqual(expect.any(Function));
    expect(Settings.current.options).toBeUndefined();
    const respond = jest.fn();

    expect(listener(CommandMessages.PopupGetInitialData, {}, respond)).toBe(true);
    expect(respond).not.toHaveBeenCalled();

    readLocal({ options: { activeIncognitoProfileId: 'test-incognito' } });
    await Promise.resolve();

    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ activeIncognitoProfileId: 'test-incognito' }));
    expect(jest.getTimerCount()).toBe(0);
  });

  it('releases concurrent popup, settings and proxyable requests using the loaded settings', async () => {
    const popupResponse = jest.fn();
    const settingsResponse = jest.fn();
    const proxyableResponse = jest.fn();
    const getTab = jest.spyOn(TabManager, 'getOrSetTab').mockReturnValue({ url: 'about:blank' } as any);

    expect(listener(CommandMessages.PopupGetInitialData, {}, popupResponse)).toBe(true);
    expect(listener(CommandMessages.SettingsPageGetInitialData, {}, settingsResponse)).toBe(true);
    expect(listener({ command: CommandMessages.ProxyableGetInitialData, tabId: 7 }, {}, proxyableResponse)).toBe(true);
    expect(popupResponse).not.toHaveBeenCalled();
    expect(settingsResponse).not.toHaveBeenCalled();
    expect(proxyableResponse).not.toHaveBeenCalled();

    readLocal({});
    await Promise.resolve();

    expect(popupResponse).toHaveBeenCalledTimes(1);
    expect(settingsResponse).toHaveBeenCalledWith({ settings: Settings.current });
    expect(proxyableResponse).toHaveBeenCalledWith(expect.objectContaining({ url: 'about:blank', themeData: expect.any(Object) }));
    expect(jest.getTimerCount()).toBe(0);
    getTab.mockRestore();
  });

  it('does not wait for remote sync after local settings become usable', async () => {
    const readSync = jest.spyOn(PolyFill, 'storageSyncGet').mockImplementation(() => {});
    const respond = jest.fn();
    listener(CommandMessages.PopupGetInitialData, {}, respond);

    readLocal({ options: { syncSettings: true } });
    await Promise.resolve();

    expect(readSync).toHaveBeenCalled();
    expect(respond).toHaveBeenCalledTimes(1);
    Settings.onInitializedRemoteSync();
    await Promise.resolve();
    expect(respond).toHaveBeenCalledTimes(1);
    readSync.mockRestore();
  });

  it('responds synchronously to a warm popup request', async () => {
    readLocal({});
    await Promise.resolve();
    const respond = jest.fn();

    expect(listener(CommandMessages.PopupGetInitialData, {}, respond)).toBeUndefined();
    expect(respond).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('saves the settings once when a rule is toggled from the popup', () => {
    const notify = jest.spyOn(ProxyEngine, 'notifyProxyRulesChanged').mockImplementation(() => {});
    const saveLocal = jest.spyOn(PolyFill, 'storageLocalSet').mockImplementation(() => {});
    readLocal({ activeProfileId: SmartProfileTypeBuiltinIds.SmartRules });
    saveLocal.mockClear();

    listener({ command: CommandMessages.PopupToggleProxyForDomain, domain: 'rule.test' }, {}, null);

    expect(JSON.stringify(Settings.current.proxyProfiles)).toContain('rule.test');
    expect(saveLocal.mock.calls.map(call => call[0])).toEqual([Settings.current]);
    saveLocal.mockRestore();
    notify.mockRestore();
  });

  it('saves the smart profile of the settings page once', () => {
    const updateConfig = jest.spyOn(ProxyEngine, 'updateBrowsersProxyConfig').mockImplementation(() => {});
    const saveLocal = jest.spyOn(PolyFill, 'storageLocalSet').mockImplementation(() => {});
    readLocal({});
    const smartProfile = { ...Settings.current.proxyProfiles.find(p => p.profileId == SmartProfileTypeBuiltinIds.SmartRules), profileName: 'renamed' };
    saveLocal.mockClear();

    listener({ command: CommandMessages.SettingsPageSaveSmartProfile, smartProfile }, {}, null);

    expect(saveLocal).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(saveLocal.mock.calls[0][0])).toContain('renamed');
    saveLocal.mockRestore();
    updateConfig.mockRestore();
  });

  it('applies the private browsing profile when the options are saved', () => {
    const updateConfig = jest.spyOn(ProxyEngine, 'updateBrowsersProxyConfig').mockImplementation(() => {});
    const saveLocal = jest.spyOn(PolyFill, 'storageLocalSet').mockImplementation(() => {});
    readLocal({});
    expect(Settings.active.activeIncognitoProfile).toBeNull();

    const options = { ...Settings.current.options, activeIncognitoProfileId: SmartProfileTypeBuiltinIds.SmartRules };
    listener({ command: CommandMessages.SettingsPageSaveOptions, options }, {}, null);

    expect(Settings.active.activeIncognitoProfile?.profileId).toBe(SmartProfileTypeBuiltinIds.SmartRules);
    expect(updateConfig).toHaveBeenCalled();
    saveLocal.mockRestore();
    updateConfig.mockRestore();
  });

  it('loads the empty subscriptions before starting the refresh timers', () => {
    // otherwise the overdue ones are downloaded twice
    readLocal({});
    const lastCall = (name: string) => ((SubscriptionUpdater as any)[name] as jest.Mock).mock.invocationCallOrder.at(-1);

    expect(lastCall('reloadEmptyServerSubscriptions')).toBeLessThan(lastCall('setServerSubscriptionsRefreshTimers'));
    expect(lastCall('reloadEmptyRulesSubscriptions')).toBeLessThan(lastCall('setRulesSubscriptionsRefreshTimers'));
  });

  it('Settings.whenLocalLoaded defers until local load, then runs immediately', async () => {
    const early = jest.fn();
    Settings.whenLocalLoaded(early);
    expect(Settings.isLocalLoaded).toBe(false);
    expect(early).not.toHaveBeenCalled();

    readLocal({});
    expect(Settings.isLocalLoaded).toBe(true);
    expect(early).toHaveBeenCalledTimes(1);

    const late = jest.fn();
    Settings.whenLocalLoaded(late);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('does not hold unrelated messages during startup', () => {
    const respond = jest.fn();
    expect(listener({ command: 'UnknownCommand' }, {}, respond)).toBeUndefined();
    expect(respond).toHaveBeenCalledWith(null);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('expires an unanswered startup request and does not respond twice if storage completes later', async () => {
    const respond = jest.fn();
    expect(listener(CommandMessages.PopupGetInitialData, {}, respond)).toBe(true);
    jest.advanceTimersByTime(10000);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith(null);

    readLocal({});
    await Promise.resolve();
    expect(respond).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);

    const nextResponse = jest.fn();
    listener(CommandMessages.PopupGetInitialData, {}, nextResponse);
    expect(nextResponse).toHaveBeenCalledWith(expect.objectContaining({ proxyProfiles: expect.any(Array) }));
  });

  it('closes the deferred channel if building the response throws', async () => {
    const respond = jest.fn();
    listener(CommandMessages.PopupGetInitialData, {}, respond);
    const logError = jest.spyOn(Debug, 'error').mockImplementation(() => {});
    const getTab = jest.spyOn(TabManager, 'getCurrentTab').mockImplementationOnce(() => { throw new Error('test failure'); });

    readLocal({});
    await Promise.resolve();

    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith(null);
    expect(logError).toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
    getTab.mockReturnValue(null);
    logError.mockRestore();
  });
});
