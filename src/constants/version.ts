import version from '../../version.json';

/**
 * The app's version, "0.<release>": scripts/release.sh adds one to the release
 * number in version.json every time it ships, so each APK shows a higher number.
 */
export const APP_VERSION = `0.${version.release}`;
