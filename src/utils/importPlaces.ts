/**
 * Puts the places, routes and tracks read from other apps' files on the map.
 * Any number of files at once; importing the same one again adds nothing twice.
 */
import { LngLat, MapMark, MapRoute, Track, TrackSummary } from '../types/types';
import { addMarks, addRoutes, getMarks, getRoutes } from '../storage';
import { newId } from './dates';
import { pathLength } from './geo';
import { ImportedPlaces, PickedFile, mapNative } from './mapNative';

export interface ImportTotals {
    marks: number;
    routes: number;
    tracks: number;
    surveys: number;
    /** Already on the phone, so left out. */
    known: number;
    failed: { name: string; message: string }[];
}

/** Turns an imported line into a saved track, with distance and times worked out. */
export const toTrack = (name: string, pts: [number, number, number, number][]): Track => {
    const times = pts.map(p => p[3]).filter(t => t > 0);
    const startedAt = times[0] ?? Date.now();
    return {
        id: newId('t').replace(/[^A-Za-z0-9_-]/g, ''),
        name,
        startedAt,
        endedAt: times[times.length - 1] ?? startedAt,
        distance: pathLength(pts.map(p => [p[1], p[0]] as LngLat)),
        movingMs: 0,
        maxSpeed: 0,
        points: pts.map(([lat, lon, alt, t]) => [lat, lon, alt, t, 0]),
    };
};

const markKey = (m: { name: string; lat: number; lon: number }) => `${m.name}|${m.lat.toFixed(6)}|${m.lon.toFixed(6)}`;
const routeKey = (r: { name: string; points: LngLat[] }) =>
    `${r.name}|${r.points.map(p => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join(' ')}`;
const trackKey = (name: string, points: number, meters: number) => `${name}|${points}|${Math.round(meters)}`;

export const importPlaceFiles = async (
    files: PickedFile[],
    onProgress?: (done: number, total: number) => void,
): Promise<ImportTotals> => {
    const totals: ImportTotals = { marks: 0, routes: 0, tracks: 0, surveys: 0, known: 0, failed: [] };
    const [marks, routes, tracks] = await Promise.all([getMarks(), getRoutes(), mapNative.listTracks()]);
    const seen = new Set([
        ...marks.map(m => `m${markKey(m)}`),
        ...routes.map(r => `r${routeKey(r)}`),
        ...tracks.map((t: TrackSummary) => `t${trackKey(t.name, t.pointCount, t.distance)}`),
    ]);
    const fresh = (key: string) => {
        if (seen.has(key)) {
            totals.known++;
            return false;
        }
        seen.add(key);
        return true;
    };

    // One file at a time, saved before the next is read: a hundred big files never sit in memory together.
    for (let i = 0; i < files.length; i++) {
        onProgress?.(i, files.length);
        const file = files[i];
        try {
            const data: ImportedPlaces = await mapNative.readPlaces(file);
            totals.surveys += data.surveys;
            totals.known += data.surveysKept;

            const now = Date.now();
            const newMarks: MapMark[] = data.marks
                .map((m, n) => ({
                    id: newId('mark'),
                    name: m.name || 'Mark',
                    kind: 'spot' as const,
                    lat: m.lat,
                    lon: m.lon,
                    note: m.note ?? '',
                    createdAt: now + n,
                }))
                .filter(m => fresh(`m${markKey(m)}`));
            const newRoutes: MapRoute[] = data.routes
                .map((r, n) => ({
                    id: newId('route'),
                    name: r.name || 'Route',
                    points: r.points.map(([lat, lon]) => [lon, lat] as LngLat),
                    createdAt: now + n,
                }))
                .filter(r => fresh(`r${routeKey(r)}`));

            if (newMarks.length) {
                if (!(await addMarks(newMarks))) {
                    throw new Error('Its places could not be saved.');
                }
                totals.marks += newMarks.length;
            }
            if (newRoutes.length) {
                if (!(await addRoutes(newRoutes))) {
                    throw new Error('Its routes could not be saved.');
                }
                totals.routes += newRoutes.length;
            }
            for (const t of data.tracks) {
                const track = toTrack(t.name || file.name, t.points);
                if (fresh(`t${trackKey(track.name, track.points.length, track.distance)}`)) {
                    await mapNative.saveTrack(track);
                    totals.tracks++;
                }
            }
        } catch (e: any) {
            totals.failed.push({ name: file.name, message: e?.message ?? 'That file could not be read.' });
        }
    }
    return totals;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What an import did, for the closing dialog. */
export const describeImport = (t: ImportTotals): { title: string; message: string } => {
    const added = [
        t.marks && plural(t.marks, 'place'),
        t.routes && plural(t.routes, 'route'),
        t.tracks && plural(t.tracks, 'track'),
        t.surveys && plural(t.surveys, 'survey'),
    ].filter(Boolean);
    const lines = [added.length ? `Added ${added.join(', ')}.` : 'Nothing new was added.'];
    if (t.known) {
        lines.push(`${t.known} already on this phone, left out.`);
    }
    if (t.failed.length) {
        const shown = t.failed.slice(0, 4).map(f => `${f.name}: ${f.message}`);
        const more = t.failed.length - shown.length;
        lines.push(`Couldn’t read ${plural(t.failed.length, 'file')}:\n${shown.join('\n')}${more > 0 ? `\nand ${more} more` : ''}`);
    }
    return { title: added.length ? 'Imported' : t.failed.length ? 'Could not import' : 'Nothing new', message: lines.join('\n\n') };
};
