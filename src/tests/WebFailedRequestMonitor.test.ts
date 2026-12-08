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
jest.mock('../core/Core', () => ({ Core: { setBrowserActionStatus: jest.fn() } }));
jest.mock('../lib/PolyFill', () => ({ PolyFill: { runtimeSendMessage: jest.fn() } }));
jest.mock('../core/ProxyRules', () => ({
  ProxyRules: {
    findMatchedDomainListInRulesInfo: (list: string[]) => list.map(() => null),
    findMatchedDomainInRulesInfo: () => null,
  }
}));
jest.mock('../core/Settings', () => ({
  Settings: {
    current: { options: { detectRequestFailures: true } },
    active: { activeProfile: { compiledRules: {} }, currentIgnoreFailureProfile: null },
  }
}));
jest.mock('../core/TabManager', () => ({
  TabManager: { getOrSetTab: jest.fn(), TabRemoved: { on: jest.fn() } }
}));

import { WebFailedRequestMonitor } from '../core/WebFailedRequestMonitor';
import { RequestMonitorEvent } from '../core/WebRequestMonitor';
import { Settings } from '../core/Settings';
import { TabManager } from '../core/TabManager';
import { Core } from '../core/Core';

const failedMonitor = WebFailedRequestMonitor as any;
const getOrSetTab = TabManager.getOrSetTab as jest.Mock;

let tabData: any;

function raise(event: RequestMonitorEvent, url = 'https://www.example.com/page', tabId = 1) {
  failedMonitor.requestMonitorCallback(event, { requestId: '1', tabId, url });
}

describe('WebFailedRequestMonitor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Settings.current.options.detectRequestFailures = true;
    tabData = { tabId: 1, failedRequests: null };
    getOrSetTab.mockReturnValue(tabData);
  });

  it('ignores request start without any work', () => {
    raise(RequestMonitorEvent.RequestStart);

    expect(getOrSetTab).not.toHaveBeenCalled();
  });

  it('does nothing while failure detection is off', () => {
    Settings.current.options.detectRequestFailures = false;

    raise(RequestMonitorEvent.RequestTimeout);

    expect(getOrSetTab).not.toHaveBeenCalled();
  });

  it('ignores background requests', () => {
    raise(RequestMonitorEvent.RequestTimeout, 'https://www.example.com/', -1);

    expect(getOrSetTab).not.toHaveBeenCalled();
  });

  it.each([
    RequestMonitorEvent.RequestComplete,
    RequestMonitorEvent.RequestRevertTimeout,
    RequestMonitorEvent.RequestRedirected,
    RequestMonitorEvent.RequestTimeoutAborted,
  ])('skips event %s when the tab has no failures', (event) => {
    const checkIfUrlIgnored = jest.spyOn(failedMonitor, 'checkIfUrlIgnored');

    raise(event);

    expect(checkIfUrlIgnored).not.toHaveBeenCalled();
    expect(tabData.failedRequests).toBeNull();
    expect(Core.setBrowserActionStatus).not.toHaveBeenCalled();
    checkIfUrlIgnored.mockRestore();
  });

  it('marks the host as failed on timeout and clears it on completion', () => {
    raise(RequestMonitorEvent.RequestTimeout);

    expect(tabData.failedRequests.has('www.example.com')).toBe(true);

    raise(RequestMonitorEvent.RequestComplete);

    expect(tabData.failedRequests.has('www.example.com')).toBe(false);
    expect(Core.setBrowserActionStatus).toHaveBeenCalled();
  });
});
