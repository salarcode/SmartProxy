// IMPORTANT: This file MUST stay in ASCII encoding, no non-ASCII characters are allowed.
import { ProxyServer, CompiledProxyRule, SmartProfileType, CompiledProxyRuleType } from "./definitions";
import { api } from "../lib/environment";
import { Debug, DiagDebug } from "../lib/Debug";
import { Settings } from "./Settings";

export class ProxyEngineChrome {

	/**  Chrome only. Updating Chrome proxy config.  */
	public static updateChromeProxyConfig() {
		let settingsActive = Settings.active;

		if (settingsActive.activeProfile.profileType == SmartProfileType.SystemProxy) {

			let config = {
				mode: "system"
			};
			api.proxy.settings.set(
				{ value: config, scope: "regular" },
				function () {
					if (api.runtime.lastError) {
						Debug.error("updateChromeProxyConfig failed with ", api.runtime.lastError);
					}
				});
			return;
		}
		else if (settingsActive.activeProfile.profileType == SmartProfileType.Direct) {
			let config = {
				mode: "direct"
			};
			api.proxy.settings.set(
				{ value: config, scope: "regular" },
				function () {
					if (api.runtime.lastError) {
						Debug.error("updateChromeProxyConfig failed with ", api.runtime.lastError);
					}
				});
			return;
		}
		// generate PAC script specific to Chrome
		let pacScript = this.generateChromePacScript();

		let config = {
			mode: "pac_script",
			pacScript: {
				data: pacScript
			}
		};
		api.proxy.settings.set(
			{ value: config, scope: "regular" },
			function () {
				if (api.runtime.lastError) {
					Debug.error("updateChromeProxyConfig failed with ", api.runtime.lastError);
				}
			});
	}

	private static generateChromePacScript(): string {
		//let settings = Settings.current;
		let settingsActive = Settings.active;

		let profileType = settingsActive.activeProfile.profileType;
		let resultCurrentProxyServer = this.convertActiveProxyServer(settingsActive.currentProxyServer);

		let compiledRules = settingsActive.activeProfile.compiledRules;
		let compiledRules_WhitelistRules = this.regexHostArrayToString(compiledRules.WhitelistRules).join(",");
		let compiledRules_Rules = this.regexHostArrayToString(compiledRules.Rules).join(",");
		let compiledRules_WhitelistSubscriptionRules = this.regexHostArrayToString(compiledRules.WhitelistSubscriptionRules).join(",");
		let compiledRules_SubscriptionRules = this.regexHostArrayToString(compiledRules.SubscriptionRules).join(",");

		let pacTemplateString = `
const compiledRules = {
	/** User defined whitelist rules. P2 */
	WhitelistRules: [${compiledRules_WhitelistRules}],
	/** User defined rules. P1 */
	Rules: [${compiledRules_Rules}],
	/** Subscription whitelist rules. P3  */
	WhitelistSubscriptionRules: [${compiledRules_WhitelistSubscriptionRules}],
	/** Subscription rules. P4 */
	SubscriptionRules: [${compiledRules_SubscriptionRules}]
};
const SmartProfileType = {
	Direct: ${SmartProfileType.Direct},
	SystemProxy: ${SmartProfileType.SystemProxy},
	SmartRules: ${SmartProfileType.SmartRules},
	AlwaysEnabledBypassRules: ${SmartProfileType.AlwaysEnabledBypassRules},
	IgnoreFailureRules: ${SmartProfileType.IgnoreFailureRules},
}
const CompiledProxyRuleType = {
	RegexHost: ${CompiledProxyRuleType.RegexHost},
	RegexUrl: ${CompiledProxyRuleType.RegexUrl},
	Exact: ${CompiledProxyRuleType.Exact},
	SearchUrl: ${CompiledProxyRuleType.SearchUrl},
	SearchDomain: ${CompiledProxyRuleType.SearchDomain},
	SearchDomainSubdomain: ${CompiledProxyRuleType.SearchDomainSubdomain},
	SearchDomainAndPath: ${CompiledProxyRuleType.SearchDomainAndPath},
	SearchDomainSubdomainAndPath: ${CompiledProxyRuleType.SearchDomainSubdomainAndPath},
	SearchDomainSubdomainList: ${CompiledProxyRuleType.SearchDomainSubdomainList}
}
const activeProfileType = +'${profileType}';
const currentProxyServer = ${JSON.stringify(resultCurrentProxyServer)};
const resultDirect = "DIRECT";
const resultSystem = "SYSTEM";
const verboseDiagnostics = ${(DiagDebug?.enabled == true)}; // set to true for verbose logs using chrome flag. https://support.google.com/chrome/a/answer/6271171?hl=en#zippy=%2Cview-network-data%2Cget-network-logs
// -------------------------
// required PAC function that will be called to determine
// if a proxy should be used.
function FindProxyForURL(url, host, noDiagnostics) {
	if (verboseDiagnostics && !noDiagnostics) {
		let finalResult = FindProxyForURL(url, host, true);
		alert('SmartProxy-FindProxyForURL-Result=' + finalResult + '; host=' + host + '; url=' + url + '; activeProfile=' + activeProfileType);
		return finalResult;
	}

	if (activeProfileType == SmartProfileType.SystemProxy)
		return resultSystem;

	if (activeProfileType == SmartProfileType.Direct || !host)
		return resultDirect;

	host = host.toLowerCase();

	// applying ProxyPerOrigin
	// is not applicable for Chromium

	// correcting 'host' because it doesn't include port number
	const hostAndPort = extractHostFromUrl(url)?.toLowerCase() || host;

	if (activeProfileType == SmartProfileType.AlwaysEnabledBypassRules) {

		// user proxy rules -> force proxy (override any bypass)
		let userMatchedRule = findMatchedUrlInRules(url, host, hostAndPort, compiledRules.Rules);
		if (userMatchedRule) {
			return makeResultForAlwaysEnabledForced(userMatchedRule)
		}

		// user whitelist rules -> bypass proxy
		let userWhitelistMatchedRule = findMatchedUrlInRules(url, host, hostAndPort, compiledRules.WhitelistRules)
		if (userWhitelistMatchedRule) {
			return resultDirect;
		}

		// subscription rules -> force proxy (override any bypass)
		let subMatchedRule = findMatchedUrlInRules(url, host, hostAndPort, compiledRules.SubscriptionRules);
		if (subMatchedRule) {
			return makeResultForAlwaysEnabledForced(subMatchedRule)
		}

		// subscription whitelist rules -> bypass proxy
		let subWhitelistMatchedRule = findMatchedUrlInRules(url, host, hostAndPort, compiledRules.WhitelistSubscriptionRules)
		if (subWhitelistMatchedRule) {
			return resultDirect;
		}

		//** Always Enabled is forced by a rule, so other rules can't skip it */
		function makeResultForAlwaysEnabledForced(matchedRule) {

			if (matchedRule.proxy)
				// this rule has its own proxy setup
				return matchedRule.proxy;
			return currentProxyServer;
		}

		// no rule is matched, going with proxy
		return currentProxyServer;
	}

	if (activeProfileType == SmartProfileType.SmartRules) {

		// user whitelist rules/ don't apply proxy
		let userWhitelistMatchedRule = findMatchedUrlInRules(url, host, hostAndPort, compiledRules.WhitelistRules)
		if (userWhitelistMatchedRule) {
			return makeResultForWhitelistRule(userWhitelistMatchedRule);
		}

		// user rules/ apply proxy
		let userMatchedRule = findMatchedUrlInRules(url, host, hostAndPort, compiledRules.Rules);
		if (userMatchedRule) {
			return makeResultForMatchedRule(userMatchedRule);
		}

		// subscription whitelist rules/ don't apply proxy
		let subWhitelistMatchedRule = findMatchedUrlInRules(url, host, hostAndPort, compiledRules.WhitelistSubscriptionRules)
		if (subWhitelistMatchedRule) {
			return makeResultForWhitelistRule(subWhitelistMatchedRule);
		}

		// subscription rules/ apply proxy
		let subMatchedRule = findMatchedUrlInRules(url, host, hostAndPort, compiledRules.SubscriptionRules);
		if (subMatchedRule) {
			return makeResultForMatchedRule(subMatchedRule);
		}

		/**
		 * Generate result for matched whitelist rule
		 */
		function makeResultForWhitelistRule() {
			return resultDirect;
		}

		/**
		 * Generate result for matched proxy rule
		 */
		function makeResultForMatchedRule(matchedRule) {
			if (matchedRule.proxy)
				// this rule has its own proxy setup
				return matchedRule.proxy;
			return currentProxyServer;
		}
	}

	if (activeProfileType == SmartProfileType.IgnoreFailureRules) {
		// NOTE: this is not a proxy profile, it is used elsewhere
		// No logic is needed here
	}

	// let the browser decide
	return "";
}

function findMatchedUrlInRules(searchUrl, host, hostAndPort, rules) {
	if (searchUrl == null || rules == null || rules.length == 0)
		return null;

	let schemaLessUrlLowerCase = null;
	let lowerCaseUrl = searchUrl.toLowerCase();
	const expandedIPv6 = expandIPv6(host);

	try {
		for (let rule of rules) {

			switch (rule.compiledRuleType) {
				case CompiledProxyRuleType.SearchDomainSubdomainList:

					if (hasDomain(rule.domainList, host))
						return rule;
					break;

				case CompiledProxyRuleType.SearchDomainSubdomain:

					// domain
					if (host == rule.search)
						return rule;

					// subdomains
					if (host.endsWith('.' + rule.search))
						return rule;

					break;

				case CompiledProxyRuleType.SearchDomainSubdomainAndPath:
					{
						schemaLessUrlLowerCase ??= removeSchemaFromUrl(lowerCaseUrl);
						if (schemaLessUrlLowerCase == null)
							continue;

						if (schemaLessUrlLowerCase.startsWith(rule.search))
							return rule;

						rule.searchHost ??= extractHostFromInvalidUrl(rule.search);
						if (rule.searchHost == null)
							continue;

						// should be the same
						if (rule.searchHost != host && !host.endsWith('.' + rule.searchHost))
							continue;

						// after this state, we are sure that the url is for the same domain, now just checking the path

						// subdomains
						if (schemaLessUrlLowerCase.includes('.' + rule.search))
							return rule;
						break;
					}

				case CompiledProxyRuleType.SearchDomainAndPath:

					schemaLessUrlLowerCase ??= removeSchemaFromUrl(lowerCaseUrl);
					if (schemaLessUrlLowerCase == null)
						continue;

					if (schemaLessUrlLowerCase.startsWith(rule.search))
						return rule;

					break;

				case CompiledProxyRuleType.SearchUrl:

					if (lowerCaseUrl.startsWith(rule.search))
						return rule;
					break;

				case CompiledProxyRuleType.RegexUrl:
					// Using original url with case sensitivity
					if (rule.regex.test(searchUrl))
						return rule;
					break;

				case CompiledProxyRuleType.RegexHost:
					
					if (rule.regex.test(host))
						return rule;
					// the IP rules only match the expanded form
					if (expandedIPv6 != null && rule.regex.test(expandedIPv6))
						return rule;
					break;

				case CompiledProxyRuleType.SearchDomain:

					if (rule.search == host)
						return rule;
					break;

				case CompiledProxyRuleType.Exact:

					if (lowerCaseUrl == rule.search)
						return rule;
					break;
			}
		}

		// reaching this point nothing is matched
		// if host has custom port number we need to check again
		if (host != hostAndPort) {
			host = hostAndPort;
			
			for (let rule of rules) {

				// NOTE: Only rules that work on hostName should be checked, others can be ignored
				switch (rule.compiledRuleType) {

					case CompiledProxyRuleType.SearchDomainSubdomainList:

						if (hasDomain(rule.domainList, host))
							return rule;
						break;

					case CompiledProxyRuleType.SearchDomainSubdomain:

						// domain
						if (host == rule.search)
							return rule;

						// subdomains
						if (host.endsWith('.' + rule.search))
							return rule;

						break;

					case CompiledProxyRuleType.SearchDomainSubdomainAndPath:
						{
							schemaLessUrlLowerCase ??= removeSchemaFromUrl(lowerCaseUrl);
							if (schemaLessUrlLowerCase == null) {
								continue;
							}
							if (schemaLessUrlLowerCase.startsWith(rule.search))
								return rule;

							rule.searchHost ??= extractHostFromInvalidUrl(rule.search);
							if (rule.searchHost == null)
								continue;

							// should be the same
							if (rule.searchHost != host && !host.endsWith('.' + rule.searchHost))
								continue;

							// after this state, we are sure that the url is for the same domain, now just checking the path

							// subdomains
							if (schemaLessUrlLowerCase.includes('.' + rule.search))
								return rule;
							break;
						}

					case CompiledProxyRuleType.RegexHost:

						if (rule.regex.test(host))
							return rule;
						break;

					case CompiledProxyRuleType.SearchDomain:

						if (rule.search == host)
							return rule;
						break;

					case CompiledProxyRuleType.Exact:
					case CompiledProxyRuleType.RegexUrl:
					case CompiledProxyRuleType.SearchUrl:
					case CompiledProxyRuleType.SearchDomainAndPath:
						break;
				}
			}
		}

	} catch (e) {
		console.warn('SmartProxy> findMatchForUrl failed for ' + lowerCaseUrl, e);
	}
	return null;
}

/** Is the host or one of its parent domains in the list */
function hasDomain(domains, host) {
	while (!domains.has(host)) {
		const dotIndex = host.indexOf('.');
		if (dotIndex < 0)
			return false;
		host = host.substring(dotIndex + 1);
	}
	return true;
}

/** Returns the 8 groups of 4 digits, or null if the host is not IPv6. Same as 'Utils.expandIPv6ToGroups' */
function expandIPv6(host) {
	if (!host || !host.includes(':') || host.includes('.'))
		return null;

	const parts = host.replace('[', '').replace(']', '').split('::');
	const left = parts[0].split(':').filter(Boolean);
	const right = (parts[1] || '').split(':').filter(Boolean);
	const missing = 8 - left.length - right.length;
	if (missing < 0)
		return null;

	return left.concat(new Array(missing).fill('0'), right).map(group => group.padStart(4, '0')).join(':');
}
function removeSchemaFromUrl(url) {
	if (url == null)
		return url;
	const schemaSep = '://';
	let index = url.indexOf(schemaSep);
	if (index > -1)
		return url.substring(index + schemaSep.length, url.length);
	else
		return url;
}
function extractHostFromInvalidUrl(url) {
	try {
		if (!url.includes(":/"))
			url = 'http://' + url;

		return extractHostFromUrl(url);
	}
	catch (e) { return null; }
}
function extractHostFromUrl(url) {
	// Unescaped RegEx (/^(?:\w)*\:\/\/([^\/?#]+)(?:[\/?#]|$)/i);
	const extractPattern = (/^(?:\\w)*\\:\\/\\/([^\\/?#]+)(?:[\\/?#]|$)/i);

	const match = extractPattern.exec(url);
	if (!match) {
		return null;
	}
	const [, host] = match;
	return host;
}`;
		return pacTemplateString;
	};

	private static convertActiveProxyServer(proxyServer: ProxyServer): string {
		const resultDirect = "DIRECT";

		// invalid active proxy server
		if (!proxyServer || !proxyServer.host || !proxyServer.protocol || !proxyServer.port)
			return resultDirect;

		switch (proxyServer.protocol) {
			case "HTTP":
				return `PROXY ${proxyServer.host}:${proxyServer.port}`;

			case "HTTPS":
				return `HTTPS ${proxyServer.host}:${proxyServer.port}`;

			case "SOCKS4":
				return `SOCKS4 ${proxyServer.host}:${proxyServer.port}`;

			case "SOCKS5":
				return `SOCKS5 ${proxyServer.host}:${proxyServer.port}`;
		}

		// invalid proxy protocol
		return resultDirect;
	}

	private static regexHostArrayToString(compiledRules: CompiledProxyRule[]) {
		let compiledRulesAsStringArray = [];
		for (let index = 0; index < compiledRules.length; index++) {
			let rule = compiledRules[index];

			if (rule.domainList) {
				// can be a very long list, a single string keeps the script small
				const domains = Array.from(rule.domainList, domain => escape(domain)).join(',');
				compiledRulesAsStringArray.push(`{domainList:new Set('${domains}'.split(',').map(unescape)),compiledRuleType:${rule.compiledRuleType}}`);
				continue;
			}

			let search: string;
			if (rule.search) {
				search = `unescape('${escape(rule.search)}')`;
			}
			else
				search = 'null';
			let regex = rule.regex ? this.regexToAsciiString(rule.regex) : 'null';

			if (rule.proxy) {
				compiledRulesAsStringArray.push(`{search:${search},regex:${regex},compiledRuleType:${rule.compiledRuleType},proxy:${JSON.stringify(this.convertActiveProxyServer(rule.proxy))}}`);
			} else {
				compiledRulesAsStringArray.push(`{search:${search},regex:${regex},compiledRuleType:${rule.compiledRuleType}}`);
			}
		}
		return compiledRulesAsStringArray;
	}

	/** The PAC script should only have ASCII characters, the others are converted to `\uXXXX` */
	private static regexToAsciiString(regex: RegExp): string {
		// the escaped pairs are matched first, because the backslash of an escaped non-ASCII character should be dropped
		return regex.toString().replace(/\\[\x00-\x7F]|\\?([^\x00-\x7F])/g, (match, char) =>
			char ? '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0') : match);
	}
}