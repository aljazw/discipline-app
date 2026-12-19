/** What the block list stores for what the user types. */
import { isNameOnlySite, toBlockableUrl } from '../src/utils/urlHelpers';

test('domains are stored bare', () => {
    expect(toBlockableUrl('https://www.YouTube.com/')).toBe('youtube.com');
    expect(toBlockableUrl('facebook.com/watch')).toBe('facebook.com/watch');
    expect(toBlockableUrl('hello world')).toBeNull();
});

test('a name with no ending blocks it with any ending', () => {
    expect(toBlockableUrl('piratebay')).toBe('piratebay.*');
    expect(toBlockableUrl(' PirateBay.* ')).toBe('piratebay.*');
    expect(toBlockableUrl('www.piratebay')).toBe('piratebay.*');
    expect(isNameOnlySite('piratebay.*')).toBe(true);
    expect(isNameOnlySite('piratebay.to')).toBe(false);
    // Too short to be safe.
    expect(toBlockableUrl('ab')).toBeNull();
    expect(toBlockableUrl('piratebay/path')).toBeNull();
});
