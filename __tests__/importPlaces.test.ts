/** Importing many files from other apps at once. */
jest.mock('react-native', () => {
    const store = new Map<string, string>();
    const files: Record<string, unknown> = {};
    const tracks: any[] = [];
    return {
        Platform: { OS: 'android' },
        PermissionsAndroid: {},
        NativeEventEmitter: jest.fn(() => ({ addListener: jest.fn() })),
        NativeModules: {
            SharedStorage: {
                store,
                getItem: jest.fn(async (key: string) => store.get(key) ?? null),
                setItem: jest.fn(async (key: string, value: string) => {
                    store.set(key, value);
                    return true;
                }),
            },
            MapNative: {
                files,
                tracks,
                listTracks: jest.fn(async () =>
                    JSON.stringify(tracks.map(({ points, ...t }) => ({ ...t, pointCount: points.length, preview: [] }))),
                ),
                saveTrack: jest.fn(async (json: string) => tracks.push(JSON.parse(json)) > 0),
                readPlaces: jest.fn(async (uri: string) => {
                    if (!files[uri]) {
                        throw new Error('Could not open that file.');
                    }
                    return JSON.stringify({ marks: [], routes: [], tracks: [], surveys: 0, surveysKept: 0, ...(files[uri] as object) });
                }),
            },
        },
    };
});
jest.mock('../src/components/Icon', () => ({ isIconName: (v: unknown) => typeof v === 'string' }));

import { getMarks, getRoutes } from '../src/storage';
import { clearStorageCache } from '../src/storage/core';
import { buildGpx } from '../src/utils/gpx';
import { describeImport, importPlaceFiles } from '../src/utils/importPlaces';

const { SharedStorage, MapNative } = jest.requireMock('react-native').NativeModules;
const T0 = Date.UTC(2026, 4, 14, 10);
const pick = (...uris: string[]) => uris.map(uri => ({ uri, name: `${uri}.gpx` }));

beforeEach(() => {
    SharedStorage.store.clear();
    clearStorageCache();
    MapNative.tracks.length = 0;
    Object.keys(MapNative.files).forEach(k => delete MapNative.files[k]);
    MapNative.files.a = {
        marks: [{ name: 'Reef', lat: 45.1, lon: 14.2, note: 'deep' }],
        tracks: [{ name: 'Ride', points: [[46, 14, 300, T0], [46.01, 14, 310, T0 + 60_000]] }],
    };
    MapNative.files.b = {
        marks: [{ name: 'Reef', lat: 45.1, lon: 14.2, note: '' }, { name: 'Wreck', lat: 45.3, lon: 14.4, note: '' }],
        routes: [{ name: 'Out', points: [[45, 14], [45.1, 14.1]] }],
        surveys: 1,
    };
});

it('imports every file, and one bad file does not stop the rest', async () => {
    const steps: string[] = [];
    const t = await importPlaceFiles(pick('a', 'broken', 'b'), (d, n) => steps.push(`${d}/${n}`));
    expect(t).toMatchObject({ marks: 2, routes: 1, tracks: 1, surveys: 1, known: 1 });
    expect(t.failed).toEqual([{ name: 'broken.gpx', message: 'Could not open that file.' }]);
    expect(steps).toEqual(['0/3', '1/3', '2/3']);
    expect((await getMarks()).map(m => m.name)).toEqual(['Reef', 'Wreck']);
    expect((await getRoutes())[0].points[0]).toEqual([14, 45]);
    expect(MapNative.tracks[0]).toMatchObject({ name: 'Ride', startedAt: T0, endedAt: T0 + 60_000 });
    expect(MapNative.tracks[0].distance).toBeGreaterThan(1100);
    const said = describeImport(t);
    expect(said.title).toBe('Imported');
    expect(said.message).toContain('Added 2 places, 1 route, 1 track, 1 survey.');
    expect(said.message).toContain('broken.gpx: Could not open that file.');
});

it('importing the same files again adds nothing', async () => {
    await importPlaceFiles(pick('a'));
    const again = await importPlaceFiles(pick('a', 'a'));
    expect(again).toMatchObject({ marks: 0, tracks: 0, known: 4 });
    expect(describeImport(again).title).toBe('Nothing new');
    expect(MapNative.tracks).toHaveLength(1);
});

it('puts waypoints first and tracks last in a combined GPX', () => {
    const gpx = buildGpx({
        routes: [{ id: 'r', name: 'R', points: [[14, 45], [14, 46]], createdAt: 1 }],
        waypointsXml: ['  <wpt lat="1" lon="2"></wpt>'],
        tracksXml: ['  <trk></trk>'],
    });
    expect(gpx.indexOf('<wpt')).toBeLessThan(gpx.indexOf('<rte>'));
    expect(gpx.indexOf('<rte>')).toBeLessThan(gpx.indexOf('<trk>'));
    expect(gpx.trim().endsWith('</gpx>')).toBe(true);
});
