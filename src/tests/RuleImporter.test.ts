import { externalAppRuleParser, RuleImporter } from '../lib/RuleImporter';
import { CompiledProxyRuleType, ExternalRulesFormat } from '../core/definitions';
import { ProxyRules } from '../core/ProxyRules';
import { Settings } from '../core/Settings';
import { SmartProfileType } from '../core/definitions';
import { Utils } from '../lib/Utils';

// NOTE: explicit .ts extension, same as SecurityFixes.test.ts
declare const require: any;
const { ProxyEngineChrome } = require('../core/ProxyEngineChrome.ts');

describe('externalAppRuleParser.GFWList', () => {
  describe('convertLineRegex', () => {
    it('should convert IP address with port correctly', () => {
      const line = '10.19.29.150:9080';
      const result = externalAppRuleParser.GFWList.convertLineRegex(line);

      expect(result).toBeDefined();
      expect(result.search).toBe('10.19.29.150:9080');
      expect(result.name).toBe('10.19.29.150:9080');
      expect(result.importedRuleType).toBe(CompiledProxyRuleType.SearchDomainAndPath);
      expect(result.regex).toBeUndefined();
    });

    it('should convert domain with subdomain syntax (||)', () => {
      const line = '||example.com';
      const result = externalAppRuleParser.GFWList.convertLineRegex(line);

      expect(result).toBeDefined();
      expect(result.search).toBe('example.com');
      expect(result.name).toBe('example.com');
      expect(result.importedRuleType).toBe(CompiledProxyRuleType.SearchDomainSubdomain);
    });

    it('should convert domain starting with dot (.)', () => {
      const line = '.example.com';
      const result = externalAppRuleParser.GFWList.convertLineRegex(line);

      expect(result).toBeDefined();
      expect(result.search).toBe('example.com');
      expect(result.name).toBe('example.com');
      expect(result.importedRuleType).toBe(CompiledProxyRuleType.SearchDomainSubdomainAndPath);
    });

    it('should convert URL starting with pipe (|)', () => {
      const line = '|http://example.com';
      const result = externalAppRuleParser.GFWList.convertLineRegex(line);

      expect(result).toBeDefined();
      expect(result.search).toBe('http://example.com');
      expect(result.importedRuleType).toBe(CompiledProxyRuleType.SearchUrl);
    });

    it('should handle whitelist marker (@@)', () => {
      const line = '@@||example.com';
      const result = externalAppRuleParser.GFWList.convertLineRegex(line);

      expect(result).toBeDefined();
      expect(result.search).toBe('example.com');
      expect(result.importedRuleType).toBe(CompiledProxyRuleType.SearchDomainSubdomain);
    });

    it('should convert regex pattern', () => {
      const line = '/^https?:\\/\\/example\\.com/';
      const result = externalAppRuleParser.GFWList.convertLineRegex(line);

      expect(result).toBeDefined();
      expect(result.regex).toBe('^https?:\\/\\/example\\.com');
      expect(result.importedRuleType).toBe(CompiledProxyRuleType.RegexUrl);
    });

    it.each([
      ['||cdn*.i-scmp.com', ['https://cdn1.i-scmp.com/a.js', 'https://x.cdn1.i-scmp.com'], ['https://www.i-scmp.com', 'https://cdn1xi-scmp.com']],
      ['||addons.mozilla.org/*-*/firefox/addon/ublock-origin/*', ['https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/'], ['https://addons.mozilla.org/en-US/firefox/addon/other/']],
      ['|http://*.wordpress.com', ['http://foo.wordpress.com/'], ['http://wordpress.org', 'http://foo.wordpressxcom/']],
      ['.example.com/*?a=(1)', ['http://www.example.com/x?a=(1)'], ['http://www.example.com/x?a=1']],
      ['example.com/*.js|', ['http://example.com/lib/a.js'], ['http://example.com/lib/a.json', 'http://example.com/lib/ajs']],
      ['a.example.com/b.c|', ['http://a.example.com/b.c'], ['http://a.example.com/bxc', 'http://axexample.com/b.c']],
    ])('should convert wildcards and special characters: %s', (line, matches, others) => {
      const result = externalAppRuleParser.GFWList.convertLineRegex(line);

      expect(result.importedRuleType).toBe(CompiledProxyRuleType.RegexUrl);
      const regex = new RegExp(result.regex);
      for (const url of matches) expect(regex.test(url)).toBe(true);
      for (const url of others) expect(regex.test(url)).toBe(false);
    });

    it('should convert simple domain correctly', () => {
      const line = 'example.com';
      const result = externalAppRuleParser.GFWList.convertLineRegex(line);

      expect(result).toBeDefined();
      expect(result.search).toBe('example.com');
      expect(result.importedRuleType).toBe(CompiledProxyRuleType.SearchDomainAndPath);
    });
  });

  describe('parse', () => {
    it('should parse multiple lines and separate whitelist/blacklist', () => {
      const text = `
! Comment line
||blocked.com
@@||allowed.com
example.net
`;

      const result = externalAppRuleParser.GFWList.parse(text);

      expect(result.blackList).toHaveLength(2);
      expect(result.blackList[0].search).toBe('blocked.com');
      expect(result.blackList[1].search).toBe('example.net');
      
      expect(result.whiteList).toHaveLength(1);
      expect(result.whiteList[0].search).toBe('allowed.com');
    });

    it('should skip comments and empty lines', () => {
      const text = `
! This is a comment
! Another comment
[AutoProxy 0.2.9]

||example.com
`;

      const result = externalAppRuleParser.GFWList.parse(text);

      expect(result.blackList).toHaveLength(1);
      expect(result.blackList[0].search).toBe('example.com');
    });

    it('should parse IP address with port in subscription format', () => {
      const text = '10.19.29.150:9080';

      const result = externalAppRuleParser.GFWList.parse(text);

      expect(result.blackList).toHaveLength(1);
      expect(result.blackList[0].search).toBe('10.19.29.150:9080');
      expect(result.blackList[0].importedRuleType).toBe(CompiledProxyRuleType.SearchDomainAndPath);
    });
  });
});
// =============================================
// Switchy Parser Tests
// =============================================

describe('externalAppRuleParser.Switchy', () => {
  describe('parseAndCompile', () => {
    it('should parse and compile legacy wildcard rules', () => {
      const text = `#BEGIN
example.com
*.google.com
#END`;
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      expect(result).toBeTruthy();
      expect(result.compiled).toBeTruthy();
      expect(Array.isArray(result.compiled)).toBe(true);
      expect(result.compiled.length).toBe(2);
    });

    it('should parse and compile regex rules', () => {
      const text = `#BEGIN
[RegExp]
^https?://.*\\.example\\.com/.*$
#END`;
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      expect(result).toBeTruthy();
      expect(result.compiled).toBeTruthy();
      expect(Array.isArray(result.compiled)).toBe(true);
      expect(result.compiled.length).toBeGreaterThan(0);
    });

    it('should parse IP address with port', () => {
      const text = `#BEGIN
10.19.29.150:9080
#END`;
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      expect(result).toBeTruthy();
      expect(result.compiled).toBeTruthy();
      expect(Array.isArray(result.compiled)).toBe(true);
      expect(result.compiled.length).toBe(1);
    });
  });

  describe('convertToProxyRule', () => {
    it('should convert simple domain to RegexUrl rule', () => {
      const text = `#BEGIN
*.example.com
#END`;
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBeGreaterThan(0);
      
      const rule = rules[0];
      expect(rule.importedRuleType).toBe(CompiledProxyRuleType.RegexUrl);
      expect(rule.regex).toBeTruthy();
      expect(rule.name).toBe('*.example.com');
    });

    it('should convert host pattern to RegexHost rule', () => {
      const text = `#BEGIN
*://example.com/*
#END`;
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBeGreaterThan(0);
      
      const rule = rules[0];
      expect(rule.importedRuleType).toBe(CompiledProxyRuleType.RegexHost);
      expect(rule.regex).toBeTruthy();
      expect(rule.name).toBe('*://example.com/*');
    });

    it('should convert URL wildcard to RegexUrl rule', () => {
      const text = `#BEGIN
http://example.com/*
#END`;
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBeGreaterThan(0);
      
      const rule = rules[0];
      expect(rule.importedRuleType).toBe(CompiledProxyRuleType.RegexUrl);
      expect(rule.regex).toBeTruthy();
    });

    it('should convert IP address with port to regex rule', () => {
      const text = `#BEGIN
10.19.29.150:9080
#END`;
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBeGreaterThan(0);
      
      const rule = rules[0];
      expect(rule.name).toBe('10.19.29.150:9080');
      expect(rule.regex).toBeTruthy();
      // The regex should match the IP:port pattern
      expect(rule.regex).toContain('10');
      expect(rule.regex).toContain('19');
      expect(rule.regex).toContain('29');
      expect(rule.regex).toContain('150');
      expect(rule.regex).toContain('9080');
    });

    it('should convert IP wildcard pattern to match IP range', () => {
      const text = `#BEGIN
10.*.*.*
#END`;
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBeGreaterThan(0);
      
      const rule = rules[0];
      expect(rule.name).toBe('10.*.*.*');
      expect(rule.regex).toBeTruthy();
      expect(rule.importedRuleType).toBe(CompiledProxyRuleType.RegexUrl);
      // The regex should use .* for wildcards
      expect(rule.regex).toContain('10\\.');
      expect(rule.regex).toContain('.*');
      
      // Verify it actually matches the specific IP with port
      const regex = new RegExp(rule.regex);
      expect(regex.test('http://10.19.29.150:9080/test')).toBe(true);
      expect(regex.test('https://10.19.29.150:9080')).toBe(true);
      // Should also match other IPs in 10.*.*.* range
      expect(regex.test('http://10.0.0.1')).toBe(true);
      expect(regex.test('http://10.255.255.254:8080')).toBe(true);
      // Should not match IPs outside the range
      expect(regex.test('http://192.168.1.1')).toBe(false);
      expect(regex.test('http://11.0.0.1')).toBe(false);
    });

    it('should handle multiple rules', () => {
      const text = `#BEGIN
*.example.com
*.google.com
10.19.25.150:9080
#END`;
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBe(3);
    });

    it('should handle regex patterns', () => {
      const text = `#BEGIN
[RegExp]
^https?://.*\\.example\\.com/.*$
#END`;
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBeGreaterThan(0);
      
      const rule = rules[0];
      expect(rule.importedRuleType).toBe(CompiledProxyRuleType.RegexUrl);
      expect(rule.regex).toContain('example');
    });

    it('should parse SwitchyOmega Conditions format with IP wildcards', () => {
      // Testing with actual format that users provide (without condition type prefixes)
      // This is the real-world format from SwitchyOmega exports
      const text = `[SwitchyOmega Conditions]
; Require: ZeroOmega or SwitchyOmega >= 2.3.2
; Update Date: 2025/10/16 20:51:10

; 局域网 IP 不走代理
10.*.*.*
100.64.*.*
127.*.*.*
172.16.*.*
192.168.*.*`;
      
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBeGreaterThan(0);
      
      // Test the 10.*.*.* rule with actual IP addresses (with and without port)
      const rule10 = rules.find(r => r.name && r.name.includes('10.*.*.*'));
      expect(rule10).toBeDefined();
      expect(rule10?.regex).toBeTruthy();
      expect(rule10?.importedRuleType).toBe(CompiledProxyRuleType.RegexHost);
      if (!rule10?.regex) {
        throw new Error('Expected 10.*.*.* rule regex');
      }
      
      const regex10 = new RegExp(rule10.regex);
      // HostWildcardCondition tests against host, not full URL
      expect(regex10.test('10.19.29.157')).toBe(true);
      expect(regex10.test('10.0.0.1')).toBe(true);
      expect(regex10.test('11.0.0.1')).toBe(false);
    });

    it('should convert SwitchyOmega Ip conditions into regex host rules', () => {
      const text = `[SwitchyOmega Conditions]
Ip: 10.0.0.0/8
Ip: [172.16.0.0/12]
Ip: 192.168.0.0/16
Ip: 2001:0db8:0000:0000:0000:0000:0000:0001/128
Ip: 2001:db8::1/128
*.github.com`;

      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);

      expect(rules).toHaveLength(6);

      const rule10 = rules.find(r => r.name === 'Ip: 10.0.0.0/8');
      expect(rule10?.importedRuleType).toBe(CompiledProxyRuleType.RegexHost);
      expect(rule10?.regex).toBeTruthy();
      if (!rule10?.regex) {
        throw new Error('Expected IPv4 CIDR rule regex');
      }
      const rule10Regex = new RegExp(rule10.regex);
      expect(rule10Regex.test('10.42.0.1')).toBe(true);
      expect(rule10Regex.test('11.42.0.1')).toBe(false);

      const rule172 = rules.find(r => r.name === 'Ip: [172.16.0.0/12]');
      expect(rule172?.importedRuleType).toBe(CompiledProxyRuleType.RegexHost);
      expect(rule172?.regex).toBeTruthy();
      if (!rule172?.regex) {
        throw new Error('Expected bracketed IPv4 CIDR rule regex');
      }
      const rule172Regex = new RegExp(rule172.regex);
      expect(rule172Regex.test('172.31.255.255')).toBe(true);
      expect(rule172Regex.test('172.32.0.0')).toBe(false);

      const ipv6Normalized = Utils.normalizeIpForMatching('2001:db8::1');
      expect(ipv6Normalized).toBeTruthy();
      const ipv6Rule = rules.find(r => r.name === 'Ip: 2001:db8::1/128');
      expect(ipv6Rule?.importedRuleType).toBe(CompiledProxyRuleType.RegexHost);
      expect(ipv6Rule?.regex).toBeTruthy();
      if (!ipv6Rule?.regex || !ipv6Normalized) {
        throw new Error('Expected IPv6 CIDR rule regex');
      }
      const ipv6Regex = new RegExp(ipv6Rule.regex, 'i');
      expect(ipv6Regex.test(ipv6Normalized)).toBe(true);
    });

    it('should treat malformed Ip: rules as invalid (no match-all fallback)', () => {
      // A bare IP without a prefix length used to fall back to 0.0.0.0/0, producing a
      // regex that matched every IPv4 address.  The fixed behaviour is:
      //   • bare IP (no slash)  → treated as a /32 (IPv4) or /128 (IPv6) host rule
      //   • trailing slash      → rule is dropped entirely (returns null from fromStr)
      //   • non-numeric prefix  → rule is dropped entirely

      // ── bare IPv4 ──────────────────────────────────────────────────────────
      const bareText = `[SwitchyOmega Conditions]
Ip: 192.168.1.1
*.example.com`;
      const bareResult = externalAppRuleParser.Switchy.parseAndCompile(bareText);
      const bareRules = externalAppRuleParser.Switchy.convertToProxyRule(bareResult.compiled);
      // The bare IP must become a host rule and must NOT match an unrelated address
      const bareIpRule = bareRules.find(r => r.name === 'Ip: 192.168.1.1');
      expect(bareIpRule).toBeDefined();
      expect(bareIpRule?.importedRuleType).toBe(CompiledProxyRuleType.RegexHost);
      if (!bareIpRule?.regex) throw new Error('Expected bare IP rule regex');
      const bareRegex = new RegExp(bareIpRule.regex);
      expect(bareRegex.test('192.168.1.1')).toBe(true);
      // Must NOT match every IPv4 address (old /0 behaviour)
      expect(bareRegex.test('10.0.0.1')).toBe(false);
      expect(bareRegex.test('1.2.3.4')).toBe(false);

      // ── trailing slash ─────────────────────────────────────────────────────
      const trailingText = `[SwitchyOmega Conditions]
Ip: 192.168.0.1/
*.example.com`;
      const trailingResult = externalAppRuleParser.Switchy.parseAndCompile(trailingText);
      const trailingRules = externalAppRuleParser.Switchy.convertToProxyRule(trailingResult.compiled);
      // The invalid Ip: rule must be dropped; only the wildcard rule survives
      expect(trailingRules).toHaveLength(1);
      expect(trailingRules[0].name).toBe('*.example.com');

      // ── non-numeric prefix ─────────────────────────────────────────────────
      const nanText = `[SwitchyOmega Conditions]
Ip: 192.168.0.0/abc
*.example.com`;
      const nanResult = externalAppRuleParser.Switchy.parseAndCompile(nanText);
      const nanRules = externalAppRuleParser.Switchy.convertToProxyRule(nanResult.compiled);
      // Same expectation: bad rule is dropped, only wildcard survives
      expect(nanRules).toHaveLength(1);
      expect(nanRules[0].name).toBe('*.example.com');
    });

    it('should handle patterns without prefix as HostWildcard (fromStr fix)', () => {
      // Test that patterns without explicit type prefix default to HostWildcardCondition
      const text = `[SwitchyOmega Conditions]
; Test patterns without prefix
example.com
*.google.com
.facebook.com`;
      
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBe(3);
      
      // All should be HostWildcard (RegexHost)
      rules.forEach(rule => {
        expect(rule.importedRuleType).toBe(CompiledProxyRuleType.RegexHost);
        expect(rule.regex).toBeTruthy();
      });
      
      // Test example.com rule - pattern without wildcards matches exact host
      const exampleRule = rules.find(r => r.name === 'example.com');
      expect(exampleRule).toBeDefined();
      expect(exampleRule?.regex).toBeTruthy();
      if (!exampleRule?.regex) {
        throw new Error('Expected example.com regex');
      }
      const exampleRegex = new RegExp(exampleRule.regex);
      expect(exampleRegex.test('example.com')).toBe(true);
      // Without explicit wildcards, it won't match subdomains
      
      // Test *.google.com - should match subdomains but not google.com itself
      const googleRule = rules.find(r => r.name === '*.google.com');
      expect(googleRule).toBeDefined();
      expect(googleRule?.regex).toBeTruthy();
      if (!googleRule?.regex) {
        throw new Error('Expected *.google.com regex');
      }
      const googleRegex = new RegExp(googleRule.regex);
      expect(googleRegex.test('www.google.com')).toBe(true);
      expect(googleRegex.test('mail.google.com')).toBe(true);
    });

    it('should handle explicit URL wildcard prefix (U:)', () => {
      // Test that explicit U: prefix creates UrlWildcardCondition
      const text = `[SwitchyOmega Conditions]
; Explicit URL wildcard
U: *://example.com/*`;
      
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBe(1);
      expect(rules[0].importedRuleType).toBe(CompiledProxyRuleType.RegexUrl);
    });

    it('should handle explicit Host wildcard prefix (H:)', () => {
      // Test that explicit H: prefix creates HostWildcardCondition
      const text = `[SwitchyOmega Conditions]
; Explicit host wildcard
H: example.com`;
      
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBe(1);
      expect(rules[0].importedRuleType).toBe(CompiledProxyRuleType.RegexHost);
    });

    it('should handle mixed formats with and without prefixes', () => {
      // Test mixed patterns: some with prefixes, some without
      const text = `[SwitchyOmega Conditions]
; Mixed format test
10.0.0.*
U: *://192.168.*.*/*
example.com
H: google.com`;
      
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBe(4);
      
      // Check each rule type
      const rule1 = rules.find(r => r.name.includes('10.0.0'));
      expect(rule1?.importedRuleType).toBe(CompiledProxyRuleType.RegexHost);
      
      const rule2 = rules.find(r => r.name.includes('192.168'));
      expect(rule2?.importedRuleType).toBe(CompiledProxyRuleType.RegexUrl);
      
      const rule3 = rules.find(r => r.name === 'example.com');
      expect(rule3?.importedRuleType).toBe(CompiledProxyRuleType.RegexHost);
      
      const rule4 = rules.find(r => r.name === 'H: google.com');
      expect(rule4?.importedRuleType).toBe(CompiledProxyRuleType.RegexHost);
    });

    it('should handle domain patterns with wildcards', () => {
      // Test various wildcard patterns without prefix
      const text = `[SwitchyOmega Conditions]
*.example.com
**.google.com
.facebook.com`;
      
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBe(3);
      
      // Test *.example.com pattern - matches subdomains only (not the domain itself)
      const wildcardRule = rules.find(r => r.name.includes('*.example'));
      expect(wildcardRule).toBeDefined();
      expect(wildcardRule?.regex).toBeTruthy();
      if (!wildcardRule?.regex) {
        throw new Error('Expected wildcard regex');
      }
      const wildcardRegex = new RegExp(wildcardRule.regex);
      // *.example.com uses (.*\.)? which means "any characters followed by dot" is optional
      // This actually matches example.com (when optional part is omitted)
      expect(wildcardRegex.test('www.example.com')).toBe(true);
      expect(wildcardRegex.test('mail.example.com')).toBe(true);
      expect(wildcardRegex.test('example.com')).toBe(true); // Also matches due to optional group
    });

    it('should skip rules with invalid args', () => {
      const compiled = [
        { expression: /test/, args: [] }, // No args
        { expression: /test/, args: ['host', 'extra'] }, // Too many args
      ];
      const rules = externalAppRuleParser.Switchy.convertToProxyRule(compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBe(0);
    });
  });

  describe('convertToSubscriptionProxyRule', () => {
    it('should convert to subscription proxy rules', () => {
      const text = `#BEGIN
*.example.com
#END`;
      const result = externalAppRuleParser.Switchy.parseAndCompile(text);
      const rules = externalAppRuleParser.Switchy.convertToSubscriptionProxyRule(result.compiled);
      
      expect(rules).toBeDefined();
      expect(rules.length).toBeGreaterThan(0);
      
      const rule = rules[0];
      expect(rule.importedRuleType).toBe(CompiledProxyRuleType.RegexUrl);
      expect(rule.regex).toBeTruthy();
      expect(rule.name).toBe('*.example.com');
    });
  });

  describe('direct rules', () => {
    function importSwitchy(text: string) {
      let lists: any;
      RuleImporter.importRulesBatch({ format: ExternalRulesFormat.SwitchyOmega } as any, text, null, false, null,
        (result: any) => lists = result.rules);

      return {
        blackList: lists.blackList.map((rule: any) => rule.name),
        whiteList: lists.whiteList.map((rule: any) => rule.name),
      };
    }

    it('should return the `!` rules as white-list', () => {
      const lists = importSwitchy(`[SwitchyOmega Conditions]
; Require: SwitchyOmega >= 2.3.2

*.youtube.com
UrlWildcard: *google*
!*.github.com
!UrlWildcard: *://localhost.com/*`);

      expect(lists.blackList).toEqual(['*.youtube.com', 'UrlWildcard: *google*']);
      expect(lists.whiteList).toEqual(['!*.github.com', '!UrlWildcard: *://localhost.com/*']);
    });

    it('should return the `+direct` rules as white-list and skip the direct default', () => {
      const lists = importSwitchy(`[SwitchyOmega Conditions]
@with result

internal.example.com +direct
*.example.com +proxy
*.example.org +ss

* +direct`);

      expect(lists.blackList).toEqual(['*.example.com', '*.example.org']);
      expect(lists.whiteList).toEqual(['internal.example.com']);
    });

    it('should keep the default when it is a proxy', () => {
      const lists = importSwitchy(`[SwitchyOmega Conditions]
@with result

*.example.com +direct

* +proxy`);

      expect(lists.blackList).toEqual(['*']);
      expect(lists.whiteList).toEqual(['*.example.com']);
    });

    it('should return the `!` rules of the legacy format as white-list', () => {
      const lists = importSwitchy(`#BEGIN
[Wildcard]
*.example.com/*
!*://internal.example.com/*
#END`);

      expect(lists.blackList).toEqual(['*.example.com/*']);
      expect(lists.whiteList).toEqual(['!*://internal.example.com/*']);
    });

    it('should use the default for the `!` rules when it is a proxy', () => {
      const lists = importSwitchy(`[SwitchyOmega Conditions]
@with result

!internal.example.com
*.example.com +direct

* +proxy`);

      expect(lists.blackList).toEqual(['!internal.example.com', '*']);
      expect(lists.whiteList).toEqual(['*.example.com']);
    });

    it.each(['*', '*.*', '?*', 'True:', 'HostWildcard: *', 'UrlWildcard: *', 'UrlWildcard: *:*', 'UrlWildcard: *://*', 'UrlWildcard: *://*/*',
      'HostRegex: .', 'HostRegex: .*', 'HostRegex: .+', 'HostRegex: ^', 'HostRegex: ^.*', 'UrlRegex: ^.+$', 'Bypass: *', 'Bypass: *:*'])('should skip the direct catch-all `%s`', (catchAll) => {
      const lists = importSwitchy(`[SwitchyOmega Conditions]
@with result

*.example.com +proxy
${catchAll} +direct`);

      expect(lists.blackList).toEqual(['*.example.com']);
      expect(lists.whiteList).toEqual([]);
    });

    it.each(['HostWildcard: *:*', 'HostRegex: ^$', 'HostRegex: ^a.*', 'UrlWildcard: http://*', 'UrlWildcard: *://*.*/*', 'Bypass: http://*'])('should keep the direct rule `%s`', (rule) => {
      const lists = importSwitchy(`[SwitchyOmega Conditions]
@with result

*.example.com +proxy
${rule} +direct`);

      expect(lists.whiteList).toEqual([rule]);
    });
  });

  describe('all condition types', () => {
    function importRules(conditions: string) {
      let rules: any[] = [];
      let error: any = null;
      RuleImporter.importRulesBatch({ format: ExternalRulesFormat.SwitchyOmega } as any, `[SwitchyOmega Conditions]\n${conditions}`, null, false, null,
        (result: any) => rules = result.rules.blackList,
        (e: any) => error = e);

      expect(error).toBeNull();
      return rules;
    }

    let originalActive: any;
    beforeEach(() => { originalActive = Settings.active; });
    afterEach(() => { Settings.active = originalActive; });

    function generatePac(compiledRules: any[]): string {
      Settings.active = {
        currentProxyServer: { host: 'proxy', port: 8080, protocol: 'HTTP' },
        activeProfile: {
          profileType: SmartProfileType.SmartRules,
          compiledRules: { WhitelistRules: [], Rules: [], WhitelistSubscriptionRules: [], SubscriptionRules: compiledRules }
        }
      } as any;
      return (ProxyEngineChrome as any).generateChromePacScript();
    }

    /** Matches the url in the PAC script, Chromium gives the host without the brackets */
    function matchInPac(compiledRules: any[], url: string): boolean {
      const find = new Function(generatePac(compiledRules) + '; return FindProxyForURL;')();
      return find(url, new URL(url).hostname.replace(/^\[|\]$/g, '')) == 'PROXY proxy:8080';
    }

    it('should skip only the invalid rules', () => {
      const rules = importRules(`*.example.com
Ip: 999.1.1.1/8
Ip: 10.0.0.0/33
Ip: foo.bar
Ip: zzzz::/16
Ip: 12345::/16
Ip: fe80:/10
Ip: 1:2/32
Bypass: 10.0.0.0/33
*.example.org`);

      expect(rules.map(rule => rule.name)).toEqual(['*.example.com', '*.example.org']);
    });

    it.each(['Bypass: 999.1.1.1', 'Bypass: a::b::c'])('should not match anything for the malformed address `%s`', (condition) => {
      const compiled = ProxyRules.compileRulesSubscription(importRules(condition));
      expect(ProxyRules.findMatchedUrlInRules('http://example.com/', compiled)).toBeNull();
      expect(ProxyRules.findMatchedUrlInRules('http://[a::b]/', compiled)).toBeNull();
    });

    it('should only have ASCII characters in the PAC script', () => {
      const compiled = ProxyRules.compileRulesSubscription(importRules(`Keyword: \u4e2d\u6587
UrlRegex: \\\u4e2d
UrlRegex: \\\\\u4e2d`));
      const pac = generatePac(compiled);
      expect(pac).toMatch(/^[\x00-\x7F]*$/);

      const pacRules = new Function(pac + '; return compiledRules.SubscriptionRules;')();
      expect(pacRules[0].regex.test('http://a.com/\u4e2d\u6587')).toBe(true);
      expect(pacRules[1].regex.test('\u4e2d')).toBe(true);
      expect(pacRules[2].regex.test('\\\u4e2d')).toBe(true);
      expect(pacRules[2].regex.test('\u4e2d')).toBe(false);
    });

    it('should skip only the conditions that can not be a rule', () => {
      const rules = importRules(`*.example.com
Disabled:
Disabled: *.example.net
False:
Weekday: 1~5
Weekday: -MTWTF-
Time: 8~18
Bypass: http://10.0.0.0/8
*.example.org`);

      expect(rules.map(rule => rule.name)).toEqual(['*.example.com', '*.example.org']);
    });

    it.each([
      ['True:', ['http://example.com/'], []],
      ['Keyword: a.b?c', ['http://example.com/a.b?c'], ['https://example.com/a.b?c', 'http://example.com/aXb?c']],
      ['HostLevels: 1~2', ['http://a.com/', 'http://a.b.com/'], ['http://localhost/', 'http://a.b.c.com/']],
      ['HostLevels: 2~2', ['http://a.b.com/'], ['http://a.com/', 'http://a.b.c.com/']],
      ['HostLevels: 3~1', [], ['http://a.com/', 'http://a.b.c.com/']],
      ['Bypass: *', ['http://example.com/'], []],
      ['Bypass: <local>', ['http://localhost/', 'http://intranet:8080/', 'http://127.0.0.1/', 'http://[::1]/'], ['http://example.com/', 'http://[::2]/']],
      ['Bypass: 127.0.0.1', ['http://127.0.0.1/', 'http://127.0.0.1:81/'], ['http://127.0.0.10/']],
      ['Bypass: [::1]', ['http://[::1]/', 'http://[::1]:81/'], ['http://[::2]/']],
      ['Bypass: [FE80::1]', ['http://[fe80::1]/'], ['http://[fe80::2]/']],
      ['Bypass: [FE80::1]:8080', ['http://[fe80::1]:8080/'], ['http://[fe80::1]/']],
      ['Bypass: [0:0:0:0:0:0:0:1]:8080', ['http://[::1]:8080/'], ['http://[::1]/']],
      ['Bypass: http://[FE80::1]', ['http://[fe80::1]/', 'http://[fe80::1]:81/'], ['https://[fe80::1]/']],
      ['Bypass: fe80::/10', ['http://[fe80::1]/', 'http://[febf::1]:81/'], ['http://[::1]/', 'http://[fec0::1]/', 'http://[2001:db8::1]/']],
      ['Ip: ::1', ['http://[::1]/', 'http://[::1]:81/'], ['http://[::2]/', 'http://example.com/']],
      ['Ip: fd00::/8', ['http://[fd12::1]/', 'http://[fd12::1]:8080/'], ['http://fd12:8080/', 'http://cafe:8080/']],
      ['Ip: 2001:db8::8/125', ['http://[2001:db8::8]/', 'http://[2001:db8::f]/'], ['http://[2001:db8::7]/', 'http://[2001:db8::10]/']],
      ['Bypass: 10.0.0.0/8', ['http://10.1.2.3/'], ['http://11.1.2.3/']],
      ['Bypass: example.com', ['http://example.com/'], ['http://www.example.com/', 'http://other.com/']],
      ['Bypass: .example.com', ['http://www.example.com/'], ['http://example.com/', 'http://other.com/']],
      ['Bypass: example.com:8080', ['http://example.com:8080/', 'https://example.com:8080/'], ['http://example.com/']],
      ['Bypass: cafe:8080', ['http://cafe:8080/'], ['http://cafe/']],
      ['Bypass: [::1]:8080', ['http://[::1]:8080/'], ['http://[::1]/']],
      ['Bypass: https://*.example.com', ['https://www.example.com/', 'https://www.example.com:444/'], ['http://www.example.com/', 'https://other.com/www.example.com/']],
    ])('should match only the expected urls for `%s`', (condition: string, matches: string[], notMatches: string[]) => {
      const rules = importRules(condition);
      expect(rules.length).toBe(1);

      const compiled = ProxyRules.compileRulesSubscription(rules);
      expect(matches.filter(url => !ProxyRules.findMatchedUrlInRules(url, compiled))).toEqual([]);
      expect(notMatches.filter(url => ProxyRules.findMatchedUrlInRules(url, compiled))).toEqual([]);

      expect(matches.filter(url => !matchInPac(compiled, url))).toEqual([]);
      expect(notMatches.filter(url => matchInPac(compiled, url))).toEqual([]);
    });
  });
});
