/**
 * @format
 */

import { AppRegistry } from 'react-native';
import notifee from '@notifee/react-native';
import App from './App';
import { name as appName } from './app.json';
import { handlePlanNotificationEvent } from './src/utils/planService';
import { logger } from './src/utils/logger';

// Errors nobody caught go into the problem report too, then are handled as usual.
const usualHandler = global.ErrorUtils?.getGlobalHandler();
global.ErrorUtils?.setGlobalHandler((error, isFatal) => {
    logger.error(isFatal ? 'App error, fatal' : 'App error', error);
    usualHandler?.(error, isFatal);
});

// Plan notification buttons work with the app closed.
notifee.onBackgroundEvent(handlePlanNotificationEvent);

AppRegistry.registerComponent(appName, () => App);
