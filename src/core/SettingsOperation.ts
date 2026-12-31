/*
 * This file is part of SmartProxy <https://github.com/salarcode/SmartProxy>,
 * Copyright (C) 2025 Salar Khalilzadeh <salar2k@gmail.com>
 *
 * SmartProxy is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3 as
 * published by the Free Software Foundation.
 *
 * SmartProxy is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with SmartProxy.  If not, see <http://www.gnu.org/licenses/>.
 */
import { api } from "../lib/environment";
import { PolyFill } from "../lib/PolyFill";
import { Debug } from "../lib/Debug";
import { Settings } from "./Settings";
import { Utils } from "../lib/Utils";
import { GeneralOptions, ProxyRule, ProxyRuleSpecialProxyServer, ProxyRulesSubscription, ProxyServer, ProxyServerFromSubscription, ProxyServerSubscription, SettingsConfig, SmartProfile, UpdateInfo } from "./definitions";
import { ProxyEngine } from "./ProxyEngine";
import { ProxyRules } from "./ProxyRules";
import { SubscriptionUpdater } from "./SubscriptionUpdater";
import { ProfileOperations } from "./ProfileOperations";
import { createClient } from "webdav";

const subscriptionUpdaterLib = SubscriptionUpdater;
const proxyEngineLib = ProxyEngine;
const polyFillLib = PolyFill;
const utilsLib = Utils;

export class SettingsOperation {
	private static syncErrorDisableThreshold = 5;

	public static getStrippedSyncableSettings(settings: SettingsConfig): SettingsConfig {
		/** Returns a copy of settings with only syncable settings. */

		// deep clone required, the content of subscriptions is dropped before cloning because it can be very large
		let settingsCopy: SettingsConfig = JSON.parse(JSON.stringify(settings, (key, value) => {
			if (key == 'rulesSubscriptions' && Array.isArray(value))
				return value.map(sub => ({ ...sub, proxyRules: [], whitelistRules: [] }));
			if (key == 'proxyServerSubscriptions' && Array.isArray(value))
				return value.map(sub => ({ ...sub, proxies: [] }));
			return value;
		}));

		settingsCopy.syncLastError = '';
		settingsCopy.syncErrorCount = 0;
		settingsCopy.syncAutoDisabled = false;
		settingsCopy.options.syncWebDavServerUrl = '';
		settingsCopy.options.syncWebDavBackupFilename = '';
		settingsCopy.options.syncWebDavServerUser = '';
		settingsCopy.options.syncWebDavServerPassword = '';

		return settingsCopy;
	}
	/**
	 * Copies non-syncable settings. Can be used to copy from local settings to newly received synced data.
	 * @param keepDestProxiesWhenSourceMissing When a proxy server subscription has no match in the source,
	 * keep the proxies it already has in the destination (if they are valid) instead of clearing them.
	 * Use it when the destination is the local storage data, which is not stripped of subscription proxies.
	 */
	public static copyNonSyncableSettings(destSettings: SettingsConfig, sourceSettings: SettingsConfig, keepDestProxiesWhenSourceMissing: boolean = false) {
		if (destSettings.proxyProfiles && destSettings.proxyProfiles.length)
			for (const destProfile of destSettings.proxyProfiles) {
				if (destProfile.rulesSubscriptions && destProfile.rulesSubscriptions.length) {
					for (const destSubscription of destProfile.rulesSubscriptions) {
						if (!destSubscription.enabled)
							continue;

						let srcProfile = sourceSettings.proxyProfiles.find(x => x.profileId == destProfile.profileId);
						if (!srcProfile)
							continue;

						let srcSubscription = srcProfile.rulesSubscriptions.find(x => x.id == destSubscription.id && x.url == destSubscription.url);
						if (!srcSubscription)
							continue;

						if (srcSubscription.proxyRules && srcSubscription.proxyRules.length)
							destSubscription.proxyRules = srcSubscription.proxyRules;
						else
							destSubscription.proxyRules = destSubscription.proxyRules || [];

						if (srcSubscription.whitelistRules && srcSubscription.whitelistRules.length)
							destSubscription.whitelistRules = srcSubscription.whitelistRules;
						else
							destSubscription.whitelistRules = destSubscription.whitelistRules || [];

						// the refresh only saves in local, so the synced date of the last try can be old
						destSubscription.stats = srcSubscription.stats ?? destSubscription.stats;
					}
				}
			}


		if (destSettings.proxyServerSubscriptions && destSettings.proxyServerSubscriptions.length)
			for (const destSubscription of destSettings.proxyServerSubscriptions) {

				let srcSubscription = sourceSettings.proxyServerSubscriptions?.find(x => x.name == destSubscription.name && x.url == destSubscription.url);
				if (!srcSubscription) {
					if (keepDestProxiesWhenSourceMissing && Array.isArray(destSubscription.proxies)) {
						// keeping the stored proxies, only dropping malformed items
						destSubscription.proxies = destSubscription.proxies.filter(p => p && typeof p === 'object');
					}
					else {
						destSubscription.proxies = [];
					}
					continue;
				}

				if (srcSubscription.proxies && srcSubscription.proxies.length)
					destSubscription.proxies = srcSubscription.proxies;
				else
					destSubscription.proxies ||= [];

				destSubscription.stats = srcSubscription.stats ?? destSubscription.stats;
			}
	}

	public static getBackupOfSettings(settings: SettingsConfig): SettingsConfig {
		let settingsCopy = SettingsOperation.getStrippedSyncableSettings(settings);
		settingsCopy.configVersion = undefined;
		settingsCopy.syncHash = undefined;

		return settingsCopy;
	}

	public static readSyncedSettings(success: Function) {
		// Note: At this point, we are assuming that sync is enabled in the settings.

		// getting synced data
		polyFillLib.storageSyncGet(null,
			onGetSyncData,
			onGetSyncError);

		function onGetSyncData(data: any) {
			try {
				let syncedSettings = utilsLib.decodeSyncData(data);

				// only if sync settings is enabled
				if (syncedSettings &&
					syncedSettings.options) {

					if (syncedSettings.syncHash == Settings.current.syncHash) {
						Debug.log(`SyncHash is same, ignoring the sync data.`, Settings.current.syncHash);
						return;
					}

					me.applySyncSettings(syncedSettings);

					if (success)
						success();
				}
			} catch (e) {
				Debug.error(`SettingsOperation.readSyncedSettings> onGetSyncData error: ${e} \r\n`, JSON.stringify(data));
			}
		}

		function onGetSyncError(error: any) {
			Debug.error(`SettingsOperation.readSyncedSettings error: ${error.message}`);
		}
	}

	public static applySyncSettings(restoredSyncedSettings: SettingsConfig) {
		if (!restoredSyncedSettings) {
			return;
		}

		// use synced settings
		restoredSyncedSettings = Settings.getRestorableSettings(restoredSyncedSettings);
		me.revertSyncOptions(restoredSyncedSettings);
		me.copyNonSyncableSettings(restoredSyncedSettings, Settings.current);

		Settings.current = restoredSyncedSettings;

		Settings.updateActiveSettings();
	}
	public static performInitialSyncMerge(onSuccess?: () => void, onError?: (error: Error) => void) {
		me.readConfiguredSyncSettings(
			(syncedSettings: SettingsConfig) => {
				if (!syncedSettings || !syncedSettings.options) {
					me.saveAllSync();
					me.reloadSubscriptionsAfterSyncMerge();
					if (onSuccess)
						onSuccess();
					return;
				}

				const remoteSettings = Settings.getRestorableSettings(me.cloneSettingsConfig(syncedSettings));
				const remoteSettingsSyncable = JSON.stringify(me.getStrippedSyncableSettings(remoteSettings));
				const mergedSettings = me.mergeSettingsForInitialSync(remoteSettings, Settings.current);
				const mergedSettingsSyncable = JSON.stringify(me.getStrippedSyncableSettings(mergedSettings));
				const mergeChangedSettings = remoteSettingsSyncable !== mergedSettingsSyncable;

				me.applySyncSettings(mergedSettings);
				SettingsOperation.saveAllLocal(true);

				if (mergeChangedSettings) {
					me.saveAllSync();
				}

				me.reloadSubscriptionsAfterSyncMerge();

				if (onSuccess)
					onSuccess();
			},
			(error: Error) => {
				if (me.isMissingSyncDataError(error)) {
					me.saveAllSync();
					me.reloadSubscriptionsAfterSyncMerge();
					if (onSuccess)
						onSuccess();
					return;
				}

				if (onError)
					onError(error);
			});
	}
	public static mergeSettingsForInitialSync(remoteSettings: SettingsConfig, localSettings: SettingsConfig): SettingsConfig {
		let mergedSettings = remoteSettings;

		me.mergeProxyServers(mergedSettings, localSettings);
		me.mergeProxyServerSubscriptions(mergedSettings, localSettings);
		me.mergeSmartProfiles(mergedSettings, localSettings);

		Settings.ensureIntegrityOfSettings(mergedSettings);
		return mergedSettings;
	}

	/** In local options if sync is disabled for these particular options, don't update them from sync server */
	private static revertSyncOptions(syncedConfig: SettingsConfig) {
		let settings = Settings.current;

		syncedConfig.options.syncSettings = settings.options.syncSettings;
		syncedConfig.options.syncActiveProxy = settings.options.syncActiveProxy;
		syncedConfig.options.syncActiveProfile = settings.options.syncActiveProfile;

		if (!settings.options.syncActiveProxy) {
			syncedConfig.defaultProxyServerId = settings.defaultProxyServerId;
		}
		if (!settings.options.syncActiveProfile) {
			syncedConfig.activeProfileId = settings.activeProfileId;
		}

		syncedConfig.options.syncWebDavServerEnabled = settings.options.syncWebDavServerEnabled;
		syncedConfig.options.syncWebDavServerUrl = settings.options.syncWebDavServerUrl;
		syncedConfig.options.syncWebDavBackupFilename = settings.options.syncWebDavBackupFilename;
		syncedConfig.options.syncWebDavServerUser = settings.options.syncWebDavServerUser;
		syncedConfig.options.syncWebDavServerPassword = settings.options.syncWebDavServerPassword;
	}

	public static findProxyServerByIdFromList(id: string, proxyServers: ProxyServer[], proxyServerSubs: ProxyServerSubscription[]): ProxyServer {
		if (!id)
			return null;

		if (proxyServers) {
			let proxy = proxyServers.find(item => item.id == id);
			if (proxy !== undefined)
				return proxy;
		}

		if (proxyServerSubs)
			for (let subscription of proxyServerSubs) {
				let proxy = subscription.proxies.find(item => item.id == id);
				if (proxy !== undefined)
					return proxy;
			}

		return null;
	}

	public static findProxyServerByName(name: string): ProxyServer {
		let proxy = Settings.current.proxyServers.find(item => item.name === name);
		if (proxy !== undefined)
			return proxy;

		for (let subscription of Settings.current.proxyServerSubscriptions) {
			proxy = subscription.proxies.find(item => item.name === name);
			if (proxy !== undefined)
				return proxy;
		}

		return null;
	}

	public static findProxyServerById(id: string): ProxyServer {
		if (!id)
			return null;

		let proxy = Settings.current.proxyServers.find(item => item.id == id);
		if (proxy !== undefined)
			return proxy;

		for (let subscription of Settings.current.proxyServerSubscriptions) {
			proxy = subscription.proxies.find(item => item.id == id);
			if (proxy !== undefined)
				return proxy;
		}

		return null;
	}

	/** Finds the first proxy server with this host and port, from the saved servers and then the subscriptions.
	 * @param host must be normalized with `normalizeProxyHost` */
	public static findProxyServerByHost(host: string, port: number | string, withUsername: boolean = false): ProxyServer {
		let proxy = SettingsOperation.findProxyServerByHostInList(Settings.current?.proxyServers, host, port, withUsername);
		if (proxy)
			return proxy;

		let subscriptions = Settings.current?.proxyServerSubscriptions;
		if (subscriptions) {
			for (let subscription of subscriptions) {
				proxy = SettingsOperation.findProxyServerByHostInList(subscription?.proxies, host, port, withUsername);
				if (proxy)
					return proxy;
			}
		}
		return null;
	}

	private static findProxyServerByHostInList(proxies: ProxyServer[], host: string, port: number | string, withUsername: boolean): ProxyServer {
		if (proxies) {
			for (let proxy of proxies) {
				if (SettingsOperation.isProxyServerHost(proxy, host, port) &&
					(!withUsername || proxy.username))
					return proxy;
			}
		}
		return null;
	}

	/** Checks the proxy server host and port, port can be number or string.
	 * @param host must be normalized with `normalizeProxyHost` */
	public static isProxyServerHost(proxy: ProxyServer, host: string, port: number | string): boolean {
		// port goes first, it is the cheapest check and rules out almost every server
		if (proxy == null || proxy.port != port || !proxy.host)
			return false;

		// most hosts are saved already normalized, so normalizing is rarely needed
		return proxy.host == host || SettingsOperation.normalizeProxyHost(proxy.host) == host;
	}

	/** Lower case host without IPv6 brackets, empty for null */
	public static normalizeProxyHost(host: string): string {
		if (host == null)
			return '';
		return String(host).toLowerCase().replace(/^\[|\]$/g, '');
	}

	public static sortProxyServers(proxyServers: ProxyServer[]) {
		if (!proxyServers)
			return;
		proxyServers.sort((a, b) => {
			if ((a.order ?? 0) > (b.order ?? 0))
				return 1;
			if ((a.order ?? 0) < (b.order ?? 0))
				return -1;
			return 0;
		});
	}

	public static getAllSubscribedProxyServers(): ProxyServerFromSubscription[] {

		if (!Settings.current.proxyServerSubscriptions || !Settings.current.proxyServerSubscriptions.length)
			return [];
		let result: ProxyServerFromSubscription[] = [];

		for (let subscription of Settings.current.proxyServerSubscriptions) {
			if (subscription.enabled) {
				let proxiesFromSubscription: ProxyServerFromSubscription[] = subscription.proxies.map(proxy => {
					return { ...proxy, subscriptionName: subscription.name } as ProxyServerFromSubscription;
				});

				result = result.concat(proxiesFromSubscription);
			}
		}
		return result;
	}

	public static getFirstProxyServer(): ProxyServer {
		let settings = Settings.current;

		if (settings.proxyServers && settings.proxyServers.length) {
			return settings.proxyServers[0];
		}
		if (settings.proxyServerSubscriptions)
			for (const subscription of settings.proxyServerSubscriptions) {
				if (subscription.proxies && subscription.proxies.length) {
					return subscription.proxies[0];
				}
			}
		return null;
	}

	public static getLastProxyServer(): ProxyServer {
		let settings = Settings.current;

		if (settings.proxyServers && settings.proxyServers.length) {
			return settings.proxyServers[settings.proxyServers.length - 1];
		}

		if (settings.proxyServerSubscriptions) {
			for (let i = settings.proxyServerSubscriptions.length - 1; i >= 0; i--) {
				const subscription = settings.proxyServerSubscriptions[i];

				if (subscription.proxies && subscription.proxies.length) {
					return subscription.proxies[subscription.proxies.length - 1];
				}
			}
		}
		return null;
	}

	public static findNextProxyServerByCurrentProxyId(currentProxyId: string): ProxyServer {
		let settings = Settings.current;

		let proxyIndex = settings.proxyServers.findIndex(item => item.id === currentProxyId);
		if (proxyIndex > -1 && proxyIndex + 1 < settings.proxyServers.length) {
			return settings.proxyServers[proxyIndex + 1];
		}

		for (let subscription of Settings.current.proxyServerSubscriptions) {
			proxyIndex = subscription.proxies.findIndex(item => item.id === currentProxyId);
			if (proxyIndex > -1 && proxyIndex + 1 < subscription.proxies.length) {
				return subscription.proxies[proxyIndex + 1];
			}
		}
		return null;
	}

	public static findPreviousProxyServerByCurrentProxyId(currentProxyId: string): ProxyServer {
		let settings = Settings.current;

		let proxyIndex = settings.proxyServers.findIndex(item => item.id === currentProxyId);
		if (proxyIndex > 0) {
			return settings.proxyServers[proxyIndex - 1];
		}

		for (let subscription of Settings.current.proxyServerSubscriptions) {
			proxyIndex = subscription.proxies.findIndex(item => item.id === currentProxyId);
			if (proxyIndex > 0) {
				return subscription.proxies[proxyIndex - 1];
			}
		}
		return null;
	}

	public static syncOnChanged(changes: any, area: string) {
		if (area !== "sync") return;

		if (!Settings.current.options.syncSettings) {
			Debug.log("Sync is disabled, ignoring browser syncOnChanged. ", area, changes);
			return;
		}

		if (Settings.current.options.syncWebDavServerEnabled) {
			// WebDav sync is enabled, ignore the sync changes
			Debug.log("Ignoring browser syncOnChanged. WebDav sync is enabled.", area, changes);
			return;
		}
		Debug.log("syncOnChanged ", area, changes);

		// read all the settings
		SettingsOperation.readSyncedSettings(() => {
			// on settings read success

			// force to save changes to local
			SettingsOperation.saveAllLocal(true);

			// Compile rules & Updates Firefox/Chrome proxy configurations
			proxyEngineLib.notifyProxyRulesChanged();

			// reload the subscriptions
			subscriptionUpdaterLib.reloadEmptyServerSubscriptions();
			subscriptionUpdaterLib.reloadEmptyRulesSubscriptions();
		});
	}

	private static clearSyncError() {
		const current = Settings.current;
		if (!current.syncLastError && !current.syncErrorCount && !current.syncAutoDisabled)
			// nothing to clear, saving writes all of the settings
			return;

		current.syncLastError = null;
		current.syncErrorCount = 0;
		current.syncAutoDisabled = false;
		me.saveAllLocal(true);
	}

	private static recordSyncError(error: Error) {
		const normalizedError = me.normalizeError(error);

		Debug.error(`SettingsOperation sync error: ${normalizedError.message}`);
		Settings.current.syncLastError = normalizedError?.message;
		Settings.current.syncErrorCount = (Settings.current.syncErrorCount ?? 0) + 1;

		if (Settings.current.syncErrorCount >= me.syncErrorDisableThreshold) {
			Settings.current.options.syncSettings = false;
			Settings.current.syncAutoDisabled = true;
		}
		me.saveAllLocal(true);
	}

	public static saveAllSync(saveToSyncServer: boolean = true) {

		const current = Settings.current;
		current.syncHash = Utils.getNewUniqueIdString();

		// Only clear error if sync was disabled by user, not auto-disabled
		if (saveToSyncServer && !current.options.syncSettings && !current.syncAutoDisabled) {
			current.syncLastError = null;
			current.syncErrorCount = 0;
		}
		// before anything save everything in local
		me.saveAllLocal(true);

		if (!saveToSyncServer || !current.options.syncSettings)
			return;

		var strippedSettings = me.getStrippedSyncableSettings(current);

		if (current.options.syncWebDavServerEnabled && current.options.syncWebDavServerUrl) {
			me.saveToWebDavServer(
				current.options.syncWebDavServerUrl,
				current.options.syncWebDavBackupFilename,
				current.options.syncWebDavServerUser,
				current.options.syncWebDavServerPassword,
				strippedSettings,
				() => {
					Debug.log("SettingsOperation.saveAllSync: Settings saved to WebDav storage successfully.");
					me.clearSyncError();
				},
				(error: Error) => {
					me.recordSyncError(error);
				})
		}
		else {
			me.saveToBrowserSyncStorage(
				strippedSettings,
				() => {
					Debug.log("SettingsOperation.saveAllSync: Settings saved to sync storage successfully.");
					me.clearSyncError();
				},
				(error: Error) => {
					me.recordSyncError(error);
				}
			)
		}
	}

	private static saveToBrowserSyncStorage(
		settingsToSave: SettingsConfig,
		onSuccess?: (saveObject: any) => void,
		onError?: (error: Error, saveObject: any) => void,
	): void {
		const saveObject = utilsLib.encodeSyncData(settingsToSave);

		try {
			polyFillLib.storageSyncSet(
				saveObject,
				() => {
					if (onSuccess)
						onSuccess(saveObject);
				},
				(error: any) => {
					const normalizedError = me.normalizeError(error);
					if (onError)
						onError(normalizedError, saveObject);
				}
			);
		} catch (e) {
			const normalizedError = me.normalizeError(e);
			if (onError)
				onError(normalizedError, saveObject);
		}
	}
	public static saveToWebDavServer(
		serverUrl: string,
		backupFilename: string,
		serverUser: string,
		serverPassword: string,
		settingsToSave: SettingsConfig = null,
		onSuccess: Function = null,
		onError: Function = null
	) {
		var strippedSettings = settingsToSave ?? me.getStrippedSyncableSettings(Settings.current);

		const backupContent = JSON.stringify(strippedSettings);
		const fileName = backupFilename || "smartproxy_settings.json";

		let webDav = createClient(serverUrl, {
			username: serverUser,
			password: serverPassword
		});

		webDav.putFileContents(fileName, backupContent, { overwrite: true })
			.then(() => {
				Debug.log(`Backup uploaded to WebDav as ${fileName}`);
				if (onSuccess) {
					onSuccess();
				}
			})
			.catch(error => {
				Debug.error(`WebDav backup failed: ${error}`);
				if (onError) {
					onError(error);
				}
			});
	}

	public static readFromWebDavServer(
		serverUrl: string,
		backupFilename: string,
		serverUser: string,
		serverPassword: string,
		onSuccess: Function = null,
		onError: Function = null) {
		if (!onSuccess)
			return;

		let webDav = createClient(serverUrl, {
			username: serverUser,
			password: serverPassword
		});
		const fileName = backupFilename || "smartproxy_settings.json";

		webDav.getFileContents(fileName, { format: "text" })
			.then(data => {
				try {
					const responseText = SettingsOperation.getWebDavTextResponse(data);
					const restoredSettings = JSON.parse(responseText) as SettingsConfig;
					if (!restoredSettings)
						throw new Error("Invalid data received from WebDav server.");

					onSuccess(restoredSettings);
				}
				catch (e) {
					Debug.error(`SettingsOperation.readFromWebDavServer error: ${e}`);
					if (onError) {
						onError(e);
					}
					return;
				}
			})
			.catch(error => {
				Debug.error(`WebDav backup failed: ${error}`);
				if (onError) {
					onError(error);
				}
			});
	}

	private static getWebDavTextResponse(data: any): string {
		const rawData = data && typeof data === "object" && "data" in data ? data.data : data;

		if (typeof rawData === "string")
			return rawData;

		if (rawData instanceof ArrayBuffer)
			return new TextDecoder().decode(new Uint8Array(rawData));

		if (ArrayBuffer.isView(rawData))
			return new TextDecoder().decode(rawData);

		return String(rawData);
	}
	private static readConfiguredSyncSettings(onSuccess: (settings: SettingsConfig) => void, onError?: (error: Error) => void) {
		if (Settings.current.options.syncWebDavServerEnabled) {
			me.readFromWebDavServer(
				Settings.current.options.syncWebDavServerUrl,
				Settings.current.options.syncWebDavBackupFilename,
				Settings.current.options.syncWebDavServerUser,
				Settings.current.options.syncWebDavServerPassword,
				onSuccess,
				onError);
			return;
		}

		polyFillLib.storageSyncGet(
			null,
			(data: any) => {
				try {
					onSuccess(utilsLib.decodeSyncData(data));
				} catch (e) {
					if (onError)
						onError(me.normalizeError(e));
				}
			},
			(error: any) => {
				if (onError)
					onError(me.normalizeError(error));
			});
	}
	private static reloadSubscriptionsAfterSyncMerge() {
		subscriptionUpdaterLib.reloadEmptyServerSubscriptions();
		subscriptionUpdaterLib.setServerSubscriptionsRefreshTimers();
		subscriptionUpdaterLib.reloadEmptyRulesSubscriptions();
		subscriptionUpdaterLib.setRulesSubscriptionsRefreshTimers();
		subscriptionUpdaterLib.updateProxyServerSubscriptionsCountryCode();
	}
	private static mergeProxyServers(targetSettings: SettingsConfig, sourceSettings: SettingsConfig) {
		if (!sourceSettings?.proxyServers?.length)
			return;

		targetSettings.proxyServers ||= [];
		for (const proxyServer of sourceSettings.proxyServers) {
			if (!proxyServer?.id)
				continue;

			if (targetSettings.proxyServers.find(existing => existing.id === proxyServer.id))
				continue;

			let copyProxy = new ProxyServer();
			copyProxy.CopyFrom(proxyServer);
			if (copyProxy.isValid())
				targetSettings.proxyServers.push(copyProxy);
		}
	}
	private static mergeProxyServerSubscriptions(targetSettings: SettingsConfig, sourceSettings: SettingsConfig) {
		if (!sourceSettings?.proxyServerSubscriptions?.length)
			return;

		targetSettings.proxyServerSubscriptions ||= [];
		for (const subscription of sourceSettings.proxyServerSubscriptions) {
			if (!subscription)
				continue;

			let existingSubscription = targetSettings.proxyServerSubscriptions.find(existing =>
				existing.name === subscription.name &&
				existing.url === subscription.url);
			if (existingSubscription)
				continue;

			let copySubscription = new ProxyServerSubscription();
			copySubscription.CopyFrom(subscription);
			if (copySubscription.isValid())
				targetSettings.proxyServerSubscriptions.push(copySubscription);
		}
	}
	private static mergeSmartProfiles(targetSettings: SettingsConfig, sourceSettings: SettingsConfig) {
		if (!sourceSettings?.proxyProfiles?.length)
			return;

		targetSettings.proxyProfiles ||= [];
		for (const profile of sourceSettings.proxyProfiles) {
			if (!profile)
				continue;

			let existingProfile = me.findMatchingProfileForMerge(targetSettings.proxyProfiles, profile);

			if (!existingProfile) {
				let copyProfile = new SmartProfile();
				ProfileOperations.copySmartProfile(profile, copyProfile);
				targetSettings.proxyProfiles.push(copyProfile);
				continue;
			}

			existingProfile.proxyRules ||= [];
			for (const rule of profile.proxyRules || []) {
				let copyRule = new ProxyRule();
				copyRule.CopyFrom(rule);

				if (!copyRule.isValid())
					continue;

				if (existingProfile.proxyRules.find(existingRule => me.areProxyRulesEquivalent(existingRule, copyRule)))
					continue;

				existingProfile.proxyRules.push(copyRule);
			}

			existingProfile.rulesSubscriptions ||= [];
			for (const subscription of profile.rulesSubscriptions || []) {
				let existingSubscription = me.findMatchingRulesSubscriptionForMerge(existingProfile.rulesSubscriptions, subscription);
				if (existingSubscription)
					continue;

				let copySubscription = new ProxyRulesSubscription();
				copySubscription.CopyFrom(subscription);
				if (copySubscription.isValid())
					existingProfile.rulesSubscriptions.push(copySubscription);
			}
		}
	}
	private static areProxyRulesEquivalent(firstRule: ProxyRule, secondRule: ProxyRule): boolean {
		const sameType = Number(firstRule.ruleType) === Number(secondRule.ruleType);
		const sameHostName = (firstRule.hostName || '') === (secondRule.hostName || '');
		const sameSearch = (firstRule.ruleSearch || '') === (secondRule.ruleSearch || '');
		const samePattern = (firstRule.rulePattern || '') === (secondRule.rulePattern || '');
		const sameRegex = (firstRule.ruleRegex || '') === (secondRule.ruleRegex || '');
		const sameExact = (firstRule.ruleExact || '') === (secondRule.ruleExact || '');
		const sameWhitelistMode = (firstRule.whiteList || false) === (secondRule.whiteList || false);
		const sameProxyServer = (firstRule.proxyServerId || firstRule.proxy?.id || '') === (secondRule.proxyServerId || secondRule.proxy?.id || '');

		return sameType &&
			sameHostName &&
			sameSearch &&
			samePattern &&
			sameRegex &&
			sameExact &&
			sameWhitelistMode &&
			sameProxyServer;
	}
	private static findMatchingProfileForMerge(profiles: SmartProfile[], profileToMerge: SmartProfile): SmartProfile {
		if (profileToMerge.profileId) {
			let profileById = profiles.find(existing => existing.profileId == profileToMerge.profileId);
			if (profileById)
				return profileById;
		}

		let builtinProfile = profiles.find(existing =>
			existing.profileTypeConfig?.builtin &&
			existing.profileType == profileToMerge.profileType);
		if (builtinProfile)
			return builtinProfile;

		return profiles.find(existing => existing.profileName == profileToMerge.profileName);
	}
	private static findMatchingRulesSubscriptionForMerge(subscriptions: ProxyRulesSubscription[], subscriptionToMerge: ProxyRulesSubscription): ProxyRulesSubscription {
		if (subscriptionToMerge.id) {
			let subscriptionById = subscriptions.find(existing => existing.id == subscriptionToMerge.id);
			if (subscriptionById)
				return subscriptionById;
		}

		return subscriptions.find(existing =>
			existing.name == subscriptionToMerge.name &&
			existing.url == subscriptionToMerge.url);
	}
	private static isMissingSyncDataError(error: any): boolean {
		const errorMessage = `${error?.message || error || ''}`.toLowerCase();
		return errorMessage.includes('404') ||
			errorMessage.includes('not found') ||
			errorMessage.includes('no such file');
	}
	private static cloneSettingsConfig(settings: SettingsConfig): SettingsConfig {
		if (typeof structuredClone === 'function')
			return structuredClone(settings);

		return JSON.parse(JSON.stringify(settings));
	}
	private static normalizeError(error: any): Error {
		if (error instanceof Error)
			return error;

		if (typeof error === 'string')
			return new Error(error);

		if (error && typeof error === 'object' && typeof error.message === 'string')
			return new Error(error.message);

		return new Error('Unknown error');
	}

	public static saveAllLocal(forceSave: boolean = false) {
		if (!forceSave && Settings.current.options.syncSettings)
			// don't save in local when sync enabled
			return;

		polyFillLib.storageLocalSet(Settings.current,
			null,
			(error: Error) => {
				Debug.error(`SettingsOperation.saveAllLocal error:`, error);
			});
	}
	public static saveOptions() {
		if (Settings.current.options.syncSettings)
			// don't save in local when sync enabled
			return;

		polyFillLib.storageLocalSet({ options: Settings.current.options },
			null,
			(error: Error) => {
				Debug.error(`SettingsOperation.saveOptions error: ${error.message}`);
			});
	}
	public static saveUIOptions() {
		if (Settings.current.options.syncSettings)
			// don't save in local when sync enabled
			return;

		polyFillLib.storageLocalSet({ uiOptions: Settings.current.uiOptions },
			null,
			(error: Error) => {
				Debug.error(`SettingsOperation.saveUIOptions error: ${error.message}`);
			});
	}
	public static saveSmartProfiles() {
		if (Settings.current.options.syncSettings)
			// don't save in local when sync enabled
			return;

		polyFillLib.storageLocalSet({ proxyProfiles: Settings.current.proxyProfiles },
			null,
			(error: Error) => {
				Debug.error(`SettingsOperation.saveProxyProfiles error: ${error.message}`);
			});
	}
	public static saveProxyServers() {
		if (Settings.current.options.syncSettings)
			// don't save in local when sync enabled
			return;

		polyFillLib.storageLocalSet({ proxyServers: Settings.current.proxyServers },
			null,
			(error: Error) => {
				Debug.error(`SettingsOperation.saveRules error: ${error.message}`);
			});
	}
	public static saveProxyServerSubscriptions() {
		if (Settings.current.options.syncSettings)
			// don't save in local when sync enabled
			return;

		polyFillLib.storageLocalSet({ proxyServerSubscriptions: Settings.current.proxyServerSubscriptions },
			null,
			(error: Error) => {
				Debug.error(`SettingsOperation.proxyServerSubscriptions error: ${error.message}`);
			});
	}
	public static saveDefaultProxyServer() {
		if (Settings.current.options.syncSettings)
			// don't save in local when sync enabled
			return;

		polyFillLib.storageLocalSet({ defaultProxyServerId: Settings.current.defaultProxyServerId },
			null,
			(error: Error) => {
				Debug.error(`SettingsOperation.saveDefaultProxyServer error: ${error.message}`);
			});
	}
	public static saveActiveProfile() {
		if (Settings.current.options.syncSettings)
			// don't save in local when sync enabled
			return;

		polyFillLib.storageLocalSet({ activeProfileId: Settings.current.activeProfileId },
			null,
			(error: Error) => {
				Debug.error(`SettingsOperation.saveActiveProfile error: ${error.message}`);
			});
	}
	public static saveUpdateInfo(updateInfo: UpdateInfo) {
		const current = Settings.current.updateInfo;
		// Saving writes all of the settings, so it is skipped when nothing is changed.
		// `version` is null when there is no update, so it also covers `updateIsAvailable`.
		// `downloadPage` can be corrected later for the same version.
		if (current?.version == updateInfo.version && current?.downloadPage == updateInfo.downloadPage)
			return;

		Settings.current.updateInfo = updateInfo;
		me.saveAllSync();
	}

	/** Updates the `proxy server` used in the proxy rules for all SmartProfiles*/
	public static updateSmartProfilesRulesProxyServer(config: SettingsConfig = Settings.current) {
		const proxyServers = config.proxyServers;
		const proxyServerSubs = config.proxyServerSubscriptions;
		const profiles = config.proxyProfiles;
		const hasNotLoadedSubscriptions = SettingsOperation.hasNotLoadedServerSubscriptions(proxyServerSubs);

		for (const profile of profiles) {
			if (!profile.proxyRules)
				continue;
			for (const rule of profile.proxyRules) {
				if (!rule.proxyServerId) {
					rule.proxy = null;
					continue;
				}
				if (rule.proxyServerId == ProxyRuleSpecialProxyServer.DefaultGeneral ||
					rule.proxyServerId == ProxyRuleSpecialProxyServer.ProfileProxy) {
					// special ids are not actual servers, the choice should be kept
					rule.proxy = null;
					continue;
				}
				let proxyServer = SettingsOperation.findProxyServerByIdFromList(
					rule.proxyServerId,
					proxyServers,
					proxyServerSubs
				)
				if (proxyServer) {
					rule.proxy = proxyServer;
				}
				else {
					rule.proxy = null;
					// the server might belong to a subscription which is not loaded yet
					if (!hasNotLoadedSubscriptions)
						rule.proxyServerId = null;
				}
			}
		}
	}

	/** Is there any enabled subscription that its proxies are not loaded yet. Backups and synced data never contain them. */
	private static hasNotLoadedServerSubscriptions(proxyServerSubs: ProxyServerSubscription[]): boolean {
		return !!proxyServerSubs?.some(item => item.enabled && !item.proxies?.length);
	}

	/** Old backups don't have `id` in the servers and `proxyServerId` in the rules. The rule's id is found from its proxy object */
	private static fillBackupProxyServerIds(backupConfig: any) {
		const backupServers: any[] = Array.isArray(backupConfig.proxyServers) ? backupConfig.proxyServers : [];
		const backupProfiles: any[] = Array.isArray(backupConfig.proxyProfiles) ? backupConfig.proxyProfiles : [];

		// the servers are copied more than once during the restore, without an id every copy gets a different one
		for (const server of backupServers) {
			if (server && typeof server === 'object')
				server.id ||= Utils.getNewUniqueIdString();
		}

		// the oldest format has the rules outside of the profiles
		for (const rulesOwner of [backupConfig, ...backupProfiles]) {
			if (!Array.isArray(rulesOwner?.proxyRules))
				continue;

			for (const rule of rulesOwner.proxyRules) {
				if (!rule?.proxy || rule.proxyServerId)
					continue;

				const server = backupServers.find(item => item?.id && item.id == rule.proxy.id) ||
					backupServers.find(item => item?.name && item.name == rule.proxy.name);

				// the proxy might belong to a subscription
				rule.proxyServerId = server?.id || rule.proxy.id;
			}
		}
	}

	/** The old versions were not trimming the host when importing JSON, so it can exist in the backups */
	private static trimProxyServerHost(proxyServer: ProxyServer) {
		if (typeof proxyServer.host === 'string')
			proxyServer.host = proxyServer.host.trim();
	}

	public static restoreBackup(fileData: string) {
		if (fileData == null)
			return { success: false, message: "Invalid data" };
		let restoreResult = SettingsOperation.restoreBackupFromFile(fileData);
		if (!restoreResult.success) {
			return restoreResult;
		}
		let restoredConfig = restoreResult.config;
		Settings.current = restoredConfig;

		// save synced if needed
		SettingsOperation.saveAllSync();

		// update proxy rules/config
		Settings.updateActiveSettings();

		proxyEngineLib.updateBrowsersProxyConfig();

		// reload because backups don't include the content of the subscriptions, then update the timers
		subscriptionUpdaterLib.reloadEmptyServerSubscriptions();
		subscriptionUpdaterLib.setServerSubscriptionsRefreshTimers();
		subscriptionUpdaterLib.reloadEmptyRulesSubscriptions();
		subscriptionUpdaterLib.setRulesSubscriptionsRefreshTimers();

		return { success: true, message: api.i18n.getMessage("settingsRestoreSettingsSuccess") }
	}

	private static restoreBackupFromFile(fileData: string): {
		success: boolean,
		message?: string,
		config?: SettingsConfig
	} {
		let currentSettings = Settings.current;
		let backupConfig: SettingsConfig;
		try {
			try {
				backupConfig = JSON.parse(fileData);
			} catch (error) {
				Debug.error('Backup data is invalid or corrupted', error, fileData);
				return { success: false, message: api.i18n.getMessage("settingsRestoreSettingsFailedInvalid") };
			}

			if (!backupConfig.version) {
				Debug.error('Backup data is missing `Version` field', fileData);
				return { success: false, message: api.i18n.getMessage("settingsRestoreSettingsFailedInvalid") };
			}
			SettingsOperation.fillBackupProxyServerIds(backupConfig);

			let settingsCopy = new SettingsConfig();
			settingsCopy.CopyFrom(currentSettings);

			// Copy backup details over and make sure the default values are set if they are not set
			// or are overwritten with null values
			// IMPORTANT: the prototype of `settingsCopy` is lost now because `backupConfig` is coming from JSON
			Object.assign(settingsCopy, backupConfig);

			Settings.setDefaultSettings(settingsCopy); // note: this method resets the version number

			// migrate from old versions
			settingsCopy.version = backupConfig.version;// resetting version to do a proper migration
			Settings.migrateFromOldVersions(settingsCopy);

			// resetting `settingsCopy` prototype
			let settingsCopy_PrototypeReset = new SettingsConfig();
			settingsCopy_PrototypeReset.CopyFrom(settingsCopy);
			// reset
			settingsCopy = settingsCopy_PrototypeReset;

			// -----------
			// The following codes is verifying the integrity of data from backup

			if (backupConfig.options) {
				settingsCopy.options.CopyFrom(backupConfig.options);
			}

			if (backupConfig.proxyServers &&
				Array.isArray(backupConfig.proxyServers) &&
				backupConfig.proxyServers.length) {

				let newProxyServers: ProxyServer[] = [];
				for (const backupProxy of backupConfig.proxyServers) {
					let newProxy = new ProxyServer();
					newProxy.CopyFrom(backupProxy);
					SettingsOperation.trimProxyServerHost(newProxy);

					if (newProxy.isValid() && Utils.isValidProxyHost(newProxy.host))
						newProxyServers.push(newProxy);
				}
				settingsCopy.proxyServers = newProxyServers;
			}

			if (backupConfig.proxyServerSubscriptions &&
				Array.isArray(backupConfig.proxyServerSubscriptions) &&
				backupConfig.proxyServerSubscriptions.length) {

				let newSubs: ProxyServerSubscription[] = [];
				for (let backupSub of backupConfig.proxyServerSubscriptions) {

					let newSubscription = new ProxyServerSubscription();
					newSubscription.CopyFrom(backupSub);
					if (newSubscription.proxies) {
						newSubscription.proxies.forEach(p => SettingsOperation.trimProxyServerHost(p));
						newSubscription.proxies = newSubscription.proxies.filter(p => Utils.isValidProxyHost(p.host));
					}

					newSubs.push(newSubscription);
				}

				settingsCopy.proxyServerSubscriptions = newSubs;
			}

			if (backupConfig.proxyProfiles &&
				Array.isArray(backupConfig.proxyProfiles) &&
				backupConfig.proxyProfiles.length) {

				let newProxyProfiles: SmartProfile[] = [];

				for (let backProxyProfile of backupConfig.proxyProfiles) {
					let newProfile = new SmartProfile();
					ProfileOperations.copySmartProfile(backProxyProfile, newProfile, false);

					ProfileOperations.resetProfileTypeConfig(newProfile);

					if (newProfile.profileTypeConfig.editable &&
						typeof (backProxyProfile['profileTypeConfig']['builtin']) === 'boolean')
						// `builtin` value needs a reset as the default values is not correct for user created profiles
						newProfile.profileTypeConfig.builtin = backProxyProfile.profileTypeConfig.builtin;

					newProxyProfiles.push(newProfile);
				}

				settingsCopy.proxyProfiles = newProxyProfiles;
			}

			if (backupConfig.activeProfileId && settingsCopy.proxyProfiles) {
				let activeProfile = settingsCopy.proxyProfiles.find(v => v.profileId == backupConfig.activeProfileId);
				if (activeProfile) {
					// yes it is valid
					settingsCopy.activeProfileId = activeProfile.profileId;
				}
			}

			let defaultProxyServer = SettingsOperation.findProxyServerByIdFromList(
				settingsCopy.defaultProxyServerId,
				settingsCopy.proxyServers,
				settingsCopy.proxyServerSubscriptions
			);
			if (!defaultProxyServer) {
				let isRejected = Array.isArray(backupConfig.proxyServers) &&
					backupConfig.proxyServers.some(item => item?.id == settingsCopy.defaultProxyServerId);

				// the default server of the previous settings, while their subscriptions are replaced by the backup
				let isLeftover = !backupConfig.defaultProxyServerId && !!backupConfig.proxyServerSubscriptions;

				// keeping the id if the server might belong to a subscription which is not loaded yet
				if (isRejected || isLeftover || !SettingsOperation.hasNotLoadedServerSubscriptions(settingsCopy.proxyServerSubscriptions)) {
					// the server is not restored, `ensureIntegrityOfSettings` will select the first one
					settingsCopy.defaultProxyServerId = null;
				}
			}

			settingsCopy.version = currentSettings.version;
			PolyFill.getExtensionVersion((version: string) => {
				settingsCopy.version = version;
			});
			Settings.ensureIntegrityOfSettings(settingsCopy);

			// the rules should only use the validated servers, not the raw proxy objects of the backup
			SettingsOperation.updateSmartProfilesRulesProxyServer(settingsCopy);

			return { success: true, config: settingsCopy };

		} catch (e) {
			Debug.error('Backup restore failed', e, fileData);
			return { success: false, message: api.i18n.getMessage("settingsRestoreSettingsFailed") };
		}
	}

	public static factoryReset() {
		let newConfig = new SettingsConfig();
		Settings.setDefaultSettings(newConfig);

		Settings.current = newConfig;

		// save synced if needed
		SettingsOperation.saveAllSync();

		// update proxy rules/config
		Settings.updateActiveSettings();

		proxyEngineLib.updateBrowsersProxyConfig();
	}

	public static restoreBackup_OLD(fileData: string) {
		if (fileData == null)
			return { success: false, message: "Invalid data" };

		function restoreServers(backupServers: any[]) {
			let upcomingServers: ProxyServer[] = [];
			for (let backServer of backupServers) {

				let newServer = new ProxyServer();
				newServer.CopyFrom(backServer);

				let validateResult = Settings.validateProxyServer(newServer, false);
				if (!validateResult.success) {
					// if validation failed

					if (validateResult.exist) {
						continue;
					}
					// not exist, then failed
					return validateResult;
				}

				// -----------
				upcomingServers.push(newServer);
			}

			return { success: true, result: upcomingServers };
		}
		function restoreServerSubscriptions(backupServerSubscriptions: any[]) {
			let upcomingSubscriptions: ProxyServerSubscription[] = [];
			for (let subscription of backupServerSubscriptions) {

				let newSubscription = new ProxyServerSubscription();
				newSubscription.CopyFrom(subscription);

				upcomingSubscriptions.push(newSubscription);
			}

			return { success: true, result: upcomingSubscriptions };
		}

		function restoreProxyProfiles(backupProfiles: any[]) {
			let upcomingProxyProfiles: SmartProfile[] = [];
			for (let backProxyProfile of backupProfiles) {

				let newProfile = new SmartProfile();
				ProfileOperations.copySmartProfile(backProxyProfile, newProfile, false);

				for (const newRule of newProfile.proxyRules) {
					let validateResult = ProxyRules.validateRule(newRule);
					if (!validateResult.success) {
						// if validation failed
						// not exist, then failed
						return validateResult;
					}
				}

				// -----------
				upcomingProxyProfiles.push(newProfile);
			}

			return { success: true, result: upcomingProxyProfiles };
		}

		function restoreDefaultProxyServer(defaultProxyServerId: any) {

			let proxy = SettingsOperation.findProxyServerById(defaultProxyServerId);
			if (proxy == null) {
				return { success: false, result: api.i18n.getMessage("settingsRestoreSettingsFailedInvalidDefaultProxyServer") };
			}

			return { success: true, result: defaultProxyServerId };
		}

		function restoreActiveProfileId(backupActiveProfileId: any) {

			if (backupActiveProfileId == null ||
				backupActiveProfileId <= 0) {
				return { success: false, message: api.i18n.getMessage("settingsRestoreSettingsFailedInvalidActiveProfile") };
			}
			return { success: true, result: backupActiveProfileId };
		}

		function restoreOptions(backupOptions: any) {
			let newOptions = new GeneralOptions();
			newOptions.CopyFrom(backupOptions);

			return { success: true, result: newOptions };
		}

		try {
			let backupData = JSON.parse(fileData);
			let backupOptions: GeneralOptions;
			let backupServers: ProxyServer[];
			let backupServerSubscriptions: ProxyServerSubscription[];
			let backupProxyProfiles: SmartProfile[];
			let backupDefaultProxyServerId: string;
			let backupActiveProfileId: string;

			// -----------------------------------
			if (backupData["options"] != null &&
				typeof (backupData.options) == "object") {

				let restoreOptionsResult = restoreOptions(backupData.options);

				if (!restoreOptionsResult.success)
					return restoreOptionsResult;

				backupOptions = restoreOptionsResult.result;
			}

			// -----------------------------------
			if (backupData["proxyServers"] != null &&
				Array.isArray(backupData.proxyServers)) {

				let restoreServersResult = restoreServers(backupData.proxyServers);

				if (!restoreServersResult.success)
					return restoreServersResult;

				backupServers = restoreServersResult.result;
			}

			// -----------------------------------
			if (backupData["proxyServerSubscriptions"] != null &&
				Array.isArray(backupData.proxyServerSubscriptions)) {

				let restoreServerSubscriptionsResult = restoreServerSubscriptions(backupData.proxyServerSubscriptions);

				if (!restoreServerSubscriptionsResult.success)
					return restoreServerSubscriptionsResult;

				backupServerSubscriptions = restoreServerSubscriptionsResult.result;
			}

			// -----------------------------------
			if (backupData["proxyProfiles"] != null &&
				Array.isArray(backupData.proxyProfiles)) {

				let restoreRulesResult = restoreProxyProfiles(backupData.proxyProfiles);

				if (!restoreRulesResult.success)
					return restoreRulesResult;

				backupProxyProfiles = restoreRulesResult.result;
			}

			// -----------------------------------
			if (backupData["defaultProxyServerId"] != null &&
				typeof (backupData.defaultProxyServerId) == "string") {

				let restoreActiveServerResult = restoreDefaultProxyServer(backupData.defaultProxyServerId);

				if (!restoreActiveServerResult.success)
					return restoreActiveServerResult;

				backupDefaultProxyServerId = restoreActiveServerResult.result;
			}

			// -----------------------------------
			if (backupData["activeProfileId"] != null &&
				typeof (backupData.activeProfileId) == "string") {

				let restoreActiveProfileIdResult = restoreActiveProfileId(backupData.activeProfileId);

				if (!restoreActiveProfileIdResult.success)
					return restoreActiveProfileIdResult;

				backupActiveProfileId = restoreActiveProfileIdResult.result;
			}

			// everything is fine so far
			// so start restoring
			if (backupOptions != null) {
				Settings.current.options = backupOptions;

				SettingsOperation.saveOptions();
			}

			if (backupServers != null) {
				Settings.current.proxyServers = backupServers;

				SettingsOperation.saveProxyServers();
			}

			if (backupServerSubscriptions != null) {

				Settings.current.proxyServerSubscriptions = backupServerSubscriptions;

				SettingsOperation.saveProxyServerSubscriptions();
				// update the timers
				subscriptionUpdaterLib.setServerSubscriptionsRefreshTimers();
			}

			if (backupProxyProfiles != null) {

				Settings.current.proxyProfiles = backupProxyProfiles;

				SettingsOperation.saveSmartProfiles();
				proxyEngineLib.notifyProxyRulesChanged();
				// update the timers
				subscriptionUpdaterLib.setRulesSubscriptionsRefreshTimers();
			}

			if (backupDefaultProxyServerId != null) {

				Settings.current.defaultProxyServerId = backupDefaultProxyServerId;

				SettingsOperation.saveDefaultProxyServer();
			}

			if (backupActiveProfileId != null) {

				Settings.current.activeProfileId = backupActiveProfileId;

				SettingsOperation.saveActiveProfile();
			}

			// save synced if needed
			SettingsOperation.saveAllSync();

			// update proxy rules/config
			proxyEngineLib.updateBrowsersProxyConfig();

			Settings.updateActiveSettings();

			return { success: true, message: api.i18n.getMessage("settingsRestoreSettingsSuccess") }


		} catch (e) {
			Debug.error('Backup restore failed', e, fileData);
			return { success: false, message: api.i18n.getMessage("settingsRestoreSettingsFailed") };
		}
	}

	public static handleWebDavBackupNow(
		serverUrl: string,
		backupFilename: string,
		username: string,
		password: string
	): Promise<{ success: boolean, message?: string }> {
		return new Promise((resolve) => {
			me.saveToWebDavServer(
				serverUrl,
				backupFilename,
				username,
				password,
				null,
				() => {
					// Manual sync success clears persisted errors
					me.clearSyncError();
					resolve({
						success: true
					});
				},
				(error) => {
					resolve({
						success: false,
						message: error?.message
					});
				}
			);
		});
	}

	public static handleBrowserSyncBackupNow(): Promise<{ success: boolean, message?: string }> {
		return new Promise((resolve) => {
			me.saveAllSync(false);

			const strippedSettings = me.getStrippedSyncableSettings(Settings.current);

			me.saveToBrowserSyncStorage(
				strippedSettings,
				(saveObject) => {
					Debug.log("SettingsOperation.handleBrowserSyncBackupNow: Settings saved to sync storage successfully.", saveObject);
					me.clearSyncError();
					resolve({
						success: true
					});
				},
				(error: Error, saveObject: any) => {
					Debug.error("SettingsOperation.handleBrowserSyncBackupNow error:", error, saveObject);
					resolve({
						success: false,
						message: error?.message
					});
				}
			);
		});
	}

	public static handleWebDavRestoreNow(
		serverUrl: string,
		backupFilename: string,
		username: string,
		password: string
	): Promise<{ success: boolean, message?: string }> {
		return new Promise((resolve) => {
			me.readFromWebDavServer(
				serverUrl,
				backupFilename,
				username,
				password,
				(restoredSettings: SettingsConfig) => {
					if (!restoredSettings?.options) {
						// not a settings data, applying it resets everything to defaults
						resolve({
							success: false,
							message: "Invalid data received from WebDav server."
						});
						return;
					}

					// Apply restored settings while preserving sync options
					// Note: applySyncSettings internally calls Settings.updateActiveSettings()
					me.applySyncSettings(restoredSettings);

					// Save synced settings if needed
					me.saveAllSync();

					// Update proxy rules/config
					proxyEngineLib.updateBrowsersProxyConfig();

					// the restored subscriptions which are not in this device are empty
					me.reloadSubscriptionsAfterSyncMerge();

					resolve({
						success: true
					});
				},
				(error) => {
					resolve({
						success: false,
						message: error?.message
					});
				}
			);
		});
	}
}

let me = SettingsOperation;
