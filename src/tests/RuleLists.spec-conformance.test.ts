import { externalAppRuleParser, RuleImporter } from '../lib/RuleImporter';
import { CompiledProxyRuleType, ExternalRulesFormat, ProxyRule, SmartProfileType } from '../core/definitions';
import { ProxyRules } from '../core/ProxyRules';
import { Settings } from '../core/Settings';

// NOTE: explicit .ts extension, same as SecurityFixes.test.ts
declare const require: any;
const { ProxyEngineChrome } = require('../core/ProxyEngineChrome.ts');

/** Decides for the url in both of the Firefox matcher and the Chrome PAC script, which should always agree */
function decide(lists: any, url: string): string {
	const whiteList = ProxyRules.compileRulesSubscription(lists.whiteList, true);
	const blackList = ProxyRules.compileRulesSubscription(lists.blackList);
	const firefox = ProxyRules.findMatchedUrlInRules(url, whiteList) ? 'direct' :
		ProxyRules.findMatchedUrlInRules(url, blackList) ? 'proxy' : 'none';

	Settings.active = {
		currentProxyServer: { host: 'proxy', port: 8080, protocol: 'HTTP' },
		activeProfile: {
			profileType: SmartProfileType.SmartRules,
			compiledRules: { WhitelistRules: [], Rules: [], WhitelistSubscriptionRules: whiteList, SubscriptionRules: blackList }
		}
	} as any;
	const find = new Function((ProxyEngineChrome as any).generateChromePacScript() + '; return FindProxyForURL;')();
	const result = find(url, new URL(url).hostname);
	const chrome = result == 'DIRECT' ? 'direct' : result ? 'proxy' : 'none';

	return firefox == chrome ? firefox : `firefox=${firefox} chrome=${chrome}`;
}

function expectDecisions(lists: any, expected: { proxy?: string[], direct?: string[], none?: string[] }) {
	for (const [decision, urls] of Object.entries(expected))
		expect(urls.map(url => `${url} ${decide(lists, url)}`)).toEqual(urls.map(url => `${url} ${decision}`));
}

function importList(format: ExternalRulesFormat, text: string, obfuscation?: string, currentRules?: ProxyRule[]): any {
	let rules: any = null;
	RuleImporter.importRulesBatch({ format, obfuscation } as any, text, null, currentRules != null, currentRules,
		(result: any) => rules = result.rules, () => rules = null);
	return rules;
}

let originalActive: any;
beforeEach(() => { originalActive = Settings.active; });
afterEach(() => { Settings.active = originalActive; });

describe('GFWList syntax, https://github.com/gfwlist/gfwlist/wiki/Syntax', () => {
	it.each([
		['|http://example.com', {
			proxy: ['http://example.com/', 'http://example.com/page', 'http://example.com.co/'],
			none: ['http://www.example.com/', 'https://example.com/page', 'https://www.example.com/', 'https://example.com.co/']
		}],
		['|https://example.com', {
			proxy: ['https://example.com/', 'https://example.com.co/'],
			none: ['http://example.com/', 'https://www.example.com/']
		}],
		['||example.com', {
			proxy: ['http://example.com/', 'http://www.example.com/', 'https://example.com/', 'https://www.example.com/', 'http://www.example.com:8080/'],
			none: ['http://anotherexample.com/', 'https://example.com.co/', 'http://www.google.com/search?q=example.com']
		}],
		['||example.com:8080', { proxy: ['http://www.example.com:8080/'], none: ['http://example.com/'] }],
		['! ||example.com', { none: ['http://example.com/'] }],
		['.example.com\n@@|http://sub.example.com', {
			proxy: ['http://example.com/', 'http://www.example.com/', 'https://sub.example.com/'],
			direct: ['http://sub.example.com/']
		}],
		['||example.com\n@@||www.example.com', { proxy: ['http://example.com/'], direct: ['https://www.example.com/', 'https://a.www.example.com/'] }],
		['.example.com/quiz?no=1', {
			proxy: ['http://example.com/quiz?no=1', 'http://www.example.com/quiz?no=1&page=2', 'https://test.example.com/quiz?no=1'],
			none: ['http://example.com.au/quiz?no=1', 'https://example.com/quiz', 'https://test.example.com/quiz']
		}],
		['example.com/quiz?no=1', {
			proxy: ['http://example.com/quiz?no=1', 'https://example.com/quiz?no=1&page=2'],
			none: ['http://example.com.au/quiz?no=1', 'https://example.com/quiz', 'http://www.example.com/quiz?no=1&page=2']
		}],
		['/^https?:\\/\\/[^\\/]+example\\.com/', { proxy: ['https://my-example.com/'], none: ['http://foo.com/?q=example.com'] }],
		['example.com', {
			proxy: ['http://example.com/', 'https://example.com/a?b', 'http://example.com:8080/'],
			none: ['http://www.example.com/', 'http://example.com.au/', 'http://example.community/']
		}],
		['.example.com', {
			proxy: ['http://example.com/', 'https://www.example.com:8080/a'],
			none: ['http://example.com.au/', 'http://www.example.community/', 'http://notexample.com/']
		}],
		['example.com:8080\n.example.org:8080', {
			proxy: ['http://example.com:8080/a', 'http://example.org:8080/', 'http://www.example.org:8080/a'],
			none: ['http://example.com/', 'http://www.example.com:8080/', 'http://example.org/', 'http://example.org:808/']
		}],
		// line 319 of the gfwlist.txt
		['||xn--ngstr-lra8j.com\n@@/^https?:\\/\\/(?=.*?(2x3|ni5|j5o))[a-z0-9.-]+\\.xn--ngstr-lra8j\\.com$', {
			direct: ['https://r4---sn-ni5n7.xn--ngstr-lra8j.com/'],
			proxy: ['https://r4---sn-abc.xn--ngstr-lra8j.com/']
		}],
		['||cdn*.a.com', {
			proxy: ['http://cdn1.a.com/', 'https://x.cdn1.a.com/y', 'http://cdn1.a.com:8080/', 'http://cdn1.b.a.com/'],
			none: ['http://b.com/x.cdn1.a.com', 'http://cdn1.b.com/.a.com', 'http://b.com/?q=http://cdn1.a.com', 'http://cdn1.a.com.au/']
		}],
		['||a.com/*x', {
			proxy: ['http://a.com/x', 'http://www.a.com:8080/b/c/x?d'],
			none: ['http://a.com/b', 'http://b.com/a.com/x']
		}],
		['|http://www.example.com/zh-Hant', { proxy: ['http://www.example.com/zh-Hant/a'], none: ['http://www.example.com/zh'] }],
		// keywords, not in the documented examples
		['google\n.example.', {
			proxy: ['http://google.com/', 'https://google.co.uk/a', 'http://example.com/', 'https://example.org/a'],
			none: ['http://other.com/?q=google', 'http://notexample.com/']
		}],
		['/(/\n||example.com', { proxy: ['http://example.com/'], none: ['http://other.com/'] }],
	])('should decide the same as the documented examples of `%s`', (list, expected) => {
		expectDecisions(externalAppRuleParser.GFWList.parse(list), expected);
	});

	it.each(['@@', '|', '||', '.', '/', '//', '/a', '@@|', '@@||', '@@.', '@@/', '@@//'])('should skip the blank rule `%s`', (line) => {
		expect(externalAppRuleParser.GFWList.parse(line)).toEqual({ whiteList: [], blackList: [] });
	});

	it('should import the plain and the base64 lists', () => {
		const list = '[AutoProxy 0.2.9]\n||example.com\n';
		expect(importList(ExternalRulesFormat.AutoProxy, list).blackList).toHaveLength(1);
		expect(importList(ExternalRulesFormat.AutoProxy, btoa(list), 'Base64').blackList).toHaveLength(1);
		expect(importList(ExternalRulesFormat.AutoProxy, '\uFEFF\r\n\n' + list).blackList).toHaveLength(1);
		expect(importList(ExternalRulesFormat.AutoProxy, btoa(list)).blackList).toHaveLength(1);
		expect(importList(ExternalRulesFormat.AutoProxy, '\n' + btoa(list)).blackList).toHaveLength(1);
		expect(importList(ExternalRulesFormat.AutoProxy, '404: Not Found')).toBeNull();
	});
});

describe('Switchy list format', () => {
	it.each([
		['the abbreviated types in any case', '[SwitchyOmega Conditions]\nuw: http://a.com/*\nHR: ^b\\.\nurlregex: ^https://c\\.', {
			proxy: ['http://a.com/x', 'http://b.com/', 'https://c.com/'], none: ['https://a.com/x', 'http://c.com/']
		}],
		['a blank line before the header', '\uFEFF\n[SwitchyOmega Conditions]\n#a.com\nb.com', { proxy: ['http://b.com/'], none: ['http://a.com/'] }],
		['skipping the unknown types', '[SwitchyOmega Conditions]\nFoo: a.com\nDomain: *\n!Domain: *\nb.com', { proxy: ['http://b.com/'], none: ['http://a.com/'] }],
		['`: ` before a rule and `@note`', '[SwitchyOmega Conditions]\n@note a * note\n: a.com', { proxy: ['http://a.com/'], none: ['http://b.com/'] }],
		['` +` in the condition', '[SwitchyOmega Conditions]\n@with result\nUrlRegex: ^http://a\\.com/x +y? +proxy\n* +direct', {
			proxy: ['http://a.com/x  y'], none: ['http://a.com/']
		}],
		['a line without the result profile', '[SwitchyOmega Conditions]\n@with results\na.com\nb.com +proxy\n* +direct', { proxy: ['http://b.com/'], none: ['http://a.com/'] }],
		['the legacy sections', '; ignored.com\n#BEGIN\n[Wildcard]\na.com/x\n@*://b.com/*\n!c.a.com/x\n[RegExp]\n^https://d\\.\n[Other]\ne.com\n#END\nf.com', {
			proxy: ['http://www.a.com/x/y', 'https://b.com/', 'https://d.com/'],
			direct: ['http://c.a.com/x'],
			none: ['http://www.b.com/', 'http://d.com/', 'http://e.com/', 'http://f.com/', 'http://ignored.com/']
		}],
	])('should support %s', (_name, text, expected) => {
		expectDecisions(importList(ExternalRulesFormat.SwitchyOmega, text), expected);
	});
});

describe('Importing without the duplicates', () => {
	it('should skip the existing rules of the same list and the repeated lines', () => {
		const storedRule = (search: string, whiteList: boolean, ruleRegex: any) =>
			Object.assign(externalAppRuleParser.GFWList.convertLineRegex('||' + search).getProxyRule(), { whiteList, ruleRegex });
		const currentRules = [storedRule('a.com', false, null), storedRule('b.com', true, ''), storedRule('c.com', false, undefined)];

		const rules = importList(ExternalRulesFormat.AutoProxy,
			'[AutoProxy]\n||a.com\n||b.com\n||c.com\nc.com\n||d.com\n||d.com\n@@||a.com\n@@||b.com\n@@||d.com', null, currentRules);

		expect(rules.blackList.map((rule: any) => [rule.search, rule.importedRuleType])).toEqual([
			['b.com', CompiledProxyRuleType.SearchDomainSubdomain],
			['c.com', CompiledProxyRuleType.SearchDomain],
			['d.com', CompiledProxyRuleType.SearchDomainSubdomain],
		]);
		expect(rules.whiteList.map((rule: any) => rule.search)).toEqual(['a.com', 'd.com']);
	});

	it('should skip the existing regex rules of a Switchy list', () => {
		const list = '[SwitchyOmega Conditions]\n*.a.com\n*.b.com\n*.b.com';
		const stored = importList(ExternalRulesFormat.SwitchyOmega, list).blackList[0].getProxyRule();
		// the settings page can store a blank text for null
		stored.ruleSearch = '';

		expect(importList(ExternalRulesFormat.SwitchyOmega, list, null, [stored]).blackList.map((rule: any) => rule.name)).toEqual(['*.b.com']);
	});
});
