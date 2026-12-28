import { NativeModules } from 'react-native';

/* eslint-disable no-console -- this module is the app's single sanctioned place for console output. */

/**
 * Logs only in development builds, so release builds stay quiet. Use for
 * errors that are recovered from (we keep going, but want to know in dev).
 */
/** Problems also go into the report the user can share from Map layers. */
const report = (message: string, error?: unknown) => {
    const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    NativeModules.MapNative?.log?.(`problem: ${message}${detail ? ` (${detail.slice(0, 300)})` : ''}`);
};

export const logger = {
    warn: (message: string, error?: unknown) => {
        report(message, error);
        if (__DEV__) {
            console.warn(message, error);
        }
    },
    error: (message: string, error?: unknown) => {
        report(message, error);
        if (__DEV__) {
            console.error(message, error);
        }
    },
};
