import { GeneralOptions } from '../core/definitions';

describe('GeneralOptions', () => {
  it('should copy deleteRuleWhenDisabledFromPopup from source', () => {
    const options = new GeneralOptions();

    options.CopyFrom({
      deleteRuleWhenDisabledFromPopup: true
    });

    expect(options.deleteRuleWhenDisabledFromPopup).toBe(true);
  });

  it('should compare deleteRuleWhenDisabledFromPopup in Equals', () => {
    const left = new GeneralOptions();
    const right = new GeneralOptions();

    right.deleteRuleWhenDisabledFromPopup = true;

    expect(left.Equals(right)).toBe(false);

    left.deleteRuleWhenDisabledFromPopup = true;

    expect(left.Equals(right)).toBe(true);
  });

  it('should disable bypassPerOrigin for new settings', () => {
    expect(new GeneralOptions().bypassPerOrigin).toBe(false);
  });

  it('should keep bypassPerOrigin disabled for settings saved before it existed', () => {
    const options = new GeneralOptions();

    options.CopyFrom({ proxyPerOrigin: true });

    expect(options.bypassPerOrigin).toBe(false);
  });

  it('should copy bypassPerOrigin from source', () => {
    const options = new GeneralOptions();

    options.CopyFrom({ bypassPerOrigin: true });

    expect(options.bypassPerOrigin).toBe(true);
  });

  it('should compare bypassPerOrigin in Equals', () => {
    const left = new GeneralOptions();
    const right = new GeneralOptions();

    right.bypassPerOrigin = true;

    expect(left.Equals(right)).toBe(false);
  });
});
