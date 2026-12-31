/*
 * This file is part of SmartProxy <https://github.com/salarcode/SmartProxy>,
 * Copyright (C) 2023 Salar Khalilzadeh <salar2k@gmail.com>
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
import { Debug } from "../lib/Debug";
import { ProxyRuleType, CompiledProxyRule, ProxyRule, CompiledProxyRuleType, SubscriptionProxyRule, CompiledProxyRuleSource, CompiledProxyRulesInfo, CompiledProxyRulesMatchedSource, ProxyRuleSpecialProxyServer, SmartProfileBase } from "./definitions";
import { Utils } from "../lib/Utils";
import { SettingsOperation } from "./SettingsOperation";
import { api } from "../lib/environment";

/** Finds the host or one of its parent domains in the list, and returns a rule only for that domain */
function findDomainInList(rule: CompiledProxyRule, host: string): CompiledProxyRule | null {
	while (!rule.domainList.has(host)) {
		const dotIndex = host.indexOf('.');
		if (dotIndex < 0)
			return null;
		host = host.substring(dotIndex + 1);
	}

	const domainRule = new CompiledProxyRule();
	domainRule.compiledRuleType = CompiledProxyRuleType.SearchDomainSubdomain;
	domainRule.compiledRuleSource = rule.compiledRuleSource;
	domainRule.whiteList = rule.whiteList;
	domainRule.search = host;
	return domainRule;
}

export class ProxyRules {
	/** `*.example.com` rules of SwitchyOmega are imported as `(?:^|\.)example\.com$` */
	private static readonly domainRegex = /^\(\?:\^\|\\\.\)((?:[\w-]|\\\.)+)\$$/;

	/** Returns null for an invalid regex, one invalid rule should not break all the others */
	private static createRegex(pattern: string, flags?: string): RegExp | null {
		try {
			return new RegExp(pattern, flags);
		} catch (e) {
			Debug.warn(`Failed to compile the regex rule ${pattern}`, e);
			return null;
		}
	}

	public static compileRules(profile: SmartProfileBase, proxyRules: ProxyRule[]): {
		compiledList: CompiledProxyRule[],
		compiledWhiteList: CompiledProxyRule[]
	} {
		if (!proxyRules)
			return;

		let compiledList: CompiledProxyRule[] = [];
		let compiledWhiteList: CompiledProxyRule[] = [];

		for (let i = 0; i < proxyRules.length; i++) {
			const rule = proxyRules[i];

			if (!rule.enabled)
				continue;

			let newCompiled = new CompiledProxyRule();

			newCompiled.ruleId = rule.ruleId;
			newCompiled.whiteList = rule.whiteList;
			newCompiled.noProxyPerOrigin = rule.noProxyPerOrigin;
			newCompiled.hostName = rule.hostName;
			newCompiled.proxy = rule.proxy;
			if (rule.proxyServerId == ProxyRuleSpecialProxyServer.DefaultGeneral) {
				newCompiled.proxy = null;
			} else if (rule.proxyServerId == ProxyRuleSpecialProxyServer.ProfileProxy) {
				if (profile.profileProxyServerId) {
					// the proxy is derived from profile
					let profileProxy = SettingsOperation.findProxyServerById(profile.profileProxyServerId);
					if (profileProxy) {
						newCompiled.proxy = profileProxy;
					}
				}
			}

			newCompiled.compiledRuleSource = CompiledProxyRuleSource.Rules;

			switch (rule.ruleType) {
				case ProxyRuleType.Exact:
					newCompiled.search = rule.ruleExact.toLowerCase();
					newCompiled.compiledRuleType = CompiledProxyRuleType.Exact;
					break;

				case ProxyRuleType.DomainSubdomain:
					newCompiled.search = rule.ruleSearch.toLowerCase();
					newCompiled.compiledRuleType = CompiledProxyRuleType.SearchDomainSubdomain;
					break;

				case ProxyRuleType.MatchPatternHost:
					{
						let regex = Utils.matchPatternToRegExp(rule.rulePattern, false, true);
						if (regex == null)
							continue;
						newCompiled.regex = regex;
						newCompiled.compiledRuleType = CompiledProxyRuleType.RegexHost;
					}
					break;

				case ProxyRuleType.MatchPatternUrl:
					{
						let regex = Utils.matchPatternToRegExp(rule.rulePattern, true, false);
						if (regex == null)
							continue;
						newCompiled.regex = regex;
						newCompiled.compiledRuleType = CompiledProxyRuleType.RegexUrl;
					}
					break;

				case ProxyRuleType.RegexHost:
					{
						// This simple construction is good enough. TODO: This ^(?:)$ is not needed?
						newCompiled.regex = ProxyRules.createRegex(rule.ruleRegex, "i");
						if (newCompiled.regex == null)
							continue;
						newCompiled.compiledRuleType = CompiledProxyRuleType.RegexHost;
					}
					break;

				case ProxyRuleType.RegexUrl:
					{
						// This simple construction is good enough. TODO: This ^(?:)$ is not needed?
						newCompiled.regex = ProxyRules.createRegex(rule.ruleRegex);
						if (newCompiled.regex == null)
							continue;
						newCompiled.compiledRuleType = CompiledProxyRuleType.RegexUrl;
					}
					break;

				case ProxyRuleType.DomainExact:
					newCompiled.search = rule.ruleSearch.toLowerCase();
					newCompiled.compiledRuleType = CompiledProxyRuleType.SearchDomain;
					break;

				case ProxyRuleType.DomainAndPath:
					newCompiled.search = rule.ruleSearch.toLowerCase();
					newCompiled.compiledRuleType = CompiledProxyRuleType.SearchDomainAndPath;
					break;

				case ProxyRuleType.DomainSubdomainAndPath:
					newCompiled.search = rule.ruleSearch.toLowerCase();
					newCompiled.compiledRuleType = CompiledProxyRuleType.SearchDomainSubdomainAndPath;
					break;

				case ProxyRuleType.SearchUrl:
					newCompiled.search = rule.ruleSearch.toLowerCase();
					newCompiled.compiledRuleType = CompiledProxyRuleType.SearchUrl;
					break;

				case ProxyRuleType.IpCidrNotation:
					{
						let regex = Utils.ipCidrNotationToRegExp(rule.ruleSearch, rule.rulePattern);
						if (regex == null) {
							Debug.warn(`Failed to compile CIDR rule ${rule.ruleSearch}/${rule.rulePattern} to regex`, rule);
							continue;
						}
						newCompiled.regex = regex;
						newCompiled.compiledRuleType = CompiledProxyRuleType.RegexHost;
					}
					break;

				default:
					continue;
			}
			if (rule.whiteList) {
				compiledWhiteList.push(newCompiled);
			}
			else
				compiledList.push(newCompiled);
		}

		return {
			compiledList,
			compiledWhiteList
		};
	}

	public static compileRulesSubscription(rules: SubscriptionProxyRule[], markAsWhitelisted: boolean = null): CompiledProxyRule[] {
		if (!rules)
			return [];

		const createCompiled = (ruleType: CompiledProxyRuleType) => {
			let newCompiled = new CompiledProxyRule();
			newCompiled.compiledRuleSource = CompiledProxyRuleSource.Subscriptions;
			newCompiled.compiledRuleType = ruleType;

			if (markAsWhitelisted === true)
				newCompiled.whiteList = true;
			return newCompiled;
		};

		let compiledList: CompiledProxyRule[] = [];
		// Most of the rules are only a domain, these are compiled to a single rule.
		// The order is not important because the subscription rules don't have their own proxy.
		const domains = new Set<string>();

		for (const rule of rules) {

			let regex: RegExp;

			switch (rule.importedRuleType) {
				case CompiledProxyRuleType.RegexHost:
					const domain = ProxyRules.domainRegex.exec(rule.regex)?.[1];
					if (domain) {
						// searching the domain has the same result and is much faster
						domains.add(domain.replace(/\\/g, '').toLowerCase());
						continue;
					}

					regex = ProxyRules.createRegex(rule.regex, "i");
					if (regex == null)
						continue;
					break;

				case CompiledProxyRuleType.RegexUrl:
					regex = ProxyRules.createRegex(rule.regex);
					if (regex == null)
						continue;
					break;

				case CompiledProxyRuleType.SearchDomainSubdomain:
					if (rule.search != null)
						domains.add(rule.search.toLowerCase());
					continue;

				case CompiledProxyRuleType.Exact:
				case CompiledProxyRuleType.SearchUrl:
				case CompiledProxyRuleType.SearchDomain:
				case CompiledProxyRuleType.SearchDomainAndPath:
				case CompiledProxyRuleType.SearchDomainSubdomainAndPath:
					break;

				default:
					Debug.error('compileRulesSubscription: Invalid importedRuleType of ' + rule.importedRuleType);
					continue;
			}

			let newCompiled = createCompiled(rule.importedRuleType);
			newCompiled.search = rule.search?.toLowerCase();
			newCompiled.regex = regex;
			compiledList.push(newCompiled);
		}

		if (domains.size) {
			let domainsRule = createCompiled(CompiledProxyRuleType.SearchDomainSubdomainList);
			domainsRule.domainList = domains;
			compiledList.unshift(domainsRule);
		}

		return compiledList;
	}

	public static findMatchedDomainListInRulesInfo(domainList: string[], compiledRules: CompiledProxyRulesInfo): {
		compiledRule: CompiledProxyRule,
		matchedRuleSource: CompiledProxyRulesMatchedSource
	}[] {
		let result = [];
		for (const domain of domainList) {

			let matchResult = ProxyRules.findMatchedDomainInRulesInfo(domain, compiledRules);
			result.push(matchResult);
		}

		return result;
	}

	public static findMatchedDomainInRulesInfo(searchDomain: string, compiledRules: CompiledProxyRulesInfo): {
		compiledRule: CompiledProxyRule,
		matchedRuleSource: CompiledProxyRulesMatchedSource
	} | null {
		let url = searchDomain.toLowerCase();
		if (!url.includes(":/"))
			url = "http://" + url;

		return ProxyRules.findMatchedUrlInRulesInfo(url, compiledRules);
	}

	public static findMatchedUrlInRulesInfo(searchUrl: string, compiledRules: CompiledProxyRulesInfo): {
		compiledRule: CompiledProxyRule,
		matchedRuleSource: CompiledProxyRulesMatchedSource
	} | null {
		// user whitelist rules (skip proxy)
		let userWhitelistMatchedRule = ProxyRules.findMatchedUrlInRules(searchUrl, compiledRules.WhitelistRules)
		if (userWhitelistMatchedRule) {
			return {
				compiledRule: userWhitelistMatchedRule,
				matchedRuleSource: CompiledProxyRulesMatchedSource.WhitelistRules
			};
		}

		// user proxy rules (apply proxy)
		let userMatchedRule = ProxyRules.findMatchedUrlInRules(searchUrl, compiledRules.Rules);
		if (userMatchedRule) {
			return {
				compiledRule: userMatchedRule,
				matchedRuleSource: CompiledProxyRulesMatchedSource.Rules
			};
		}

		// subscription whitelist rules (skip proxy)
		let subWhitelistMatchedRule = ProxyRules.findMatchedUrlInRules(searchUrl, compiledRules.WhitelistSubscriptionRules)
		if (subWhitelistMatchedRule) {
			return {
				compiledRule: subWhitelistMatchedRule,
				matchedRuleSource: CompiledProxyRulesMatchedSource.WhitelistSubscriptionRules
			};
		}

		// subscription proxy rules (apply proxy)
		let subMatchedRule = ProxyRules.findMatchedUrlInRules(searchUrl, compiledRules.SubscriptionRules);
		if (subMatchedRule) {
			return {
				compiledRule: subMatchedRule,
				matchedRuleSource: CompiledProxyRulesMatchedSource.SubscriptionRules
			};
		}

		return null;
	}

	/**
	 * Same as `findMatchedUrlInRulesInfo`, but in the order of the AlwaysEnabled profile:
	 * proxy rules are checked before whitelist rules, because there they force the proxy and override any bypass.
	 * Keep this in the same order as the AlwaysEnabled profile in the proxy engine.
	 */
	public static findMatchedUrlInRulesInfoForAlwaysEnabled(searchUrl: string, compiledRules: CompiledProxyRulesInfo): {
		compiledRule: CompiledProxyRule,
		matchedRuleSource: CompiledProxyRulesMatchedSource
	} | null {
		// user proxy rules (force proxy)
		let userMatchedRule = ProxyRules.findMatchedUrlInRules(searchUrl, compiledRules.Rules);
		if (userMatchedRule) {
			return {
				compiledRule: userMatchedRule,
				matchedRuleSource: CompiledProxyRulesMatchedSource.Rules
			};
		}

		// user whitelist rules (bypass proxy)
		let userWhitelistMatchedRule = ProxyRules.findMatchedUrlInRules(searchUrl, compiledRules.WhitelistRules)
		if (userWhitelistMatchedRule) {
			return {
				compiledRule: userWhitelistMatchedRule,
				matchedRuleSource: CompiledProxyRulesMatchedSource.WhitelistRules
			};
		}

		// subscription proxy rules (force proxy)
		let subMatchedRule = ProxyRules.findMatchedUrlInRules(searchUrl, compiledRules.SubscriptionRules);
		if (subMatchedRule) {
			return {
				compiledRule: subMatchedRule,
				matchedRuleSource: CompiledProxyRulesMatchedSource.SubscriptionRules
			};
		}

		// subscription whitelist rules (bypass proxy)
		let subWhitelistMatchedRule = ProxyRules.findMatchedUrlInRules(searchUrl, compiledRules.WhitelistSubscriptionRules)
		if (subWhitelistMatchedRule) {
			return {
				compiledRule: subWhitelistMatchedRule,
				matchedRuleSource: CompiledProxyRulesMatchedSource.WhitelistSubscriptionRules
			};
		}

		return null;
	}

	public static findMatchedDomainRule(searchDomain: string, rules: CompiledProxyRule[]): CompiledProxyRule | null {
		let url = searchDomain.toLowerCase();
		if (!url.includes(":/"))
			url = "http://" + url;

		return ProxyRules.findMatchedUrlInRules(url, rules);
	}

	public static findMatchedUrlInRules(searchUrl: string, rules: CompiledProxyRule[]): CompiledProxyRule | null {
		if (rules == null || rules.length == 0)
			return null;

		let domainHostLowerCase: string;
		let schemaLessUrlLowerCase: string;
		let normalizedHost: string;
		let lowerCaseUrl = searchUrl.toLowerCase();

		try {
			for (let rule of rules) {

				switch (rule.compiledRuleType) {
					case CompiledProxyRuleType.SearchDomainSubdomainList:

						if (domainHostLowerCase == null) {
							domainHostLowerCase = Utils.extractHostNameFromUrl(lowerCaseUrl);
							if (domainHostLowerCase == null) {
								continue;
							}
						}
						const domainRule = findDomainInList(rule, domainHostLowerCase);
						if (domainRule)
							return domainRule;
						break;

					case CompiledProxyRuleType.SearchDomainSubdomain:

						if (domainHostLowerCase == null) {
							domainHostLowerCase = Utils.extractHostNameFromUrl(lowerCaseUrl);
							if (domainHostLowerCase == null) {
								continue;
							}
						}
						// domain
						if (domainHostLowerCase == rule.search)
							return rule;

						// subdomains
						if (domainHostLowerCase.endsWith('.' + rule.search))
							return rule;

						break;

					case CompiledProxyRuleType.SearchDomainSubdomainAndPath:

						if (schemaLessUrlLowerCase == null) {
							schemaLessUrlLowerCase = Utils.removeSchemaFromUrl(lowerCaseUrl);
							if (schemaLessUrlLowerCase == null) {
								continue;
							}
						}
						if (schemaLessUrlLowerCase.startsWith(rule.search))
							return rule;

						// checked first because parsing the host of the rule is slow
						if (!schemaLessUrlLowerCase.includes('.' + rule.search))
							continue;

						let ruleSearchHost = Utils.extractHostNameFromInvalidUrl(rule.search);
						if (ruleSearchHost == null)
							continue;

						if (domainHostLowerCase == null) {
							domainHostLowerCase = Utils.extractHostNameFromUrl(lowerCaseUrl);
							if (domainHostLowerCase == null) {
								continue;
							}
						}

						// should be the same
						if (ruleSearchHost != domainHostLowerCase && !domainHostLowerCase.endsWith('.' + ruleSearchHost))
							continue;

						// the url is for the same domain and has the path
						return rule;

					case CompiledProxyRuleType.SearchDomainAndPath:

						if (schemaLessUrlLowerCase == null) {
							schemaLessUrlLowerCase = Utils.removeSchemaFromUrl(lowerCaseUrl);
							if (schemaLessUrlLowerCase == null) {
								continue;
							}
						}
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

						if (domainHostLowerCase == null) {
							domainHostLowerCase = Utils.extractHostNameFromUrl(lowerCaseUrl);
							if (domainHostLowerCase == null) {
								continue;
							}
						}

						if (rule.regex.test(domainHostLowerCase))
							return rule;

						// the IP rules only match the normalized form
						normalizedHost ??= Utils.normalizeIpForMatching(domainHostLowerCase);
						if (normalizedHost != null && normalizedHost !== domainHostLowerCase && rule.regex.test(normalizedHost))
							return rule;
						break;

					case CompiledProxyRuleType.SearchDomain:

						if (domainHostLowerCase == null) {
							domainHostLowerCase = Utils.extractHostNameFromUrl(lowerCaseUrl);
							if (domainHostLowerCase == null) {
								continue;
							}
						}
						if (rule.search == domainHostLowerCase)
							return rule;
						break;

					case CompiledProxyRuleType.Exact:

						if (lowerCaseUrl == rule.search)
							return rule;
						break;
				}
			}

			// if we have reached here no rule matched, but we might have a rule with domain and port
			// if we had a rule with domain, we need to check for port as well
			if (domainHostLowerCase != null) {
				let domainHostWithPort = Utils.extractHostFromUrl(lowerCaseUrl);

				if (domainHostWithPort != domainHostLowerCase) {

					// host has port part, doing a recheck
					domainHostLowerCase = domainHostWithPort;

					for (let rule of rules) {

						// NOTE: Only rules that work on hostName should be checked, others can be ignored
						switch (rule.compiledRuleType) {

							case CompiledProxyRuleType.SearchDomainSubdomainList:

								const domainRule = findDomainInList(rule, domainHostLowerCase);
								if (domainRule)
									return domainRule;
								break;

							case CompiledProxyRuleType.SearchDomainSubdomain:

								// domain
								if (domainHostLowerCase == rule.search)
									return rule;

								// subdomains
								if (domainHostLowerCase.endsWith('.' + rule.search))
									return rule;

								break;

							case CompiledProxyRuleType.SearchDomainSubdomainAndPath:

								if (schemaLessUrlLowerCase == null) {
									schemaLessUrlLowerCase = Utils.removeSchemaFromUrl(lowerCaseUrl);
									if (schemaLessUrlLowerCase == null) {
										continue;
									}
								}
								if (schemaLessUrlLowerCase.startsWith(rule.search))
									return rule;

								// checked first because parsing the host of the rule is slow
								if (!schemaLessUrlLowerCase.includes('.' + rule.search))
									continue;

								let ruleSearchHost = Utils.extractHostFromInvalidUrl(rule.search);
								if (ruleSearchHost == null)
									continue;

								// should be the same
								if (ruleSearchHost != domainHostLowerCase && !domainHostLowerCase.endsWith('.' + ruleSearchHost))
									continue;

								// the url is for the same domain and has the path
								return rule;

							case CompiledProxyRuleType.RegexHost:

								// the normalized form doesn't have the port, so it is already checked
								if (rule.regex.test(domainHostLowerCase))
									return rule;
								break;

							case CompiledProxyRuleType.SearchDomain:

								if (rule.search == domainHostLowerCase)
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
			}
		} catch (e) {
			Debug.warn(`findMatchForUrl failed for ${searchUrl}`, e);
		}
		return null;
	}

	public static validateRule(rule: ProxyRule): {
		success: boolean, exist?: boolean, message?: string,
		result?: any
	} {
		if (rule.hostName) {
			if (!Utils.isNotInternalHostName(rule.hostName)) {
				// 'source' is not valid '${rule.source}
				return { success: false, message: api.i18n.getMessage("settingsRuleSourceInvalidFormat").replace("{0}", rule.hostName) };
			}
		}

		if (!rule.rule)
			// Rule doesn't have pattern defined
			return { success: false, message: api.i18n.getMessage("settingsRulePatternIsEmpty") };

		if (rule["enabled"] == null)
			rule.enabled = true;

		return { success: true };
	}
}
