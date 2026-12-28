import { CommonActions, StackActions, StackRouter } from '@react-navigation/native';

/** Going to a screen that is already open must return to it, never stack a second copy (see { pop: true }). */
const routeNames = ['BottomTabs', 'AddSite', 'Schedule', 'PlanCall', 'HabitTimer', 'Map', 'MapLibrary', 'ApneaTable'];
const router = StackRouter({});
const options = { routeNames, routeParamList: {}, routeGetIdList: {} };

const after = (open: string[], action: any): string[] => {
    const state: any = {
        ...router.getInitialState(options),
        routes: open.map(name => ({ key: name, name })),
        index: open.length - 1,
    };
    const next: any = router.getStateForAction(state, action, options);
    return next.routes.map((r: any) => r.name);
};
const go = (name: string, pop?: boolean) => CommonActions.navigate(name, { x: 1 }, { pop });

describe('screens open once', () => {
    it('shows why pop is needed: without it a second map opens on top', () => {
        expect(after(['BottomTabs', 'Map', 'MapLibrary'], go('Map'))).toEqual(['BottomTabs', 'Map', 'MapLibrary', 'Map']);
    });
    it('a saved place goes back to the open map', () => {
        expect(after(['BottomTabs', 'Map', 'MapLibrary'], go('Map', true))).toEqual(['BottomTabs', 'Map']);
    });
    it('a finished habit timer or a saved block goes back to the tabs', () => {
        expect(after(['BottomTabs', 'HabitTimer'], go('BottomTabs', true))).toEqual(['BottomTabs']);
        expect(after(['BottomTabs', 'AddSite', 'Schedule'], go('BottomTabs', true))).toEqual(['BottomTabs']);
    });
    it('starting a habit replaces its call', () => {
        expect(after(['BottomTabs', 'PlanCall'], StackActions.replace('HabitTimer'))).toEqual(['BottomTabs', 'HabitTimer']);
    });
    it('customizing an apnea table opens a new screen', () => {
        expect(after(['BottomTabs', 'ApneaTable'], go('ApneaTable'))).toEqual(['BottomTabs', 'ApneaTable']);
        expect(after(['BottomTabs', 'ApneaTable'], StackActions.push('ApneaTable'))).toEqual(['BottomTabs', 'ApneaTable', 'ApneaTable']);
    });
});
