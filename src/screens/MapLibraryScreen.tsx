import React, { useCallback, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { RouteProp, useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import BackButton from '../components/BackButton';
import BaseScreen from '../components/BaseScreen';
import Button from '../components/Button';
import ChecklistDialog from '../components/ChecklistDialog';
import Dialog, { confirmActions } from '../components/Dialog';
import EmptyState from '../components/EmptyState';
import IconButton from '../components/IconButton';
import IconTile from '../components/IconTile';
import Segmented from '../components/Segmented';
import { ThemedText } from '../components/ThemedText';
import Icon, { IconName } from '../components/Icon';
import { MARK_STYLE } from '../components/map/mapUi';
import { useTheme } from '../context/ThemeContext';
import { gutter, shapes, spacing } from '../theme';
import {
    MapLibraryTab,
    MapMark,
    MapPrefs,
    MapRoute,
    RootStackNavigation,
    RootStackParamList,
    Track,
    TrackSummary,
} from '../types/types';
import {
    DEFAULT_MAP_PREFS,
    deleteMark,
    deleteRoute,
    getMapPrefs,
    getMarks,
    getRoutes,
    setMapPrefs,
} from '../storage';
import { MapFile, formatBytes, mapNative } from '../utils/mapNative';
import { formatCoords, formatDistance, formatDuration, pathLength } from '../utils/geo';
import { buildGpx, gpxFileName } from '../utils/gpx';
import { fileBaseId } from '../utils/mapStyle';
import { describeImport, importPlaceFiles } from '../utils/importPlaces';
import { shortDate } from '../utils/dates';
import { SurveySummary, buildSurveyGpx, buildSurveyJson, formatClock, surveyFileName, surveyGpxParts, surveyNative } from '../utils/survey';
import { logger } from '../utils/logger';

interface Row {
    key: string;
    icon: IconName;
    /** A place's color; its icon then shows white on it. */
    color?: string;
    title: string;
    detail: string;
    onPress: () => void;
    onLongPress: () => void;
    trailing?: { icon: IconName; label: string; onPress: () => void };
}

const TABS: { value: MapLibraryTab; label: string }[] = [
    { value: 'marks', label: 'Places' },
    { value: 'routes', label: 'Routes' },
    { value: 'tracks', label: 'Tracks' },
    { value: 'surveys', label: 'Surveys' },
    { value: 'maps', label: 'Maps' },
];

type GpxPart = 'marks' | 'routes' | 'tracks' | 'surveys';
const GPX_LABEL: Record<GpxPart, string> = { marks: 'Places', routes: 'Routes', tracks: 'Tracks', surveys: 'Surveys' };

/** Everything saved for the map: places, routes, recorded tracks and offline map files. */
const MapLibraryScreen: React.FC = () => {
    const { colors } = useTheme().theme;
    const navigation = useNavigation<RootStackNavigation>();
    const route = useRoute<RouteProp<RootStackParamList, 'MapLibrary'>>();
    const [tab, setTab] = useState<MapLibraryTab>(route.params?.tab ?? 'marks');
    const [marks, setMarks] = useState<MapMark[]>([]);
    const [routes, setRoutes] = useState<MapRoute[]>([]);
    const [tracks, setTracks] = useState<TrackSummary[]>([]);
    const [surveys, setSurveys] = useState<SurveySummary[]>([]);
    const [surveyMenu, setSurveyMenu] = useState<SurveySummary | null>(null);
    const [files, setFiles] = useState<MapFile[]>([]);
    const [prefs, setPrefs] = useState<MapPrefs>(DEFAULT_MAP_PREFS);
    const [folder, setFolder] = useState('');
    const [loaded, setLoaded] = useState(false);
    const [confirm, setConfirm] = useState<{ title: string; message: string; run: () => Promise<unknown> } | null>(null);
    const [notice, setNotice] = useState<{ title: string; message: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const [exporting, setExporting] = useState(false);
    /** While several files are imported. */
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

    const load = useCallback(async () => {
        try {
            const [m, r, t, f, p] = await Promise.all([
                getMarks(),
                getRoutes(),
                mapNative.listTracks(),
                mapNative.listMaps(),
                getMapPrefs(),
            ]);
            setMarks([...m].sort((a, b) => b.createdAt - a.createdAt));
            setRoutes([...r].sort((a, b) => b.createdAt - a.createdAt));
            setTracks(t);
            setFiles(f);
            setPrefs(p);
            mapNative.mapsFolder().then(setFolder).catch(() => undefined);
            if (surveyNative.available) {
                surveyNative.list().then(setSurveys).catch(e => logger.warn('Could not load surveys', e));
            }
        } catch (error) {
            logger.warn('Could not load map library', error);
        } finally {
            setLoaded(true);
        }
    }, []);

    useFocusEffect(
        useCallback(() => {
            load();
        }, [load]),
    );

    const units = prefs.units;
    // pop: back to the map that's already open. Without it a second map opens on top of the first.
    const show = (kind: 'mark' | 'route' | 'track', id: string) =>
        navigation.navigate('Map', { show: { kind, id } }, { pop: true });
    const go = (kind: 'mark' | 'route', id: string) => navigation.navigate('Map', { navigate: { kind, id } }, { pop: true });

    // ---- import / export ----------------------------------------------------------

    const importPlaces = async () => {
        setBusy(true);
        try {
            const picked = await mapNative.pickPlaces();
            if (!picked) {
                return;
            }
            const totals = await importPlaceFiles(picked, (done, total) => setProgress(total > 1 ? { done, total } : null));
            setNotice(describeImport(totals));
            const first = (['marks', 'routes', 'tracks', 'surveys'] as const).find(k => totals[k] > 0);
            if (first) {
                setTab(first);
            }
        } catch (e: any) {
            setNotice({ title: 'Could not import', message: e?.message ?? 'Those files could not be read.' });
        } finally {
            setProgress(null);
            setBusy(false);
            load();
        }
    };

    /** Everything picked as one GPX file, for other apps. */
    const exportPicked = async (keys: GpxPart[]) => {
        setExporting(false);
        setBusy(true);
        try {
            const full: Track[] = [];
            for (const t of keys.includes('tracks') ? tracks : []) {
                const track = await mapNative.getTrack(t.id);
                if (!track) {
                    throw new Error(`The track “${t.name}” could not be read.`);
                }
                full.push(track);
            }
            const waypointsXml: string[] = [];
            const tracksXml: string[] = [];
            for (const sv of keys.includes('surveys') ? surveys : []) {
                const survey = await surveyNative.get(sv.id);
                if (!survey) {
                    throw new Error(`The survey “${sv.name}” could not be read.`);
                }
                const parts = surveyGpxParts(survey);
                parts.waypoints.forEach(l => waypointsXml.push(l));
                parts.track.forEach(l => tracksXml.push(l));
            }
            await exportGpx(keys.length === 1 ? GPX_LABEL[keys[0]] : 'My map', {
                marks: keys.includes('marks') ? marks : [],
                routes: keys.includes('routes') ? routes : [],
                tracks: full,
                waypointsXml,
                tracksXml,
            });
        } catch (e: any) {
            setNotice({ title: 'Could not export', message: e?.message ?? 'The file could not be saved.' });
        } finally {
            setBusy(false);
        }
    };

    const exportGpx = async (name: string, data: Parameters<typeof buildGpx>[0]) => {
        try {
            await mapNative.saveFile(gpxFileName(name), 'application/gpx+xml', buildGpx(data));
        } catch (e: any) {
            setNotice({ title: 'Could not export', message: e?.message ?? 'The file could not be saved.' });
        }
    };

    const exportTrack = async (summary: TrackSummary) => {
        const track = await mapNative.getTrack(summary.id);
        if (track) {
            exportGpx(track.name, { tracks: [track] });
        }
    };

    const exportSurvey = async (summary: SurveySummary, kind: 'gpx' | 'json') => {
        setSurveyMenu(null);
        try {
            const survey = await surveyNative.get(summary.id);
            if (!survey) {
                throw new Error('The survey file could not be read.');
            }
            await mapNative.saveFile(
                surveyFileName(survey.name, kind),
                kind === 'gpx' ? 'application/gpx+xml' : 'application/json',
                kind === 'gpx' ? buildSurveyGpx(survey) : buildSurveyJson(survey),
            );
        } catch (e: any) {
            setNotice({ title: 'Could not export', message: e?.message ?? 'The file could not be saved.' });
        }
    };

    const importMap = async () => {
        setBusy(true);
        try {
            const file = await mapNative.importMap();
            if (file) {
                await setMapPrefs({ ...prefs, base: fileBaseId(file) });
                load();
                setNotice({ title: 'Map added', message: `${file.name} is now the map. It works without internet.` });
            }
        } catch (e: any) {
            setNotice({ title: 'Could not add map', message: e?.message ?? 'That file could not be used.' });
        } finally {
            setBusy(false);
        }
    };

    // ---- rows -------------------------------------------------------------------

    const ask = (title: string, message: string, run: () => Promise<unknown>) => setConfirm({ title, message, run });

    const rows: Row[] =
        tab === 'marks'
            ? marks.map(m => ({
                  key: m.id,
                  icon: MARK_STYLE[m.kind].icon,
                  color: MARK_STYLE[m.kind].color,
                  title: m.name,
                  detail: m.note || formatCoords(m.lat, m.lon, prefs.coords),
                  onPress: () => show('mark', m.id),
                  onLongPress: () => ask('Delete this place?', `“${m.name}” will be removed.`, () => deleteMark(m.id)),
                  trailing: { icon: 'Navigate', label: `Go to ${m.name}`, onPress: () => go('mark', m.id) },
              }))
            : tab === 'routes'
            ? routes.map(r => ({
                  key: r.id,
                  icon: 'Route',
                  title: r.name,
                  detail: `${formatDistance(pathLength(r.points), units)} · ${r.points.length} points`,
                  onPress: () => show('route', r.id),
                  onLongPress: () => ask('Delete this route?', `“${r.name}” will be removed.`, () => deleteRoute(r.id)),
                  trailing: { icon: 'Navigate', label: `Follow ${r.name}`, onPress: () => go('route', r.id) },
              }))
            : tab === 'tracks'
            ? tracks.map(t => ({
                  key: t.id,
                  icon: 'Activity',
                  title: t.name,
                  detail: `${shortDate(new Date(t.startedAt))} · ${formatDistance(t.distance, units)}${
                      t.endedAt > t.startedAt ? ` · ${formatDuration(t.endedAt - t.startedAt)}` : ''
                  }`,
                  onPress: () => show('track', t.id),
                  onLongPress: () =>
                      ask('Delete this track?', `“${t.name}” will be removed from this phone.`, () => mapNative.deleteTrack(t.id)),
                  trailing: { icon: 'Download', label: `Export ${t.name}`, onPress: () => exportTrack(t) },
              }))
            : tab === 'surveys'
            ? surveys.map(sv => ({
                  key: sv.id,
                  icon: 'Video',
                  title: sv.name,
                  detail: `${shortDate(new Date(sv.startedAt))} · ${formatClock(sv.activeMovementMs)} · ${sv.pointCount} points${
                      sv.markerCount ? ` · ${sv.markerCount} marker${sv.markerCount === 1 ? '' : 's'}` : ''
                  }`,
                  onPress: () => setSurveyMenu(sv),
                  onLongPress: () =>
                      ask('Delete this survey?', `“${sv.name}” and its GPS track will be removed from this phone.`, () =>
                          surveyNative.remove(sv.id),
                      ),
                  trailing: { icon: 'Download', label: `Export ${sv.name}`, onPress: () => setSurveyMenu(sv) },
              }))
            : files.map(f => ({
                  key: f.id,
                  icon: 'Layers',
                  title: f.name,
                  detail: `${f.type === 'vector' ? 'Vector' : 'Raster'} · ${formatBytes(f.size)} · zoom ${f.minZoom}–${f.maxZoom}${
                      prefs.base === fileBaseId(f) ? ' · in use' : ''
                  }`,
                  onPress: () => {
                      setMapPrefs({ ...prefs, base: fileBaseId(f) }).then(() => navigation.navigate('Map', undefined, { pop: true }));
                  },
                  onLongPress: () =>
                      ask('Delete this map?', `${f.name} (${formatBytes(f.size)}) will be deleted from this phone.`, () =>
                          mapNative.removeMap(f.id),
                      ),
              }));

    const empty = {
        marks: { icon: 'Pin' as IconName, title: 'No places yet', text: 'Hold your finger on the map to drop a pin, then save it. Or import files from other apps: GPX, KML, KMZ, TCX or GeoJSON, as many at once as you like.' },
        routes: { icon: 'Route' as IconName, title: 'No routes yet', text: 'Tap Plan route on the map and tap the points to pass, in order.' },
        tracks: { icon: 'Activity' as IconName, title: 'No tracks yet', text: 'Tap Record on the map. It keeps recording with the screen off. Or import tracks from other apps, many files at once.' },
        surveys: { icon: 'Video' as IconName, title: 'No surveys yet', text: 'Tap Survey on the map to record a Water Wolf camera survey with its GPS track.' },
        maps: { icon: 'Layers' as IconName, title: 'No offline maps', text: 'Add an MBTiles or PMTiles file, such as a sea chart, to use the map without internet.' },
    }[tab];

    const renderRow = ({ item, index }: { item: Row; index: number }) => (
        <Pressable
            onPress={item.onPress}
            onLongPress={item.onLongPress}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            style={({ pressed }) => [
                styles.row,
                { backgroundColor: pressed ? colors.elevated : colors.card, borderColor: colors.border },
                index === 0 && styles.first,
                index === rows.length - 1 && styles.last,
                index > 0 && { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
            ]}>
            {item.color ? (
                <View style={[styles.disc, { backgroundColor: item.color }]}>
                    <Icon name={item.icon} size={16} tint="#FFFFFF" strokeWidth={2.2} />
                </View>
            ) : (
                <IconTile icon={item.icon} size={32} tone="neutral" />
            )}
            <View style={styles.rowText}>
                <ThemedText weight="medium" numberOfLines={1}>
                    {item.title}
                </ThemedText>
                <ThemedText size="small" color="muted" numberOfLines={1} tabular>
                    {item.detail}
                </ThemedText>
            </View>
            {item.trailing && (
                <IconButton icon={item.trailing.icon} accessibilityLabel={item.trailing.label} onPress={item.trailing.onPress} />
            )}
        </Pressable>
    );

    const footer =
        tab === 'maps' ? (
            <View style={styles.footer}>
                <Button label="Add map file" icon="Plus" iconLeading onPress={importMap} loading={busy} />
                {!!folder && (
                    <ThemedText size="small" color="muted" style={styles.hint}>
                        Big maps can also be copied over USB into {folder}
                    </ThemedText>
                )}
                {rows.length > 0 && (
                    <ThemedText size="small" color="muted" style={styles.hint}>
                        Tap a map to use it. Hold to delete.
                    </ThemedText>
                )}
            </View>
        ) : rows.length > 0 ? (
            <ThemedText size="small" color="muted" style={[styles.hint, styles.footer]}>
                {tab === 'surveys' ? 'Tap to export. Hold to delete.' : 'Tap to show on the map. Hold to delete.'}
            </ThemedText>
        ) : null;

    const counts: Record<GpxPart, number> = { marks: marks.length, routes: routes.length, tracks: tracks.length, surveys: surveys.length };
    const gpxItems = (Object.keys(GPX_LABEL) as GpxPart[])
        .filter(k => counts[k] > 0)
        .map(k => ({ key: k, label: GPX_LABEL[k], detail: `${counts[k]}` }));

    return (
        <BaseScreen
            title="Saved"
            subtitle="Places, routes, tracks, surveys and maps"
            headerLeft={<BackButton />}
            headerRight={
                <View style={styles.headerButtons}>
                    <IconButton icon="Upload" variant="outline" accessibilityLabel="Import files from other apps" onPress={() => !busy && importPlaces()} />
                    {gpxItems.length > 0 && (
                        <IconButton
                            icon="Download"
                            variant="outline"
                            accessibilityLabel="Export as GPX"
                            onPress={() => !busy && setExporting(true)}
                            style={styles.headerGap}
                        />
                    )}
                </View>
            }>
            <Segmented options={TABS} value={tab} onChange={setTab} style={styles.tabs} />
            {progress && (
                <ThemedText size="small" color="muted" align="center" tabular style={styles.progress}>
                    Importing file {progress.done + 1} of {progress.total}…
                </ThemedText>
            )}
            {loaded && rows.length === 0 ? (
                <View>
                    <EmptyState icon={empty.icon} title={empty.title} text={empty.text}>
                        {tab !== 'maps' ? (
                            <Button
                                label="Import files"
                                icon="Upload"
                                iconLeading
                                variant="secondary"
                                onPress={importPlaces}
                                loading={busy}
                                style={styles.emptyButton}
                            />
                        ) : null}
                    </EmptyState>
                    {tab === 'maps' && footer}
                </View>
            ) : (
                <FlatList
                    data={rows}
                    keyExtractor={r => r.key}
                    renderItem={renderRow}
                    contentContainerStyle={styles.list}
                    ListFooterComponent={footer}
                />
            )}

            <Dialog
                visible={!!confirm}
                onClose={() => setConfirm(null)}
                title={confirm?.title ?? ''}
                message={confirm?.message}
                icon="Trash"
                tone="danger"
                actions={confirmActions(
                    () => setConfirm(null),
                    'Delete',
                    async () => {
                        const c = confirm;
                        setConfirm(null);
                        await c?.run().catch(() => undefined);
                        load();
                    },
                    true,
                )}
            />
            <Dialog
                visible={!!surveyMenu}
                onClose={() => setSurveyMenu(null)}
                title={surveyMenu?.name ?? ''}
                message={
                    surveyMenu
                        ? `Moving ${formatClock(surveyMenu.activeMovementMs)} of ${formatClock(surveyMenu.totalElapsedMs)} since the camera started · ${formatDistance(surveyMenu.distance, units)}. Export the GPS track as GPX, or everything (times, line and depth, markers, points) as JSON.`
                        : undefined
                }
                icon="Download"
                actions={
                    surveyMenu
                        ? [
                              { label: 'GPX', variant: 'secondary', onPress: () => exportSurvey(surveyMenu, 'gpx') },
                              { label: 'JSON', onPress: () => exportSurvey(surveyMenu, 'json') },
                          ]
                        : undefined
                }
            />
            <ChecklistDialog
                visible={exporting}
                onClose={() => setExporting(false)}
                icon="Download"
                title="Export as GPX"
                message="One file that other map and sports apps can open. For a backup of the app, use Export data in Settings."
                items={gpxItems}
                initial={tab === 'maps' || counts[tab] === 0 ? undefined : [tab]}
                confirmLabel="Export"
                onConfirm={exportPicked}
            />
            <Dialog visible={!!notice} onClose={() => setNotice(null)} title={notice?.title ?? ''} message={notice?.message} />
        </BaseScreen>
    );
};

const styles = StyleSheet.create({
    headerButtons: {
        flexDirection: 'row',
    },
    headerGap: {
        marginLeft: spacing.sm,
    },
    tabs: {
        marginHorizontal: gutter,
        marginTop: spacing.xs,
        marginBottom: spacing.md,
    },
    progress: {
        marginBottom: spacing.md,
    },
    list: {
        paddingBottom: spacing.xl,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        marginHorizontal: gutter,
        paddingLeft: spacing.md,
        paddingRight: spacing.sm,
        paddingVertical: spacing.sm + 2,
        borderLeftWidth: shapes.borderWidth.thin,
        borderRightWidth: shapes.borderWidth.thin,
    },
    first: {
        borderTopWidth: shapes.borderWidth.thin,
        borderTopLeftRadius: shapes.borderRadius.large,
        borderTopRightRadius: shapes.borderRadius.large,
    },
    last: {
        borderBottomWidth: shapes.borderWidth.thin,
        borderBottomLeftRadius: shapes.borderRadius.large,
        borderBottomRightRadius: shapes.borderRadius.large,
    },
    disc: {
        width: 32,
        height: 32,
        borderRadius: 16,
        alignItems: 'center',
        justifyContent: 'center',
    },
    rowText: {
        flex: 1,
        marginLeft: spacing.sm + 2,
    },
    footer: {
        marginHorizontal: gutter,
        marginTop: spacing.md,
    },
    hint: {
        marginTop: spacing.sm,
    },
    emptyButton: {
        marginTop: spacing.md,
    },
});

export default MapLibraryScreen;
