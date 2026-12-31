/*
 * This file is part of SmartProxy <https://github.com/salarcode/SmartProxy>,
 * Copyright (C) 2024 Salar Khalilzadeh <salar2k@gmail.com>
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
import { Utils } from './Utils';
import { api } from './environment';
import {
	IExternalRulesConfig,
	ExternalRulesFormat,
	SubscriptionProxyRule,
	ProxyRule,
	CompiledProxyRuleType,
	ImportedProxyRule,
} from '../core/definitions';
import { ProxyEngineSpecialRequests } from '../core/ProxyEngineSpecialRequests';
import * as ruleImporterSwitchyScript from './RuleImporterSwitchy';

export const RuleImporter = {
	readFromServerAndImport(rulesConfig: IExternalRulesConfig, success?: Function, fail?: Function) {
		if (!rulesConfig || !rulesConfig.url) {
			if (fail) fail();
			return;
		}
		if (!success) throw 'onSuccess callback is mandatory';

		function ajaxSuccess(response: any) {
			if (!response) {
				if (fail)
					fail();
				return;
			}

			// ----
			RuleImporter.importRulesBatch(
				rulesConfig,
				response,
				null,
				false,
				null,
				(importResult: {
					success: boolean;
					message: string;
					rules: {
						whiteList: ImportedProxyRule[];
						blackList: ImportedProxyRule[];
					};
				}) => {
					if (!importResult.success) {
						if (fail) fail(importResult);
						return;
					}
					if (success) success(importResult);
				},
				(error: Error) => {
					if (fail) fail(error);
				},
			);
		}

		if (rulesConfig.applyProxy !== null)
			// mark this request as special
			ProxyEngineSpecialRequests.setSpecialUrl(rulesConfig.url, rulesConfig.applyProxy);

		let fetchRequest: RequestInit = {
			method: 'GET',
			cache: 'no-store'
		};
		if (rulesConfig.username) {
			let pass = atob(rulesConfig.password);
			fetchRequest.headers =
			{
				'Authorization': 'Basic ' + btoa(rulesConfig.username + ':' + pass)
			};
		}
		fetch(rulesConfig.url, fetchRequest)
			.then((response) => {
				if (!response.ok)
					throw new Error(`HTTP ${response.status} ${response.statusText || ''}`.trim());
				return response.text();
			})
			.then((result) => {
				// an error or login page should not replace the rules
				if (/^\s*<(!doctype|html)/i.test(result))
					throw new Error('Received an HTML page instead of the rules list');
				ajaxSuccess(result);
			})
			.catch((error) => {
				if (fail) fail(error);
			});
	},
	importRulesBatch(
		rulesConfig: IExternalRulesConfig,
		text: string | ArrayBuffer,
		file: any,
		noDuplicates: boolean,
		currentRules: ProxyRule[],
		success: Function,
		fail?: Function
	) {
		/**
		 * TODO: Remove and replace with generic version
		 */
		if (!file && !text) {
			if (fail) fail();
			return;
		}

		if (text) {
			try {
				doImport(text as string, rulesConfig);
			} catch (e) {
				if (fail) fail(e);
			}
		} else {
			let reader = new FileReader();
			reader.onerror = (event) => {
				if (fail) fail(event);
			};
			reader.onload = (event) => {
				//let textFile = event.target;
				let fileText = reader.result;

				try {
					doImport(fileText as string, rulesConfig);
				} catch (e) {
					if (fail) fail(e);
				}
			};
			reader.readAsText(file);
		}
		function doImport(text: string, rulesConfig: IExternalRulesConfig) {
			if (rulesConfig.obfuscation?.toLowerCase() == 'base64') {
				// decode base64
				text = Utils.b64DecodeUnicode(text);
			}
			// this also removes the BOM
			text = text.trim();

			let rules: {
				whiteList: ImportedProxyRule[];
				blackList: ImportedProxyRule[];
			};

			if (rulesConfig && rulesConfig.format == ExternalRulesFormat.AutoProxy) {
				text = externalAppRuleParser.AutoProxy.preprocess(text);
				if (!externalAppRuleParser.GFWList.detect(text, false)) {
					if (fail) fail();
					return;
				}
				rules = externalAppRuleParser.GFWList.parse(text);
			} else if (rulesConfig && rulesConfig.format == ExternalRulesFormat.SwitchyOmega) {
				let switchyRules = externalAppRuleParser.Switchy.parseAndCompile(text);

				if (!switchyRules || !switchyRules.compiled) {
					if (fail) fail();
					return;
				}
				let switchyLists = externalAppRuleParser.Switchy.splitByResult(switchyRules.compiled);
				rules = {
					blackList: externalAppRuleParser.Switchy.convertToProxyRule(switchyLists.proxied),
					whiteList: externalAppRuleParser.Switchy.convertToProxyRule(switchyLists.direct),
				};
			} else {
				if (fail) fail();
				return;
			}

			// ----
			if (noDuplicates) {
				if (!currentRules)
					currentRules = [];
				rules.blackList = rules.blackList || [];
				rules.whiteList = rules.whiteList || [];

				// NOTE: the key is limited to these properties because `getProxyRule` only fills these
				let getRuleKey = (rule: ProxyRule, whiteList: boolean) =>
					[rule.ruleType, rule.ruleSearch || '', rule.ruleRegex || '', !!whiteList].join('\n');
				let existingRules = new Set(currentRules.map((rule) => getRuleKey(rule, rule.whiteList)));

				function deduplicateRules(importedRules: ImportedProxyRule[], shouldBeWhiteList: boolean = false): ImportedProxyRule[] {
					// make a copy
					let uniqueRuleList: ImportedProxyRule[] = [];

					for (let importedRule of importedRules) {
						let ruleKey = getRuleKey(importedRule.getProxyRule(), shouldBeWhiteList);
						if (existingRules.has(ruleKey))
							continue;
						existingRules.add(ruleKey);

						// append imported rule
						uniqueRuleList.push(importedRule);
					}

					return uniqueRuleList;
				}

				let parsedRulesCount = rules.blackList.length + rules.whiteList.length;

				// ----
				rules.blackList = deduplicateRules(rules.blackList);
				rules.whiteList = deduplicateRules(rules.whiteList, true);

				// ----
				let finalRulesCount = rules.blackList.length + rules.whiteList.length;

				// Total ${appendedRuleCount} out of ${parsedRuleList.length} rules are appended.<br>Don't forget to save the changes.
				let message = api.i18n
					.getMessage('importerImportSuccess')
					.replace('{0}', finalRulesCount.toString())
					.replace('{1}', parsedRulesCount.toString());

				if (success) {
					// not need for any check, return straight away
					success({
						success: true,
						message: message,
						rules: rules,
					});
				}

			} else {
				// Total of {0} proxy rules and {1} white listed rules are returned.<br>Don't forget to save the changes.
				let message = api.i18n
					.getMessage('importerImportRulesSuccess')
					.replace('{0}', rules.blackList.length)
					.replace('{1}', rules.whiteList.length);

				if (success) {
					// not need for any check, return straight away
					success({
						success: true,
						message: message,
						rules: rules,
					});
				}
			}
		}
	},
	importAutoProxy(file: any, append: any, currentRules: any, success: Function, fail: Function) {
		///<summary>
		/// Parses AutoProxy rules and *JUST* uses it as a way to extract domain list to be proxyfied
		/// Does not follow the rules of AutoProxy
		///</summary>
		if (!file) {
			if (fail) fail();
			return;
		}

		let reader = new FileReader();
		reader.onerror = (event) => {
			if (fail) fail(event);
		};
		reader.onload = (event) => {
			//let textFile = event.target;
			let fileText = reader.result;

			try {
				let parsedRuleList = externalAppRuleParser.AutoProxy.parse(fileText);

				let importedRuleList = [];

				for (let parsedRule of parsedRuleList) {
					let convertResult = externalAppRuleParser.AutoProxy.convertAutoProxyRule(
						parsedRule.condition.pattern,
						parsedRule.condition.conditionType,
					);
					if (!convertResult.success) {
						//notImportedRules++;
						continue;
					}

					importedRuleList.push({ pattern: convertResult.pattern, source: convertResult.source, enabled: true });
				}

				// remove the duplicates from imported rules
				importedRuleList = Utils.removeDuplicates(importedRuleList, 'pattern');

				// rules are ready
				if (append) {
					if (!currentRules) currentRules = [];

					// make a copy
					let appendedRuleList = currentRules.slice();
					let appendedRuleCount = 0;

					for (let importedRule of importedRuleList) {
						let ruleExists = currentRules.some((rule: any) => {
							rule.pattern == importedRule.pattern;
						});
						if (ruleExists) continue;

						// append imported rule
						appendedRuleList.push(importedRule);
						appendedRuleCount++;
					}

					// Total ${appendedRuleCount} out of ${parsedRuleList.length} rules are appended.<br>Don't forget to save the changes.
					let message = api.i18n
						.getMessage('importerImportSuccess')
						.replace('{0}', appendedRuleCount.toString())
						.replace('{1}', parsedRuleList.length.toString());

					if (success) {
						// not need for any check, return straight away
						success({
							success: true,
							message: message,
							result: appendedRuleList,
						});
					}
				} else {
					// Total ${importedRuleList.length} out of ${parsedRuleList.length} rules are imported.<br>Don't forget to save the changes.
					let message = api.i18n
						.getMessage('importerImportSuccess')
						.replace('{0}', importedRuleList.length.toString())
						.replace('{1}', parsedRuleList.length.toString());

					if (success) {
						// not need for any check, return straight away
						success({
							success: true,
							message: message,
							result: importedRuleList,
						});
					}
				}
			} catch (e) {
				if (fail) fail(e);
			}
		};
		reader.readAsText(file);
	}
};

export const externalAppRuleParser = {
	// -----------------------------------------------
	/*
	-----------------------------------------------
	AutoProxy Rules, from: https://web.archive.org/web/20150318182040/https://autoproxy.org/en/Rules
	-----------------------------------------------
	
	Currently these formats are supported in rules:
	
	example.com
	Matching: http://www.example.com/foo
	Matching: http://www.google.com/search?q=www.example.com
	Not match: https://www.example.com/
	Use when example.com is a URL keyword, any http connection (notincluding https)
	
	||example.com
	Matching: http://example.com/foo
	Matching: https://subdomain.example.com/bar
	Not matching: http://www.google.com/search?q=example.com
	Match the whole domain and second-level domain no matter http or https, used when site's IP is blocked.
	
	|https://ssl.example.com
	Match all address beginning with https://ssl.example.com, used when some IP's HTTPS is specifically blocked.
	
	|http://example.com
	Match all address beginning with http://example.com, used for short domains, like URL shortening services to avoid "slow rules". Also a temporary fix for issue 117.
	
	/^https?:\/\/[^\/]+example\.com/
	Match domain including "example.com" chars, it's a regex, used when the chars are DNS poisoning keyword.
	
	@@||example.com
	The highest privilege rule, all websites matching ||example.com aren't proxied, sometimes used for websites in China mainland.
	
	!Foo bar
	Beginning with !, just for explanation.
	*/
	// -----------------------------------------------
	/*!
	 * This piece of code is from SwitchyOmega_Firefox <omega_pac.min.js>
	 * Modified to return the not generalized pattern
	 *
	 * @source   https://github.com/FelisCatus/SwitchyOmega
	 * @license  GPL3
	 */
	AutoProxy: {
		magicPrefix: 'W0F1dG9Qcm94',
		detect(text: string, acceptBase64: boolean = true): boolean {
			if (acceptBase64 && Utils.strStartsWith(text, externalAppRuleParser['AutoProxy'].magicPrefix)) {
				return true;
			} else if (Utils.strStartsWith(text, '[AutoProxy')) {
				return true;
			}
			return false;
		},
		preprocess(text: any) {
			if (Utils.strStartsWith(text, externalAppRuleParser['AutoProxy'].magicPrefix)) {
				text = Utils.b64DecodeUnicode(text);
				//text = new Buffer(text, "base64").toString("utf8");
			}
			return text;
		},
		parse(text: any, matchProfileName?: any, defaultProfileName?: any) {
			let cond, exclusive_rules: any[], line, list, normal_rules: any[], profile, source, _i, _len, _ref;
			normal_rules = [];
			exclusive_rules = [];
			_ref = text.split(/\n|\r/);
			for (_i = 0, _len = _ref.length; _i < _len; _i++) {
				line = _ref[_i];
				line = line.trim();
				if (line.length === 0 || line[0] === '!' || line[0] === '[') {
					continue;
				}
				source = line;
				profile = matchProfileName;
				list = normal_rules;
				if (line[0] === '@' && line[1] === '@') {
					profile = defaultProfileName;
					list = exclusive_rules;
					line = line.substring(2);
				}
				cond =
					line[0] === '/'
						? {
							conditionType: 'UrlRegexCondition',
							pattern: line.substring(1, line.length - 1),
						}
						: line[0] === '|'
							? line[1] === '|'
								? {
									conditionType: 'HostWildcardCondition',
									pattern: '*.' + line.substring(2),
									cleanCondition: line.substring(2),
								}
								: {
									conditionType: 'UrlWildcardCondition',
									pattern: line.substring(1) + '*',
									cleanCondition: line.substring(1),
								}
							: line.indexOf('*') < 0
								? {
									conditionType: 'KeywordCondition',
									pattern: line,
									cleanCondition: line,
								}
								: {
									conditionType: 'UrlWildcardCondition',
									pattern: 'http://*' + line + '*',
									cleanCondition: line,
								};
				list.push({
					condition: cond,
					profileName: profile,
					source: source,
				});
			}
			return exclusive_rules.concat(normal_rules);
		},
		convertAutoProxyRule(cleanCondition: any, conditionType: any) {
			/** Converts AutoProxy rule to json rules */
			let source = '';
			let pattern = '';

			switch (conditionType) {
				case 'KeywordCondition':
					// no (*) character

					// NOTE: keyword type is supported as domain name
					// it also works for https as well as http

					if (cleanCondition[0] === '.') {
						cleanCondition = cleanCondition.substring(1);
					}
					source = cleanCondition;

					if (cleanCondition.endsWith('/'))
						// no extra slash
						source = cleanCondition.substring(0, cleanCondition.length - 2);

					pattern = `*://*.${source}/*`;
					break;

				case 'HostWildcardCondition':
					if (cleanCondition[0] === '.') {
						cleanCondition = cleanCondition.substring(1);
					}
					// remove (*) chars
					cleanCondition = cleanCondition.replace(/\*/g, '');

					// remove (.) duplicates
					cleanCondition = cleanCondition.replace(/([.])\1+/g, '.');

					if (cleanCondition[0] === '.') {
						cleanCondition = cleanCondition.substring(1);
					}

					// source
					source = cleanCondition;

					if (cleanCondition.endsWith('/'))
						// no extra slash
						source = cleanCondition.substring(0, cleanCondition.length - 2);

					pattern = `*://*.${source}/*`;
					break;

				case 'UrlWildcardCondition':
					// very restricted support
					if (cleanCondition[0] === '*') {
						// no problem
						cleanCondition = cleanCondition.substring(1);
					}
					if (cleanCondition[0] === '.') {
						cleanCondition = cleanCondition.substring(1);
					}

					if (cleanCondition.indexOf('*') !== -1) {
						let cleanConditionRemMiddle = cleanCondition;

						if (cleanConditionRemMiddle.indexOf('://*.') !== -1) {
							cleanConditionRemMiddle = cleanConditionRemMiddle.replace('//*.', '://');
						}

						if (cleanConditionRemMiddle.endsWith('*')) {
							cleanCondition = cleanCondition.substring(0, cleanCondition.length - 2);
							cleanConditionRemMiddle = cleanConditionRemMiddle.substring(0, cleanCondition.length - 2);
						}

						if (cleanConditionRemMiddle.indexOf('*') !== -1) {
							// (/*/) is supported, lets remove them and check again for other rules)
							cleanConditionRemMiddle = cleanCondition.replace(/\/\*\//g, '/');

							if (cleanConditionRemMiddle.indexOf('*') !== -1) {
								// still there is some left
								// * in middle is not supported

								return {
									success: false,
								};
							}
						}
					}

					// source
					source = cleanCondition;

					if (cleanCondition.endsWith('/'))
						// no extra slash
						source = cleanCondition.substring(0, cleanCondition.length - 2);

					if (source.indexOf('://') !== -1) {
						pattern = `${source}/*`;
					} else {
						pattern = `*://*.${source}/*`;
					}

					break;

				case 'UrlRegexCondition':
					// not supported
					return {
						success: false,
					};
			}

			return {
				success: true,
				source: source,
				pattern: pattern,
				toString() {
					return `[${source} , ${pattern}]`;
				},
			};
		}
	},
	GFWList: {
		// -----------------------------------------------
		/*
		-----------------------------------------------
		AutoProxy Rules, from: https://github.com/gfwlist/gfwlist/wiki/Syntax
		-----------------------------------------------
		
		 GFWList syntax originated from ABP filters.
		
			|: Stands for matching from beginning (In URI, it's scheme): e.g.|http://example.com will match:
		
		http://example.com
		http://example.com/page
		http://example.com.co
		
		It will NOT match (replace www with any subdomain):
		
		http://www.example.com
		https://example.com/page
		https://example.com
		https://www.example.com
		https://example.com.co
		
		Same applied to |https://example.com.
		
			||: Stands for matching specific URI, in such a case, no need to write down scheme, e.g. ||example.com will match (replace www with any subdomain):
		
		http://example.com
		http://www.example.com
		https://example.com
		https://www.example.com
		
		It will NOT match:
		
		http://anotherexample.com
		https://anotherexample.com
		http://example.com.co
		https://example.com.co
		
		Note that ABP supports ||example.com/sample to block ADs in both HTTP and HTTPS, but GFWList doesn't absorb this.
		
			!: Stands for comments. Line started with ! means NOTHING. This is often useful for rules which need to be kept for future use, or statements for some purposes, examples:
		
		! Checksum: ...
		!---------
		!---
		!###
		!!
		
		Note: Any characters after ! are treated as NOTHING irrespective of how tricky, convoluted and far extended, they will NOT be parsed if in one line, but in order to keep the list sorted and regular, GFWList uses a variety of different comment styles.
		
			@@: Stands for whitelist rules. Although GFWList was designed to conform to the GFW mechanisms, it still has consideration of whitelist since sometimes there are some exceptions under special circumstances. Thus take a look at this example:
		
		.example.com
		@@|http://sub.example.com
		
		It means example.com is suffering a block while http://sub.example.com is not brought in.
		
		Imagine there is a domain example.org, it has 8 subdomains albeit 7 of them are blocked due to whatever reason, only sub.example.org is available. In such a case, rules can be written as:
		
		|http://1.example.org
		|http://2.example.org
		|http://3.example.org
		|http://4.example.org
		|http://5.example.org
		|http://6.example.org
		|http://7.example.org
		
		Granting that these above is correct, they are still not space saving. A better solution is:
		
		.example.org
		@@|http://8.example.org
		
		In stark contrast, the latter one is always better.
		
		---------------------------------------------------
		---------------------------------------------------
		In addition:

		--------
		Dot (.):
		A line starting with a dot (.) should match domain and its subdomains including the path.
		For example: ".example.com/quiz?no=1" should match the followings:
		
		http://example.com/quiz?no=1
		https://example.com/quiz?no=1&page=2
		http://www.example.com/quiz?no=1&page=2
		https://test.example.com/quiz?no=1

		Will not match:
		
		http://example.com.au/quiz?no=1
		https://example.com/quiz
		https://test.example.com/quiz

		------------
		Simple line:
		A line that has not any condition should match domain and its path.
		For example: "example.com/quiz?no=1" should match the followings:
		
		http://example.com/quiz?no=1
		https://example.com/quiz?no=1&page=2

		Will not match:
		
		http://example.com.au/quiz?no=1
		https://example.com/quiz
		https://test.example.com/quiz
		http://www.example.com/quiz?no=1&page=2
		https://test.example.com/quiz?no=1

		 */

		detect(text: string, acceptBase64: boolean = true): boolean {
			if (acceptBase64 && Utils.strStartsWith(text, externalAppRuleParser['AutoProxy'].magicPrefix)) {
				return true;
			} else if (Utils.strStartsWith(text, '[AutoProxy')) {
				return true;
			}
			return false;
		},
		parse(
			text: any,
		): {
			whiteList: SubscriptionProxyRule[];
			blackList: SubscriptionProxyRule[];
		} {
			text = text.trim();

			let whiteList: SubscriptionProxyRule[] = [];
			let blackList: SubscriptionProxyRule[] = [];

			for (var line of text.split(/\n|\r/)) {
				line = line.trim();
				if (!line[0] || line[0] == '!' || line[0] == '[')
					continue;

				var converted = externalAppRuleParser.GFWList.convertLineRegex(line);
				if (!converted)
					continue;

				if (line.startsWith('@@'))
					whiteList.push(converted);
				else
					blackList.push(converted);
			}
			return {
				whiteList: whiteList,
				blackList: blackList,
			};
		},
		convertLineRegex_OLD(
			line: string,
		): {
			regex: string;
			name: string;
			makeNameRandom: boolean;
		} {
			if (line.startsWith('@@'))
				// white-list is not handled here
				line = line.substring(2);

			if (line.startsWith('/') && line.endsWith('/')) {
				line = line.substring(1, line.length - 1);
				// this is a regex expression, doesn't need processing
				return {
					regex: line,
					name: 'Regex',
					makeNameRandom: true,
				};
			}

			line = line.replace('*', '.+').replace('?', '\\?');
			line = line.replace('(', '\\(').replace(')', '\\)');

			if (line.startsWith('||')) {
				line = line.substring(2);
				line = line.replace('.', '\\.');

				return {
					regex: `^(?:https?|ftps?|wss?):\\/\\/(?:.+\\.)?${line}(?:[?#\\\/].*)?$`,
					name: line,
					makeNameRandom: false,
				};
			}
			if (line.startsWith('|')) {
				line = line.substring(1);
				line = line.replace('.', '\\.');

				return {
					regex: `^${line}.*`,
					name: line,
					makeNameRandom: false,
				};
			}
			if (line.startsWith('.')) {
				line = line.substring(1);
				line = line.replace('.', '\\.');

				return {
					regex: `:\/\/(?:.+\\.)?${line}(?:[?#\\\/].*)?$`,
					name: line,
					makeNameRandom: false,
				};
			}
			if (line.endsWith('|')) {
				line = line.substring(0, line.length - 1);
				line = line.replace('.', '\\.');

				return {
					regex: `.*${line}$`,
					name: line,
					makeNameRandom: false,
				};
			} else {
				line = line.replace('.', '\\.');
				return {
					regex: `.*${line}(?:[.?#\\\/].*)?$`,
					name: line,
					makeNameRandom: false,
				};
			}
		},
		/** Returns null if there is nothing after the prefix, it would match everything */
		convertLineRegex(line: string): SubscriptionProxyRule | null {
			if (line.startsWith('@@'))
				// white-list is not handled here
				line = line.substring(2);

			if (/^(?:\|{0,2}|\.|\/.?)$/.test(line))
				return null;

			if (line.startsWith('/')) {
				// the last character is always dropped, same as ZeroOmega
				line = line.substring(1, line.length - 1);
				// this is a regex expression, doesn't need processing

				let rule = new ImportedProxyRule();
				rule.regex = line;
				rule.name = 'Regex-' + line.replace(/[\d\\d]*\W*/g, '') /** keeping only characters */;
				rule.importedRuleType = CompiledProxyRuleType.RegexUrl;

				return rule;
			}

			let hasSpecialChars = line.includes('*') || line.includes('(');
			// a keyword such as `google` or `.google.` is not a complete domain, it should match the start of the url like a path
			let hasPath = line.includes('/') || line.includes('?') || !line.includes('.') || line.endsWith('.');

			function rectifyRegexChars() {
				line = line.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
			}

			if (line.startsWith('||')) {
				line = line.substring(2);

				if (hasSpecialChars) {
					rectifyRegexChars();

					// the wildcards of the host should not match the path, and the port is optional
					let hostAndPath = line.replace(/^[^\/]+/, (host) => host.replace(/\.\*/g, '[^\\/?#]*') + '(?::\\d+)?');

					let rule = new ImportedProxyRule();
					rule.regex = `^(?:https?|ftps?|wss?):\\/\\/(?:[^\\/?#]+\\.)?${hostAndPath}(?:[?#\\\/].*)?$`;
					rule.name = line;
					rule.importedRuleType = CompiledProxyRuleType.RegexUrl;
					return rule;
				} else {
					let rule = new ImportedProxyRule();
					rule.search = line;
					rule.name = line;
					rule.importedRuleType = CompiledProxyRuleType.SearchDomainSubdomain;
					return rule;
				}
			}
			if (line.startsWith('|')) {
				line = line.substring(1);

				if (hasSpecialChars) {
					rectifyRegexChars();

					let rule = new ImportedProxyRule();
					rule.regex = `^${line}.*`;
					rule.name = line;
					rule.importedRuleType = CompiledProxyRuleType.RegexUrl;
					return rule;
				} else {
					let rule = new ImportedProxyRule();
					rule.search = line;
					rule.name = line;
					rule.importedRuleType = CompiledProxyRuleType.SearchUrl;
					return rule;
				}
			}
			if (line.endsWith('|')) {
				line = line.substring(0, line.length - 1);
				rectifyRegexChars();

				let rule = new ImportedProxyRule();
				rule.regex = `.*${line}$`;
				rule.name = line;
				rule.importedRuleType = CompiledProxyRuleType.RegexUrl;
				return rule;
			}
			if (line.startsWith('.')) {
				line = line.substring(1);
				if (hasSpecialChars) {
					rectifyRegexChars();

					let rule = new ImportedProxyRule();
					rule.regex = `:\/\/(?:.+\\.)?${line}(?:[?#\\\/].*)?$`,
						rule.name = line;
					rule.importedRuleType = CompiledProxyRuleType.RegexUrl;
					return rule;
				} else {
					let rule = new ImportedProxyRule();
					rule.search = line;
					rule.name = line;
					rule.importedRuleType = hasPath ? CompiledProxyRuleType.SearchDomainSubdomainAndPath : CompiledProxyRuleType.SearchDomainSubdomain;
					return rule;
				}
			} else {
				if (hasSpecialChars) {
					rectifyRegexChars();

					let rule = new ImportedProxyRule();
					rule.regex = `.*${line}(?:[.?#\\\/].*)?$`;
					rule.name = line;
					rule.importedRuleType = CompiledProxyRuleType.RegexUrl;
					return rule;
				} else {
					let rule = new ImportedProxyRule();
					rule.search = line;
					rule.name = line;
					rule.importedRuleType = hasPath ? CompiledProxyRuleType.SearchDomainAndPath : CompiledProxyRuleType.SearchDomain;
					return rule;
				}
			}
		},
	},
	Switchy: {
		parseAndCompile(text: string): any {
			let switchy = ruleImporterSwitchyScript.RuleImporterSwitchy.switchy;
			let compiler = ruleImporterSwitchyScript.RuleImporterSwitchy.compiler;

			var parserName = switchy.getParser(text);
			var parser = switchy[parserName];
			if (!parser) {
				return null;
			}
			var parsedRules = parser(text, 'profile-name', 'default-profile-name');

			var compiledRules = compiler.compile({
				defaultProfileName: 'default-profile-name',
				profileName: 'profile-name',
				profileType: 'SwitchProfile',
				rules: parsedRules,
			});
			return compiledRules;
		},
		/** Separates the direct rules (`!rule`, or `rule +direct` in a list that is `@with result`) from the proxied ones */
		splitByResult(switchyCompiled: any[]): { proxied: any[]; direct: any[] } {
			let isDirect = (rule: any) => rule.profileName == 'direct' || rule.profileName == 'default-profile-name';
			// the regex of `*`, `*.*`, `True:`, `UrlWildcard: *`, `HostRegex: .*` and similar
			let catchAllRegex = /^(?:\(\?:\)|\(\?:\^\|\\\.\)|\^|\$|\^?\.|\^?\.[*+]\$?)$/;
			// the regex of `*:*`, `*://*`, `*://*/*` and `Bypass: *:*`, these are only a catch-all for urls
			let catchAllUrls = [':', ':\\/\\/', ':\\/\\/.*\\/', '^[^:]+:\\/\\/[^\\/]*:*\\/'];
			let isCatchAll = (rule: any) => catchAllRegex.test(rule.expression?.source) ||
				(rule.args?.[0] == 'url' && catchAllUrls.includes(rule.expression?.source));

			return {
				proxied: switchyCompiled.filter((rule) => !isDirect(rule)),
				// a catch-all is only the default of the list, as a white-list rule it would match everything
				direct: switchyCompiled.filter((rule) => isDirect(rule) && !isCatchAll(rule)),
			};
		},
		convertToSubscriptionProxyRule(switchyCompiled: any[]): SubscriptionProxyRule[] {
			if (!switchyCompiled || !switchyCompiled.length) return [];

			let result: SubscriptionProxyRule[] = [];

			for (const compiled of switchyCompiled) {
				// no more or less than one args
				if (!compiled.args || compiled.args.length != 1) continue;
				let type = compiled.args[0];

				let regexSource;
				if (compiled.expression instanceof RegExp) {
					regexSource = compiled.expression.source;
				}
				else {
					regexSource = compiled.expression;
				}

				if (type == 'host') {
					let rule = new ImportedProxyRule();
					rule.name = compiled.source;
					rule.regex = regexSource;
					rule.importedRuleType = CompiledProxyRuleType.RegexHost;
					result.push(rule);
				} else if (type == 'url') {
					let rule = new ImportedProxyRule();
					rule.name = compiled.source;
					rule.regex = regexSource;
					rule.importedRuleType = CompiledProxyRuleType.RegexUrl;
					result.push(rule);
				}
			}

			return result;
		},
		convertToProxyRule(switchyCompiled: any[]): ImportedProxyRule[] {
			if (!switchyCompiled || !switchyCompiled.length) return [];

			let result: ImportedProxyRule[] = [];

			for (const compiled of switchyCompiled) {
				// no more or less than one args
				if (!compiled.args || compiled.args.length != 1) continue;
				let type = compiled.args[0];

				let regexSource: string;
				if (compiled.expression instanceof RegExp) {
					regexSource = compiled.expression.source;
				}
				else {
					regexSource = compiled.expression;
				}

				let newRule = new ImportedProxyRule();
				newRule.name = compiled.source;
				newRule.regex = regexSource;
				newRule.search = null;

				if (type == 'host') {
					newRule.importedRuleType = CompiledProxyRuleType.RegexHost;

				} else if (type == 'url') {
					newRule.importedRuleType = CompiledProxyRuleType.RegexUrl;
				}
				result.push(newRule);
			}

			return result;
		},
	},
};
// -----------------------------------------------
// -----------------------------------------------
// -----------------------------------------------
