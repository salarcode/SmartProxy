import { ProxyRules } from '../core/ProxyRules';
import { Settings } from '../core/Settings';
import { CompiledProxyRule, CompiledProxyRuleSource, CompiledProxyRuleType, ProxyRuleType, SmartProfileType } from '../core/definitions';
declare const require: any;
const { ProxyEngineChrome } = require('../core/ProxyEngineChrome.ts');

const type = CompiledProxyRuleType;

/** The text of the matched rule, or null */
function findRuleText(rules: CompiledProxyRule[], url: string): string | null {
	return ProxyRules.findMatchedUrlInRules(url, rules)?.ruleText ?? null;
}

function matchInPac(rules: CompiledProxyRule[], url: string): boolean {
	const originalActive = Settings.active;
	try {
		Settings.active = {
			currentProxyServer: { host: 'proxy', port: 8080, protocol: 'HTTP' },
			activeProfile: {
				profileType: SmartProfileType.SmartRules,
				compiledRules: { WhitelistRules: [], Rules: [], WhitelistSubscriptionRules: [], SubscriptionRules: rules }
			}
		} as any;
		const pac = ProxyEngineChrome.generateChromePacScript();
		expect(pac).toMatch(/^[\x00-\x7F]*$/);

		const find = new Function(pac + '; return FindProxyForURL;')();
		return find(url, new URL(url).hostname.replace(/^\[|\]$/g, '')) == 'PROXY proxy:8080';
	} finally {
		Settings.active = originalActive;
	}
}

describe('ProxyRules lookup of the domain rules', () => {
	const rules = ProxyRules.compileRulesSubscription([
		{ importedRuleType: type.SearchUrl, search: 'http://first.net/first' },
		{ importedRuleType: type.SearchDomainSubdomain, search: 'example.com' },
		{ importedRuleType: type.RegexHost, regex: '^b\\.example\\.com$' },
		{ importedRuleType: type.SearchDomainSubdomain, search: 'b.example.com' },
		{ importedRuleType: type.SearchDomainSubdomain, search: 'sub.example.org' },
		{ importedRuleType: type.SearchDomainSubdomain, search: 'example.org' },
		{ importedRuleType: type.SearchDomainSubdomain, search: 'example.org' },
		{ importedRuleType: type.SearchDomainSubdomain, search: 'ported.com:8080' },
		{ importedRuleType: type.RegexHost, regex: '(?:^|\\.)Omega-list\\.com$' },
		{ importedRuleType: type.RegexHost, regex: '(?:^|\\.)omega\\..*\\.com$' },
		{ importedRuleType: type.SearchDomainSubdomainAndPath, search: 'path.com/a' },
		{ importedRuleType: type.RegexHost, regex: '^2001:0db8:' },
		{ importedRuleType: type.SearchDomainSubdomain, search: '' },
		{ importedRuleType: type.SearchDomain, search: 'ported.com:8080' },
		// breaks the PAC script if it is not escaped
		{ importedRuleType: type.SearchDomainSubdomain, search: 'o\'m\u00fcn\\chen.test' },
	] as any[]);

	it.each([
		['http://a.example.com/first', 'example.com'],
		['http://b.example.com/', 'b.example.com'],
		['HTTP://EXAMPLE.COM/', 'example.com'],
		['http://example.com:81/', 'example.com'],
		['http://notexample.com/', null],
		['http://example.com.au/', null],
		['http://x.sub.example.org/', 'sub.example.org'],
		['http://x.example.org/', 'example.org'],
		['http://ported.com/', null],
		['http://ported.com:8080/', 'ported.com:8080'],
		['http://x.ported.com:8080/', 'ported.com:8080'],
		['http://www.omega-list.com/', 'omega-list.com'],
		['http://omega-listXcom/', null],
		['http://omega.x.com/', '/(?:^|\\.)omega\\..*\\.com$/i'],
		['http://first.net/first/a', 'http://first.net/first'],
		['http://www.path.com/a/b', 'path.com/a'],
		['http://www.path.com:81/a/b', null],
		['http://other.net/?u=.path.com/a', null],
		['http://[2001:db8::1]:8080/', '/^2001:0db8:/i'],
		['http://other.net./', ''],
	])('should find the matching rule for %s', (url, ruleText) => {
		expect(findRuleText(rules, url)).toBe(ruleText);
		expect(matchInPac(rules, url)).toBe(ruleText != null);
	});

	it.each([type.RegexHost, type.RegexUrl])('should skip only the subscription rule with an invalid regex, type %s', (importedRuleType) => {
		const compiled = ProxyRules.compileRulesSubscription([{ importedRuleType, regex: '(' }, { importedRuleType, regex: 'example' }] as any[]);
		expect(compiled.map(rule => rule.regex?.source)).toEqual(['example']);
	});

	it('should ignore the case of the subscription rules', () => {
		for (const [importedRuleType, search] of [
			[type.SearchUrl, 'http://Example.com/zh-Hant'], [type.Exact, 'http://Example.com/zh-Hant'], [type.SearchDomain, 'Example.com'],
			[type.SearchDomainSubdomain, 'Example.com'], [type.SearchDomainAndPath, 'example.com/zh-Hant'], [type.SearchDomainSubdomainAndPath, 'example.com/zh-Hant']]) {
			const compiled = ProxyRules.compileRulesSubscription([{ importedRuleType, search }] as any[]);
			expect(findRuleText(compiled, 'http://example.com/zh-Hant')).toBe((search as string).toLowerCase());
			expect(matchInPac(compiled, 'http://example.com/zh-Hant')).toBe(true);
		}
	});

	it('should not match an invalid url', () => {
		expect(findRuleText(rules, 'example.com')).toBeNull();
	});

	it('should not match a host regex for the urls without a host', () => {
		const anyHost = ProxyRules.compileRulesSubscription([{ importedRuleType: type.RegexHost, regex: '^.+$' }] as any[]);
		expect(findRuleText(anyHost, 'http://example.com/')).toBe('/^.+$/i');
		expect(findRuleText(anyHost, 'file:///c:/a.html')).toBeNull();
	});

	it('should compile the domains to a single rule', () => {
		const lists = rules.filter(rule => rule.compiledRuleType == type.SearchDomainSubdomainList);
		expect(lists).toHaveLength(1);
		expect([...lists[0].domainList]).toEqual(
			['example.com', 'b.example.com', 'sub.example.org', 'example.org', 'ported.com:8080', 'omega-list.com', '', 'o\'m\u00fcn\\chen.test']);
		expect(rules.map(rule => rule.compiledRuleType)).not.toContain(type.SearchDomainSubdomain);
		// only the plain domain regex is a domain
		expect(rules.filter(rule => rule.compiledRuleType == type.RegexHost)).toHaveLength(3);
	});

	it.each([true, false])('should return a rule only for the matched domain, whitelist %s', (whiteList) => {
		const compiled = ProxyRules.compileRulesSubscription([
			{ importedRuleType: type.SearchDomainSubdomain, search: 'a.com' },
			{ importedRuleType: type.SearchDomainSubdomain, search: 'b.com' }] as any[], whiteList);
		expect(ProxyRules.findMatchedUrlInRules('http://www.b.com/', compiled)).toEqual(expect.objectContaining({
			search: 'b.com', compiledRuleType: type.SearchDomainSubdomain, compiledRuleSource: CompiledProxyRuleSource.Subscriptions, whiteList
		}));
	});

	it('should keep the order of the user rules', () => {
		const userRules = ProxyRules.compileRules({} as any, [
			{ enabled: true, ruleId: 1, ruleType: ProxyRuleType.DomainSubdomain, ruleSearch: 'b.example.com' },
			{ enabled: true, ruleId: 2, ruleType: ProxyRuleType.RegexHost, ruleRegex: 'example' },
			{ enabled: true, ruleId: 3, ruleType: ProxyRuleType.DomainSubdomain, ruleSearch: 'example.com' }] as any[]).compiledList;
		expect(ProxyRules.findMatchedUrlInRules('http://b.example.com/', userRules).ruleId).toBe(1);
		expect(ProxyRules.findMatchedUrlInRules('http://example.com/', userRules).ruleId).toBe(2);
	});
});
