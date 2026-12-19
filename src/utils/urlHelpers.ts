/** Drops the scheme and "www.". */
const denormalizeUrl = (url: string): string => {
    return url.replace(/^(https?:\/\/)?(www\.)?/, '');
};

/**
 * Validates a website entry locally — no network call, so it is instant and
 * works offline. We only check that the text LOOKS like a domain (optionally
 * with a path). We deliberately do NOT try to reach the site: many real sites
 * refuse background requests (403/405, auth walls, CORS), and a site being
 * temporarily down shouldn't stop you from blocking it.
 *
 * Accepts: facebook.com, sub.domain.co.uk, example.com/some/path
 * Rejects: empty, "hello world"
 */
const isValidWebsiteInput = (value: string): boolean => {
    const v = denormalizeUrl(value.trim().toLowerCase());
    if (!v || /\s/.test(v)) {
        return false;
    }
    const domain = v.split('/')[0];
    // one or more labels (letters/digits/hyphens) followed by a 2+ letter TLD
    return /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain);
};

/** A name with no ending, like "piratebay" or "piratebay.*" (3+ characters, so it can't catch everything). */
const NAME_ONLY = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?:\.\*)?$/;

/**
 * True for a name-only block ("piratebay.*"): the name with any ending —
 * piratebay.to, piratebay.org — for sites that keep moving domains.
 */
export const isNameOnlySite = (url: string): boolean => url.endsWith('.*');

/**
 * Turns whatever the user typed into the canonical form we store, or null if
 * it isn't a website. Lowercased, no scheme, no "www.", no trailing slash —
 * so "https://www.YouTube.com/" and "youtube.com" are the same block.
 */
export const toBlockableUrl = (input: string): string | null => {
    const trimmed = input.trim().toLowerCase();
    const name = denormalizeUrl(trimmed).replace(/\/+$/, '').match(NAME_ONLY)?.[1];
    if (name && name.length >= 3) {
        return `${name}.*`;
    }
    if (!isValidWebsiteInput(trimmed)) {
        return null;
    }
    return denormalizeUrl(trimmed).replace(/\/+$/, '');
};
