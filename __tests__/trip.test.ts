/** Whole trips, simulated with noisy GPS: the guidance must never skip, stall or finish early. */
jest.mock('react-native', () => {
    const store = new Map<string, string>();
    return {
        NativeModules: {
            SharedStorage: {
                store,
                getItem: jest.fn(async (key: string) => store.get(key) ?? null),
                setItem: jest.fn(async (key: string, value: string) => {
                    store.set(key, value);
                    return true;
                }),
            },
        },
    };
});
jest.mock('../src/components/Icon', () => ({ isIconName: (v: unknown) => typeof v === 'string' }));

import { LngLat, MapMark, MapRoute } from '../src/types/types';
import { bearing, distance, metersPerPixel, nearestPlace, routeProgress } from '../src/utils/geo';
import { clearStorageCache } from '../src/storage/core';
import { getMapNav, setMapNav } from '../src/storage';

const { SharedStorage } = jest.requireMock('react-native').NativeModules;

beforeEach(() => {
    SharedStorage.store.clear();
    clearStorageCache();
});

/** Deterministic noise in [-1, 1]. */
const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 2147483648 - 1;
};

const M_PER_DEG = 111_195;
const jitter = (p: LngLat, meters: number, r: () => number): LngLat => [
    p[0] + (r() * meters) / (M_PER_DEG * Math.cos((p[1] * Math.PI) / 180)),
    p[1] + (r() * meters) / M_PER_DEG,
];

/** Points every `step` meters along the route. */
const along = (route: LngLat[], step: number): LngLat[] => {
    const out: LngLat[] = [route[0]];
    for (let i = 1; i < route.length; i++) {
        const len = distance(route[i - 1], route[i]);
        for (let d = step; d < len; d += step) {
            const f = d / len;
            out.push([route[i - 1][0] + (route[i][0] - route[i - 1][0]) * f, route[i - 1][1] + (route[i][1] - route[i - 1][1]) * f]);
        }
        out.push(route[i]);
    }
    return out;
};

/** Drives a route; returns the leg after each position and whether/when it finished. */
const drive = (route: LngLat[], path: LngLat[]) => {
    let leg = 0;
    const legs: number[] = [];
    let finishedAt = -1;
    path.forEach((pos, i) => {
        const p = routeProgress(route, pos, leg);
        expect(p.leg).toBeGreaterThanOrEqual(leg);
        leg = p.leg;
        legs.push(leg);
        if (p.finished && finishedAt < 0) {
            finishedAt = i;
        }
    });
    return { legs, finishedAt };
};

const ZIGZAG: LngLat[] = [[14.2, 44.4], [14.3, 44.45], [14.25, 44.55], [14.4, 44.6], [14.35, 44.75], [14.5, 44.8]];

describe('driving a route', () => {
    test('with GPS noise it visits every leg in order and finishes only at the end', () => {
        const r = rng(7);
        for (const noise of [0, 5, 15]) {
            const path = along(ZIGZAG, 40).map(p => jitter(p, noise, r));
            const { legs, finishedAt } = drive(ZIGZAG, path);
            expect(finishedAt).toBeGreaterThan(path.length - 12);
            expect(new Set(legs.slice(0, finishedAt))).toEqual(new Set([0, 1, 2, 3, 4]));
            // Steps by one at most.
            legs.forEach((l, i) => i > 0 && expect(l - legs[i - 1]).toBeLessThanOrEqual(1));
        }
    });

    test('an out-and-back route does not finish at the start', () => {
        const out: LngLat[] = [[14.2, 44.4], [14.3, 44.5], [14.2, 44.4]];
        const start = routeProgress(out, out[0], 0);
        expect(start.finished).toBe(false);
        expect(start.leg).toBe(0);
        const { finishedAt, legs } = drive(out, along(out, 50));
        expect(legs[3]).toBe(0);
        expect(finishedAt).toBeGreaterThan(legs.length - 8);
    });

    test('a loop with a point near the start does not skip legs', () => {
        const loop: LngLat[] = [[14.2, 44.4], [14.4, 44.4], [14.4, 44.6], [14.2, 44.6], [14.2, 44.4005]];
        const r = rng(3);
        const { legs, finishedAt } = drive(loop, along(loop, 60).map(p => jitter(p, 10, r)));
        expect(finishedAt).toBeGreaterThan(legs.length - 8);
        expect(new Set(legs)).toContain(3);
    });

    test('a hairpin keeps the right leg', () => {
        // Up, then back down a hair to the side: the second leg runs 100 m from the first.
        const hairpin: LngLat[] = [[14.2, 44.4], [14.2, 44.5], [14.2012, 44.4], [14.4, 44.4]];
        const { legs, finishedAt } = drive(hairpin, along(hairpin, 30));
        expect(legs.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
        expect(finishedAt).toBeGreaterThan(legs.length - 10);
        expect(new Set(legs)).toEqual(new Set([0, 1, 2]));
    });

    test('starting midway through a route (leg given) continues from there', () => {
        const p = routeProgress(ZIGZAG, ZIGZAG[2], 2);
        expect(p.leg).toBe(2);
        expect(p.finished).toBe(false);
    });

    test('duplicate points and tiny legs never stall or crash', () => {
        const dup: LngLat[] = [[14.2, 44.4], [14.2, 44.4], [14.2, 44.4], [14.3, 44.4], [14.3, 44.4], [14.4, 44.4]];
        const { legs, finishedAt } = drive(dup, along(dup, 40));
        expect(finishedAt).toBeGreaterThan(legs.length - 10);
        for (const pos of along(dup, 200)) {
            const p = routeProgress(dup, pos, 0);
            expect(Number.isFinite(p.toNext) && Number.isFinite(p.remaining) && Number.isFinite(p.offCourse)).toBe(true);
        }
    });

    test('far from the route it still gives finite numbers and a leg that makes sense', () => {
        for (const far of [[0, 0], [90, 80], [-170, -60], [14.3, 44.5]] as LngLat[]) {
            const p = routeProgress(ZIGZAG, far, 0);
            expect(p.leg).toBe(0);
            expect(Number.isFinite(p.toNext)).toBe(true);
            expect(Number.isFinite(p.bearingToNext)).toBe(true);
            expect(Number.isFinite(p.offCourse)).toBe(true);
        }
    });

    test('an empty or one-point route is finished, not a crash', () => {
        expect(routeProgress([], [14, 44], 0).finished).toBe(true);
        expect(routeProgress([[14, 44]], [14, 44], 0).finished).toBe(true);
    });

    test('crossing the date line keeps distances right', () => {
        const route: LngLat[] = [[179.99, 10], [-179.99, 10]];
        expect(distance(route[0], route[1])).toBeLessThan(3000);
        expect(routeProgress(route, [-180, 10], 0).toNext).toBeLessThan(3000);
        expect(bearing(route[0], route[1])).toBeCloseTo(90, 0);
    });

    test('remaining shrinks steadily along a clean drive', () => {
        let leg = 0;
        let last = Infinity;
        for (const pos of along(ZIGZAG, 100)) {
            const p = routeProgress(ZIGZAG, pos, leg);
            leg = p.leg;
            expect(p.remaining).toBeLessThanOrEqual(last + 1);
            last = p.remaining;
        }
    });
});

describe('tapping a mark', () => {
    const mark = (id: string, lon: number, lat: number): MapMark => ({
        id,
        name: id,
        kind: 'spot',
        lat,
        lon,
        note: '',
        createdAt: 0,
    });
    const marks = [mark('a', 14.5, 45.0), mark('b', 14.5002, 45.0)];

    test('picks the mark under the finger, the closest of two, at any zoom', () => {
        for (const zoom of [6, 10, 14, 17]) {
            const px = metersPerPixel(45, zoom);
            const dLon = (10 * px) / (M_PER_DEG * Math.cos((45 * Math.PI) / 180));
            expect(nearestPlace([marks[0]], [14.5 + dLon, 45.0], zoom)?.id).toBe('a');
            expect(nearestPlace([marks[0]], [14.5 + dLon * 6, 45.0], zoom)).toBeNull();
        }
        expect(nearestPlace(marks, [14.50019, 45.0], 17)?.id).toBe('b');
    });

    test('an empty map never matches', () => {
        expect(nearestPlace([], [14.5, 45], 12)).toBeNull();
    });
});

describe('a saved trip', () => {
    const route: MapRoute = { id: 'r', name: 'R', points: ZIGZAG, createdAt: 1 };
    const place: MapMark = { id: 'm', name: 'Reef', kind: 'fish', lat: 44.5, lon: 14.3, note: '', createdAt: 1 };

    test('survives a restart, to a place and to a route', async () => {
        await setMapNav({ kind: 'mark', mark: place });
        clearStorageCache();
        expect(await getMapNav()).toEqual({ kind: 'mark', mark: place });
        await setMapNav({ kind: 'route', route, leg: 3 });
        clearStorageCache();
        expect(await getMapNav()).toEqual({ kind: 'route', route, leg: 3 });
    });

    test('stopping clears it; damage or nonsense gives no trip instead of a crash', async () => {
        await setMapNav({ kind: 'mark', mark: place });
        await setMapNav(null);
        expect(await getMapNav()).toBeNull();
        for (const bad of ['{', '[]', '{"kind":"route"}', '{"kind":"mark","mark":{"id":"x"}}', '{"kind":"route","route":{"id":"r","points":[[1,1]]}}']) {
            SharedStorage.store.set('@map_nav', bad);
            clearStorageCache();
            expect(await getMapNav()).toBeNull();
        }
    });

    test('a leg out of range is pulled back into the route', async () => {
        SharedStorage.store.set('@map_nav', JSON.stringify({ kind: 'route', route, leg: 99 }));
        clearStorageCache();
        const nav = await getMapNav();
        expect(nav?.kind === 'route' && nav.leg).toBe(ZIGZAG.length - 2);
    });
});

describe('a running habit timer', () => {
    test('survives a restart and clears', async () => {
        const { getHabitTimer, setHabitTimer } = require('../src/storage');
        const timer = { habitId: 'h1', date: '2026-12-11', startedAt: 1000, endsAt: 61000 };
        await setHabitTimer(timer);
        clearStorageCache();
        expect(await getHabitTimer()).toEqual(timer);
        await setHabitTimer(null);
        expect(await getHabitTimer()).toBeNull();
        SharedStorage.store.set('@habit_timer', '{"habitId":1}');
        clearStorageCache();
        expect(await getHabitTimer()).toBeNull();
    });
});
