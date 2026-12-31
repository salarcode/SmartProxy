/*
 * This file is part of SmartProxy <https://github.com/salarcode/SmartProxy>,
 * Copyright (C) 2022 Salar Khalilzadeh <salar2k@gmail.com>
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
import { Debug, DiagDebug } from "../lib/Debug";
import { Settings } from "./Settings";
import { ProxyImporter } from "../lib/ProxyImporter";
import { SettingsOperation } from "./SettingsOperation";
import { RuleImporter } from "../lib/RuleImporter";
import { ProxyEngine } from "./ProxyEngine";
import { ImportedProxyRule, ProxyRulesSubscription, ProxyServer, SubscriptionStats } from "./definitions";
import { Utils } from "../lib/Utils";
import { PolyFill } from "../lib/PolyFill";
import { CountryCode } from "../lib/CountryCode";

export class SubscriptionUpdater {
	private static serverSubscriptionTimers: SubscriptionTimerType[] = [{ timerId: null, subscriptionId: null, refreshRate: null }];
	private static rulesSubscriptionTimers: SubscriptionTimerType[] = [{ timerId: null, subscriptionId: null, refreshRate: null }];

	public static async reloadEmptyServerSubscriptions() {
		/// Read subscriptions that are enabled but have no proxy
		/// This method is async to prevent unnecessary blocking

		for (let subscription of Settings.current.proxyServerSubscriptions) {
			if (!subscription.enabled)
				continue;

			// ignore if already have proxies
			if (subscription.proxies != null && subscription.proxies.length)
				continue;

			SubscriptionUpdater.readServerSubscription(subscription.name);
		}
	}

	public static setServerSubscriptionsRefreshTimers() {
		// -------------------------
		// Proxy Server Subscriptions
		let serverExistingNames: string[] = [];
		for (let subscription of Settings.current.proxyServerSubscriptions) {
			DiagDebug?.trace("updateServerSubscriptions", `enabled:` + subscription.enabled, 'refreshRate:' + subscription.refreshRate);

			// if disabled or refresh is not requested
			if (!subscription.enabled || !(subscription.refreshRate > 0)) {
				let existingTimerInfo = SubscriptionUpdater.getServerSubscriptionIdTimer(subscription.name);
				if (existingTimerInfo?.timer) {
					clearInterval(existingTimerInfo.timer.timerId);

					// remove from array
					SubscriptionUpdater.serverSubscriptionTimers.splice(existingTimerInfo.index, 1);
				}
				continue;
			}

			// it should be active, don't remove it
			serverExistingNames.push(subscription.name);

			let shouldCreate = false;
			let serverTimerInfo = SubscriptionUpdater.getServerSubscriptionIdTimer(subscription.name);
			if (serverTimerInfo == null) {
				// should be created
				shouldCreate = true;
			} else {

				// should be updated if rates are changed
				if (serverTimerInfo.timer.refreshRate != subscription.refreshRate) {
					shouldCreate = true;
					clearInterval(serverTimerInfo.timer.timerId);

					// remove from array
					SubscriptionUpdater.serverSubscriptionTimers.splice(serverTimerInfo.index, 1);
				}
			}

			if (shouldCreate) {
				SubscriptionUpdater.serverSubscriptionTimers.push(
					SubscriptionUpdater.createRefreshTimer(SubscriptionUpdater.readServerSubscription, subscription.name, subscription));
			}
		}
		// remove the remaining timers
		let remainingTimers = SubscriptionUpdater.serverSubscriptionTimers.filter(timer => {
			// not used or removed. Just unregister it then remove it
			if (serverExistingNames.indexOf(timer.subscriptionId) === -1) {
				clearInterval(timer.timerId);
				return false;
			}

			// it is created or updated, don't remove it
			return true;
		});
		SubscriptionUpdater.serverSubscriptionTimers = remainingTimers;
	}

	private static createRefreshTimer(
		readSubscription: (id: string) => void,
		subscriptionId: string,
		subscription: { refreshRate: number, stats: SubscriptionStats }
	): SubscriptionTimerType {
		// a longer delay than this overflows in browsers and fires continuously
		const interval = Math.min(subscription.refreshRate * 60 * 1000, 0x7FFFFFFF);
		const timer: SubscriptionTimerType = { timerId: null, subscriptionId: subscriptionId, refreshRate: subscription.refreshRate };
		const startInterval = () => {
			timer.timerId = setInterval(readSubscription, interval, subscriptionId);
		};

		// NaN if it is never tried
		const timeSinceLastTry = Date.now() - Date.parse(subscription.stats?.lastTryIsoDate);
		if (timeSinceLastTry >= 0) {
			// This is like `setInterval`, but with an offset first invocation, which is shortly after start if it is overdue.
			// And `clearInterval` also works on `setTimeout` IDs.
			timer.timerId = setTimeout(() => {
				startInterval();
				readSubscription(subscriptionId);
			}, Math.max(1000, interval - timeSinceLastTry));
		}
		else
			startInterval();

		return timer;
	}

	/** The refresh timers should know about a read which is not finished yet */
	private static markAsTried(subscription: { stats: SubscriptionStats }) {
		subscription.stats ||= new SubscriptionStats();
		subscription.stats.lastTryIsoDate = new Date().toISOString();
	}

	private static saveFailedStats(subscription: { stats: SubscriptionStats }, error?: Error) {
		SubscriptionStats.updateStats(subscription.stats, false, error);
		// the next start should know about this try
		SettingsOperation.saveAllLocal(true);
	}

	private static readServerSubscription(subscriptionName: string) {
		Debug.log("readServerSubscription", subscriptionName);
		if (!subscriptionName)
			return;

		const requestedSubscription = Settings.current.proxyServerSubscriptions.find(item => item.name === subscriptionName);
		if (!requestedSubscription) {
			// the subscription is removed.
			//remove the timer
			let serverTimerInfo = SubscriptionUpdater.getServerSubscriptionIdTimer(subscriptionName);

			if (!serverTimerInfo)
				return;

			clearInterval(serverTimerInfo.timer.timerId);
			SubscriptionUpdater.serverSubscriptionTimers.splice(serverTimerInfo.index, 1);
			return;
		}
		SubscriptionUpdater.markAsTried(requestedSubscription);

		const findSubscription = () => {
			// The object is replaced when the settings are changed or restored, so it should be found again
			const subscription = Settings.current.proxyServerSubscriptions.find(item =>
				item.name === subscriptionName && item.url === requestedSubscription.url);
			if (subscription)
				subscription.stats ||= new SubscriptionStats();
			return subscription;
		};
		const onFail = (error?: Error) => {
			Debug.warn("Failed to read proxy server subscription: " + subscriptionName, error);

			const subscription = findSubscription();
			if (subscription)
				SubscriptionUpdater.saveFailedStats(subscription, error);
		};

		ProxyImporter.readFromServer(requestedSubscription,
			function (response: {
				success: boolean,
				message: string,
				result: ProxyServer[]
			}) {
				if (!response) return;

				if (response.success) {
					const subscription = findSubscription();
					if (!subscription) return;

					let count = response.result.length;

					subscription.proxies = response.result;
					subscription.totalCount = count;

					SubscriptionStats.updateStats(subscription.stats, true);

					SettingsOperation.saveAllSync(false);

					// the selected proxy might belong to this subscription, so it has to be resolved again
					ProxyEngine.notifyProxyRulesChanged();

					// Fire-and-forget: update country codes for proxy servers
					SubscriptionUpdater.updateProxyServersCountryCode(subscription.proxies);

				} else {
					onFail();
				}
			},
			onFail);
	}

	public static async reloadEmptyRulesSubscriptions() {
		/// Read subscriptions that are enabled but have no rules defined
		/// This method is async to prevent unnecessary blocking

		for (const profile of Settings.current.proxyProfiles) {
			if (!profile.rulesSubscriptions)
				continue;

			for (const subscription of profile.rulesSubscriptions) {
				if (!subscription.enabled)
					continue;

				// ignore if already have proxies
				if ((subscription.proxyRules != null && subscription.proxyRules.length) ||
					(subscription.whitelistRules != null && subscription.whitelistRules.length))
					continue;

				SubscriptionUpdater.readRulesSubscription(subscription);
			}
		}
	}

	public static setRulesSubscriptionsRefreshTimers() {
		// -------------------------
		// Proxy Rules Subscriptions
		let ruleExistingIds: string[] = [];
		for (const profile of Settings.current.proxyProfiles) {
			if (!profile.rulesSubscriptions)
				continue;

			for (const subscription of profile.rulesSubscriptions) {

				// if disabled or refresh is not requested
				if (!subscription.enabled || !(subscription.refreshRate > 0)) {
					// remove existing timers
					let existingTimerInfo = SubscriptionUpdater.getRulesSubscriptionIdTimer(subscription.id);
					if (existingTimerInfo?.timer) {
						clearInterval(existingTimerInfo.timer.timerId);

						// remove from array
						SubscriptionUpdater.rulesSubscriptionTimers.splice(existingTimerInfo.index, 1);
					}

					continue;
				}

				// it should be active, don't remove it
				ruleExistingIds.push(subscription.id);

				let shouldCreate = false;
				let ruleTimerInfo = SubscriptionUpdater.getRulesSubscriptionIdTimer(subscription.id);
				if (ruleTimerInfo == null) {
					// should be created
					shouldCreate = true;
				} else {

					// should be updated if rates are changed
					if (ruleTimerInfo.timer.refreshRate != subscription.refreshRate) {
						shouldCreate = true;
						clearInterval(ruleTimerInfo.timer.timerId);

						// remove from array
						SubscriptionUpdater.rulesSubscriptionTimers.splice(ruleTimerInfo.index, 1);
					}
				}

				if (shouldCreate) {
					SubscriptionUpdater.rulesSubscriptionTimers.push(
						SubscriptionUpdater.createRefreshTimer(SubscriptionUpdater.readRulesSubscriptionById, subscription.id, subscription));
				}
			}
		}
		// remove the remaining timers
		let remainingTimers = SubscriptionUpdater.rulesSubscriptionTimers.filter(timer => {
			// not used or removed. Just unregister it then remove it
			if (ruleExistingIds.indexOf(timer.subscriptionId) === -1) {
				clearInterval(timer.timerId);
				return false;
			}

			// it is created or updated, don't remove it
			return true;
		});
		SubscriptionUpdater.rulesSubscriptionTimers = remainingTimers;
	}

	/** The subscription object is replaced when the settings are changed or restored, so it should be found again */
	private static findRulesSubscriptionById(subscriptionId: string): ProxyRulesSubscription {
		for (const profile of Settings.current.proxyProfiles) {
			const subscription = profile.rulesSubscriptions?.find(item => item.id == subscriptionId);
			if (subscription)
				return subscription;
		}
		return null;
	}

	/** Used by the timers */
	private static readRulesSubscriptionById(subscriptionId: string) {
		const subscription = SubscriptionUpdater.findRulesSubscriptionById(subscriptionId);
		if (subscription)
			SubscriptionUpdater.readRulesSubscription(subscription);
	}

	private static readRulesSubscription(requestedSubscription: ProxyRulesSubscription) {
		Debug.log("readRulesSubscription", requestedSubscription?.name);
		if (!requestedSubscription || !requestedSubscription.name)
			return;

		SubscriptionUpdater.markAsTried(requestedSubscription);

		const findSubscription = () => {
			const subscription = SubscriptionUpdater.findRulesSubscriptionById(requestedSubscription.id);
			if (subscription?.url != requestedSubscription.url)
				// it is removed or uses another list now
				return null;

			subscription.stats ||= new SubscriptionStats();
			return subscription;
		};
		const onFail = (error?: Error) => {
			Debug.warn("Failed to read proxy rules subscription: " + requestedSubscription.name, error);

			const subscription = findSubscription();
			if (subscription)
				SubscriptionUpdater.saveFailedStats(subscription, error);
		};

		RuleImporter.readFromServerAndImport(requestedSubscription,
			(importResult: {
				success: boolean;
				message: string;
				rules: {
					whiteList: ImportedProxyRule[];
					blackList: ImportedProxyRule[];
				};
			}) => {
				if (!importResult) return;

				if (!importResult.success) {
					onFail();
					return;
				}

				const subscription = findSubscription();
				if (!subscription) return;

				const { blackList, whiteList } = importResult.rules;

				subscription.proxyRules = blackList;
				subscription.whitelistRules = whiteList;
				subscription.totalCount = blackList.length + whiteList.length;

				SubscriptionStats.updateStats(subscription.stats, true);

				SettingsOperation.saveAllSync(false);

				ProxyEngine.notifyProxyRulesChanged();
			},
			onFail);
	}

	private static _getSubscriptionIdTimer(timers: SubscriptionTimerType[], id: string)
		: {
			timer: SubscriptionTimerType,
			index: number
		} {
		let index = timers.findIndex(timer => timer.subscriptionId === id);
		if (index >= 0) {
			return {
				timer: timers[index],
				index: index
			};
		}
		return null;
	}

	private static getServerSubscriptionIdTimer(id: string)
		: {
			timer: SubscriptionTimerType,
			index: number
		} {
		return SubscriptionUpdater._getSubscriptionIdTimer(SubscriptionUpdater.serverSubscriptionTimers, id);
	}

	private static getRulesSubscriptionIdTimer(id: string)
		: {
			timer: SubscriptionTimerType,
			index: number
		} {
		return SubscriptionUpdater._getSubscriptionIdTimer(SubscriptionUpdater.rulesSubscriptionTimers, id);
	}

	public static async updateProxyServerSubscriptionsCountryCode(save: boolean = true) {
		// Update country codes for all proxy server subscriptions
		const proxyServerSubscriptions = Settings.current.proxyServerSubscriptions;
		let updated = false;

		for (const subscription of proxyServerSubscriptions) {
			if (!subscription.enabled || !subscription.proxies || !subscription.proxies.length) {
				continue;
			}

			// Update country codes for this subscription's proxies (don't save yet)
			if (await SubscriptionUpdater.updateProxyServersCountryCode(subscription.proxies, false))
				updated = true;
		}

		// Save once at the end if any updates were made
		if (updated && save) {
			SettingsOperation.saveAllSync(false);
		}
	}

	/** Returns true if any proxy was updated */
	public static async updateProxyServersCountryCode(proxies: ProxyServer[], save: boolean = true): Promise<boolean> {
		if (!proxies || !proxies.length) return false;

		let updated = false;

		try {
			let proxiesToUpdate: any[] = [];
			for (const proxy of proxies) {
				// Skip if already has country code or no host
				if (proxy.countryCode || !proxy.host) continue;

				let ipAddress = proxy.host;

				// Check if host is already an IP address
				if (!Utils.isIPRelaxed(proxy.host)) {
					// Need to resolve hostname to IP
					try {
						// Use Promise wrapper for DNS resolve
						const dnsResult = await new Promise<any>((resolve, reject) => {
							PolyFill.dnsResolve(proxy.host, [], resolve, reject);
						});

						if (dnsResult?.addresses?.length > 0) {
							ipAddress = dnsResult.addresses[0];
						} else {
							continue; // Skip if DNS resolution failed
						}
					} catch (dnsError) {
						// DNS resolution not supported or failed, skip this proxy
						continue;
					}
				}

				// Check if IP is local/private
				if (Utils.isLocalIP(ipAddress)) {
					proxy.countryCode = "LOCAL";
					updated = true;
					continue;
				}

				proxiesToUpdate.push({
					proxy,
					ipAddress
				});
			}

			if (proxiesToUpdate.length > 0) {
				await CountryCode.ensureInitialized();

				for (const item of proxiesToUpdate) {
					// Get country code from IP
					const countryInfo = CountryCode.getRecord(item.ipAddress);
					if (countryInfo?.isoCode) {
						item.proxy.countryCode = countryInfo.isoCode;
						updated = true;
					}
				}
			}

			// Save if any proxy was updated
			if (updated && save) {
				SettingsOperation.saveAllSync(false);
			}
		} catch (error) {
			Debug.warn("Failed to update subscription servers country code", error);
		}
		return updated;
	}
}

type SubscriptionTimerType = { timerId: ReturnType<typeof setTimeout>, subscriptionId: string, refreshRate: number };