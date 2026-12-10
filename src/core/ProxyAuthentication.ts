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
import { api, environment } from "../lib/environment";
import { Settings } from "./Settings";
import { SettingsOperation } from "./SettingsOperation";
import { monitorUrlsSchemaFilter, ProxyServer, SmartProfileType } from "./definitions";
import { DiagDebug } from "../lib/Debug";

const apiLib = api;
const environmentLib = environment;

export class ProxyAuthentication {
	private static pendingRequests: { [index: string]: any } = {};

	public static startMonitor() {

		if (environmentLib.chrome) {
			apiLib.webRequest.onAuthRequired.addListener(ProxyAuthentication.onAuthRequiredChromeAsync,
				{ urls: monitorUrlsSchemaFilter },
				["asyncBlocking"]
			);
		} else {
			apiLib.webRequest.onAuthRequired.addListener(ProxyAuthentication.onAuthRequired,
				{ urls: monitorUrlsSchemaFilter },
				["blocking"]
			);
		}
		apiLib.webRequest.onCompleted.addListener(
			ProxyAuthentication.onRequestFinished,
			{ urls: monitorUrlsSchemaFilter }
		);

		apiLib.webRequest.onErrorOccurred.addListener(
			ProxyAuthentication.onRequestFinished,
			{ urls: monitorUrlsSchemaFilter }
		);
	}

	private static onAuthRequiredChromeAsync(requestDetails: any, asyncCallback: Function): any {
		DiagDebug?.trace("onAuthRequiredChromeAsync start", requestDetails, 'asyncCallback:', asyncCallback);

		if (!requestDetails.isProxy) {
			if (asyncCallback)
				asyncCallback({});
			return {};
		}
		let settingsActive = Settings.active;
		let currentProxy = settingsActive.currentProxyServer;

		if (!currentProxy) {
			if (asyncCallback)
				asyncCallback({});
			return {};
		}
		let activeProfile = settingsActive.activeProfile;
		let applyAuthentication = (activeProfile != null) &&
			(activeProfile.profileType !== SmartProfileType.Direct) &&
			(activeProfile.profileType !== SmartProfileType.SystemProxy);

		// only the proxy that is asking gets credentials, and only its own
		let proxy = ProxyAuthentication.findChallengerProxy(requestDetails.challenger);

		if (applyAuthentication &&
			proxy?.username)
			applyAuthentication = true;
		else
			applyAuthentication = false;

		if (asyncCallback) {
			// this is chrome

			// check if authentication is required
			if (!applyAuthentication) {

				asyncCallback({});
				return {};
			}

			// check if authentication is already provided
			if (ProxyAuthentication.pendingRequests[requestDetails.requestId]) {

				asyncCallback({ cancel: true });
				return { cancel: true };
			}

			// add this request to pending list
			ProxyAuthentication.pendingRequests[requestDetails.requestId] = true;

			DiagDebug?.trace("onAuthRequiredChromeAsync Auth.proxy", proxy, requestDetails, 'asyncCallback:', asyncCallback);

			asyncCallback({
				authCredentials: { username: proxy.username, password: proxy.password }
			});
		} else {
			// check if authentication is required
			if (!applyAuthentication) {
				return {};
			}

			// check if authentication is already provided
			if (ProxyAuthentication.pendingRequests[requestDetails.requestId]) {
				return { cancel: true };
			}

			// add this request to pending list
			ProxyAuthentication.pendingRequests[requestDetails.requestId] = true;

			DiagDebug?.trace("onAuthRequiredChromeAsync Auth.proxy", proxy, requestDetails, 'asyncCallback:', asyncCallback);
			return {
				authCredentials: { username: proxy.username, password: proxy.password }
			};
		}
	}

	private static onAuthRequired(requestDetails: any): any {
		DiagDebug?.trace("onAuthRequired start", requestDetails);

		if (!requestDetails.isProxy) {
			return {};
		}

		// check if authentication is already provided
		if (ProxyAuthentication.pendingRequests[requestDetails.requestId]) {
			return { cancel: true };
		}

		// Only the proxy that is asking gets credentials, and only its own.
		// The active profile is not checked, the incognito profile or a special request may use a proxy while the active profile is Direct.
		let proxy = ProxyAuthentication.findChallengerProxy(requestDetails.challenger);

		// check if authentication is required
		if (!proxy?.username) {
			return {};
		}

		// add this request to pending list
		ProxyAuthentication.pendingRequests[requestDetails.requestId] = true;

		DiagDebug?.trace("onAuthRequired Auth.proxy", proxy, requestDetails);
		return {
			authCredentials: { username: proxy.username, password: proxy.password }
		};
	}

	/** Finds the user's proxy server that matches the challenger host:port. Current proxy comes first. */
	private static findChallengerProxy(challenger: { host: string, port: number }): ProxyServer | null {
		// normalized once, instead of for every proxy server compared
		let host = SettingsOperation.normalizeProxyHost(challenger?.host);
		let port = challenger?.port;
		if (!host || port == null)
			return null;

		let currentProxy = Settings.active?.currentProxyServer;
		if (SettingsOperation.isProxyServerHost(currentProxy, host, port))
			return currentProxy;

		return SettingsOperation.findProxyServerByHost(host, port, true);
	}

	private static onRequestFinished(requestDetails: any) {
		delete ProxyAuthentication.pendingRequests[requestDetails.requestId];
	}
}
