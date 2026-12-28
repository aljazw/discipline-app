import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Pressable, Share, StyleSheet, View } from 'react-native';
import { RouteProp, useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
    Camera,
    CircleLayer,
    LineLayer,
    Location,
    MapView,
    MarkerView,
    ShapeSource,
    UserLocation,
} from '@maplibre/maplibre-react-native';
import notifee from '@notifee/react-native';
import Dialog, { confirmActions } from '../components/Dialog';
import TextField from '../components/TextField';
import { ThemedText } from '../components/ThemedText';
import Icon from '../components/Icon';
import LayersDialog, { ImportProgress } from '../components/map/LayersDialog';
import MarkEditor, { MarkDraft } from '../components/map/MarkEditor';
import { DrawPanel, Fix, InfoPanel, NavBanner, NavInfo, SelectionPanel, SheetAction } from '../components/map/MapPanels';
import { MapButton, MarkPin, NumberPin } from '../components/map/mapUi';
import { SurveyPanel, surveySummary } from '../components/map/SurveyPanel';
import { useSurvey } from '../hooks/useSurvey';
import { useAppForeground } from '../hooks/useAppForeground';
import { isSurveyActive, surveyNative } from '../utils/survey';
import { useTheme } from '../context/ThemeContext';
import { gutter, spacing } from '../theme';
import {
    LngLat,
    MapMark,
    MapNav,
    MapPrefs,
    MapRoute,
    OnlineMap,
    RootStackNavigation,
    RootStackParamList,
    Track,
    TrackSummary,
} from '../types/types';
import {
    DEFAULT_MAP_PREFS,
    deleteMark,
    getMapPrefs,
    getMapNav,
    getMarks,
    getRoutes,
    saveMark,
    setMapNav,
    saveRoute,
    setMapPrefs,
} from '../storage';
import {
    ARRIVE_METERS,
    bearing,
    boundsOf,
    distance,
    nearestPlace,
    formatBearing,
    formatCoords,
    formatDistance,
    formatDuration,
    formatEta,
    formatSpeed,
    pathLength,
    routeProgress,
    thin,
    turnText,
} from '../utils/geo';
import { MapFile, RecordingState, hasLocation, mapNative, requestLocation } from '../utils/mapNative';
import {
    SATELLITE_BASE,
    buildStyle,
    fileBaseId,
    isWebUrl,
    onlineMapType,
    resolveBase,
    toggleSatellite,
} from '../utils/mapStyle';
import { haptics } from '../utils/haptics';
import { logger } from '../utils/logger';
import { newId, shortDate } from '../utils/dates';

const IDLE: RecordingState = { status: 'idle', distance: 0, movingMs: 0, maxSpeed: 0, elapsedMs: 0, pointCount: 0 };
/** Where the map opens the very first time: Europe. */
const START = { center: [14.5, 45.5] as LngLat, zoom: 5 };
/** At most this many place pins at once; the rest show when zoomed in. */
const MAX_PINS = 150;
/** Faster than this (m/s) the dot points along the GPS course; slower, with the compass. */
const MOVING = 1.2;
/** Recorded tracks are drawn in violet, apart from routes (accent) and the live track (red). */
const TRACK_COLOR = '#8A6FD1';
/** The Water Wolf survey line and markers: teal, apart from everything else. */
const SURVEY_COLOR = '#119DA4';

/** A position older than this counts as lost while navigating. */
const GPS_STALE_MS = 15_000;
/** Your spot isn't saved from a position rougher than this (meters). */
const SAVE_ACCURACY = 50;
/** Going to your location from further out than this also zooms in. */
const LOCATE_MIN_ZOOM = 10.5;
const LOCATE_ZOOM = 14;
/** "14:32", with the date when it isn't today. */
const whenText = (at: number) => {
    const d = new Date(at);
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString()} ${time}`;
};
const LOCATION_OFF = 'Location is turned off on this phone. Turn it on, then try again.';
/** The phone's own Location switch; taken as on when it can't be read. */
const locationOn = () => surveyNative.gpsEnabled().catch(() => true);
const NO_POSITION =
    'Your phone has not given a position. Check that Location is turned on in the phone’s settings.';
/** How often the position dot is redrawn; the library's default is every frame the screen can show. */
const DOT_FPS = 15;
/** The newest position already shown. The library hands out its last one again when the map reopens. */
let lastFixTime = 0;

type Mode = 'browse' | 'route' | 'measure' | 'mark';
type Selection =
    | { kind: 'point'; pos: LngLat }
    | { kind: 'mark'; mark: MapMark }
    | { kind: 'route'; route: MapRoute }
    | { kind: 'track'; track: TrackSummary };
type Nav = MapNav;

const line = (coords: LngLat[], props: Record<string, unknown> = {}): GeoJSON.Feature => ({
    type: 'Feature',
    properties: props,
    geometry: { type: 'LineString', coordinates: coords },
});
const collection = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });
const points = (coords: LngLat[]) =>
    collection(coords.map(c => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } })));

const pad = (n: number) => `${n}`.padStart(2, '0');
const trackName = (d = new Date()) => `Track ${shortDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** The live track being recorded: state from the service, points fetched as they come. */
const useRecording = () => {
    const [state, setState] = useState<RecordingState>(IDLE);
    const [path, setPath] = useState<LngLat[]>([]);
    const count = useRef(0);
    const id = useRef<string | undefined>(undefined);
    const busy = useRef(false);

    const refresh = useCallback(async () => {
        if (busy.current) {
            return;
        }
        busy.current = true;
        try {
            const s = await mapNative.trackState();
            if (s.id !== id.current) {
                id.current = s.id;
                count.current = 0;
                setPath([]);
            }
            if (s.status !== 'idle' && s.pointCount > count.current) {
                const more = await mapNative.trackPoints(count.current);
                count.current += more.length;
                setPath(prev => [...prev, ...more.map(p => [p[1], p[0]] as LngLat)]);
            }
            setState(s);
        } catch (error) {
            logger.warn('Track refresh failed', error);
        } finally {
            busy.current = false;
        }
    }, []);

    useFocusEffect(
        useCallback(() => {
            refresh();
            const timer = setInterval(refresh, 2000);
            return () => clearInterval(timer);
        }, [refresh]),
    );
    return { state, path, refresh, setState };
};

const MapScreen: React.FC = () => {
    const { theme, isDarkMode } = useTheme();
    const { colors } = theme;
    const navigation = useNavigation<RootStackNavigation>();
    const route = useRoute<RouteProp<RootStackParamList, 'Map'>>();
    const insets = useSafeAreaInsets();

    const [prefs, setPrefsState] = useState<MapPrefs | null>(null);
    const [files, setFiles] = useState<MapFile[]>([]);
    const [serverUrl, setServerUrl] = useState<string | null>(null);
    const [marks, setMarks] = useState<MapMark[]>([]);
    const [routes, setRoutes] = useState<MapRoute[]>([]);
    const [tracks, setTracks] = useState<TrackSummary[]>([]);
    const [shownTrack, setShownTrack] = useState<Track | null>(null);

    const [fix, setFix] = useState<Fix | null>(null);
    const [mapHeading, setMapHeading] = useState(0);
    const [visible, setVisible] = useState<{ ne: LngLat; sw: LngLat } | null>(null);

    const [mode, setMode] = useState<Mode>('browse');
    const [draft, setDraft] = useState<LngLat[]>([]);
    const [selection, setSelection] = useState<Selection | null>(null);
    const [nav, setNav] = useState<Nav | null>(null);

    const [layersOpen, setLayersOpen] = useState(false);
    const [importing, setImporting] = useState<ImportProgress | null>(null);
    const [markEditor, setMarkEditor] = useState<{ pos: LngLat; mark?: MapMark } | null>(null);
    const [deleting, setDeleting] = useState<MapMark | null>(null);
    const [naming, setNaming] = useState<{ kind: 'route' | 'track'; id?: string; name: string; distance?: number } | null>(null);
    const [addingOnline, setAddingOnline] = useState<{ name: string; url: string } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [panelHeight, setPanelHeight] = useState(180);
    const [located, setLocated] = useState(false);
    const [locating, setLocating] = useState(false);
    const [mapReady, setMapReady] = useState(false);
    const [styleReady, setStyleReady] = useState(false);
    const [filesReady, setFilesReady] = useState(false);

    const recording = useRecording();
    const survey = useSurvey();
    const surveyActive = isSurveyActive(survey.state.state);
    const [surveyOpen, setSurveyOpen] = useState(false);
    /** Opens the survey panel by itself once, when the map opens on a running survey. */
    const surveyShown = useRef(false);
    useEffect(() => {
        if (surveyActive && !surveyShown.current) {
            surveyShown.current = true;
            setSurveyOpen(true);
            setLocated(true);
        }
    }, [surveyActive]);
    /** A feature (route, track) was just tapped, so the same tap doesn't also clear the selection. */
    const featurePressAt = useRef(0);
    const lastAlert = useRef('');

    // ---- loading --------------------------------------------------------------

    const loadPlaces = useCallback(async () => {
        const [m, r] = await Promise.all([getMarks(), getRoutes()]);
        setMarks(m);
        setRoutes(r);
        return { marks: m, routes: r };
    }, []);

    const loadFiles = useCallback(async () => {
        try {
            const list = await mapNative.listMaps();
            setFiles(list);
            return list;
        } catch (e) {
            logger.warn('Could not list maps', e);
            return [];
        } finally {
            setFilesReady(true);
        }
    }, []);

    useEffect(() => {
        mapNative
            .serverUrl()
            .then(setServerUrl)
            .catch(e => {
                logger.warn('Tile server failed', e);
                setServerUrl('');
            });
        requestLocation()
            .then(setLocated)
            .catch(() => setLocated(false));
    }, []);

    // Location may have been allowed in the phone's settings meanwhile.
    useAppForeground(() => {
        hasLocation()
            .then(ok => ok && setLocated(true))
            .catch(() => undefined);
    });

    useFocusEffect(
        useCallback(() => {
            loadPlaces()
                .then(({ marks: m, routes: r }) =>
                    // Deleted under Saved meanwhile: its panel goes too.
                    setSelection(s =>
                        (s?.kind === 'mark' && !m.some(x => x.id === s.mark.id)) ||
                        (s?.kind === 'route' && !r.some(x => x.id === s.route.id))
                            ? null
                            : s,
                    ),
                )
                .catch(e => logger.warn('Could not load places', e));
            loadFiles();
            // Another map may have been chosen under Saved.
            getMapPrefs()
                .then(setPrefsState)
                .catch(e => logger.warn('Could not load map prefs', e));
        }, [loadPlaces, loadFiles]),
    );

    useEffect(() => {
        if (prefs?.showTracks) {
            mapNative.listTracks().then(setTracks).catch(() => setTracks([]));
        }
    }, [prefs?.showTracks, recording.state.status]);

    const keepAwake = !!prefs?.keepAwake || !!nav;
    useFocusEffect(
        useCallback(() => {
            mapNative.setKeepAwake(keepAwake);
            return () => mapNative.setKeepAwake(false);
        }, [keepAwake]),
    );

    /** The latest prefs and camera, so neither write overwrites the other with an old copy. */
    const prefsRef = useRef<MapPrefs | null>(null);
    const cameraRef = useRef<MapPrefs['camera']>(undefined);
    /** Go to your location as soon as it is known; touching the map cancels it. */
    const goWhenFound = useRef(false);
    useEffect(() => {
        prefsRef.current = prefs;
    }, [prefs]);

    const savePrefs = useCallback((next: MapPrefs) => {
        setPrefsState(next);
        setMapPrefs({ ...next, camera: cameraRef.current ?? next.camera }).catch(e =>
            logger.warn('Could not save map prefs', e),
        );
    }, []);

    // ---- camera -----------------------------------------------------------------

    const fit = useCallback((coords: LngLat[]) => {
        const b = boundsOf(coords);
        if (!b) {
            return;
        }
        goWhenFound.current = false;
        if (distance(b.ne, b.sw) < 50) {
            mapNative.moveCamera({ center: b.ne, zoom: 16, duration: 600 });
        } else {
            mapNative.moveCamera({
                bounds: [b.sw[0], b.sw[1], b.ne[0], b.ne[1]],
                padding: [100, 60, panelHeight + 40, 60],
                duration: 600,
            });
        }
    }, [panelHeight]);

    const handledTarget = useRef<object | null>(null);

    /** Opened from the saved list: show or navigate to a place, route or track. */
    useEffect(() => {
        const target = route.params?.navigate ?? route.params?.show;
        if (!target || !prefs || !mapReady) {
            return;
        }
        // Each target is shown once; a later re-run (the panel changing size) must not zoom in again.
        if (handledTarget.current === target) {
            return;
        }
        handledTarget.current = target;
        const go = !!route.params?.navigate;
        navigation.setParams({ show: undefined, navigate: undefined });
        (async () => {
            const loaded = await loadPlaces();
            if (target.kind === 'mark') {
                const mark = loaded.marks.find(m => m.id === target.id);
                if (mark) {
                    setSelection({ kind: 'mark', mark });
                    fit([[mark.lon, mark.lat]]);
                    if (go) {
                        startNav({ kind: 'mark', mark });
                    }
                }
            } else if (target.kind === 'route') {
                const r = loaded.routes.find(x => x.id === target.id);
                if (r) {
                    setSelection({ kind: 'route', route: r });
                    fit(r.points);
                    if (go) {
                        startNav({ kind: 'route', route: r, leg: 0 });
                    }
                }
            } else {
                const t = await mapNative.getTrack(target.id);
                if (t) {
                    setShownTrack(t);
                    const summary = (await mapNative.listTracks()).find(s => s.id === t.id);
                    if (summary) {
                        setSelection({ kind: 'track', track: summary });
                    }
                    fit(t.points.map(p => [p[1], p[0]] as LngLat));
                }
            }
        })();
        // startNav is stable enough; re-running on it would replay the target.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [route.params, prefs, mapReady, loadPlaces, fit, navigation]);

    const saveCamera = useRef<ReturnType<typeof setTimeout> | null>(null);
    const onRegionDidChange = useCallback(
        (feature: GeoJSON.Feature<GeoJSON.Point, any>) => {
            const p = feature.properties ?? {};
            setMapHeading(p.heading ?? 0);
            if (Array.isArray(p.visibleBounds) && p.visibleBounds.length === 2) {
                setVisible({ ne: p.visibleBounds[0], sw: p.visibleBounds[1] });
            }
            const center = feature.geometry?.coordinates as LngLat | undefined;
            if (!center || typeof p.zoomLevel !== 'number') {
                return;
            }
            if (saveCamera.current) {
                clearTimeout(saveCamera.current);
            }
            cameraRef.current = { center, zoom: p.zoomLevel };
            saveCamera.current = setTimeout(() => {
                // Only the camera: a map chosen under Saved meanwhile must not be undone.
                getMapPrefs()
                    .then(stored => setMapPrefs({ ...stored, camera: cameraRef.current }))
                    .catch(() => undefined);
            }, 1500);
        },
        [],
    );

    // ---- location ----------------------------------------------------------------

    const onLocation = useCallback((loc: Location) => {
        const c = loc.coords;
        if (typeof c?.latitude !== 'number' || loc.timestamp === lastFixTime) {
            return;
        }
        lastFixTime = loc.timestamp ?? 0;
        const speed = c.speed && c.speed > 0 ? c.speed : 0;
        setFix({
            pos: [c.longitude, c.latitude],
            speed,
            course: speed > MOVING && typeof c.course === 'number' ? c.course : null,
            accuracy: typeof c.accuracy === 'number' ? c.accuracy : null,
            at: Date.now(),
        });
    }, []);

    const moving = !!fix && fix.course !== null;

    // The map goes to your location once, when asked. It never follows or turns by itself.
    const moveTo = useCallback((pos: LngLat) => {
        const { zoom } = cameraRef.current ?? prefsRef.current?.camera ?? START;
        mapNative.moveCamera({
            center: pos,
            ...(zoom < LOCATE_MIN_ZOOM ? { zoom: LOCATE_ZOOM } : {}),
            duration: 600,
        }).then(moved => {
            if (!moved) {
                setError('The map could not be moved. Close the map, open it again and retry.');
            }
        });
    }, []);

    const goToMe = () => {
        if (fix) {
            moveTo(fix.pos);
        }
        // No position yet, or an old one from before the app was out of sight: go when a new one comes.
        goWhenFound.current = !fix || Date.now() - (fix.at ?? 0) > GPS_STALE_MS;
    };

    useEffect(() => {
        if (goWhenFound.current && fix && Date.now() - (fix.at ?? 0) <= GPS_STALE_MS) {
            goWhenFound.current = false;
            moveTo(fix.pos);
        }
    }, [fix, moveTo]);

    /** Counts presses, so an answer to a search the user stopped is ignored. */
    const search = useRef(0);

    const onLocate = async () => {
        if (locating) {
            // Pressed again while looking: stop.
            search.current++;
            goWhenFound.current = false;
            setLocating(false);
            return;
        }
        const mine = ++search.current;
        if (!(await requestLocation())) {
            setError('Allow location access to see where you are on the map.');
            return;
        }
        setLocated(true);
        if (!(await locationOn())) {
            setError(LOCATION_OFF);
            return;
        }
        if (fix && Date.now() - (fix.at ?? 0) <= GPS_STALE_MS) {
            moveTo(fix.pos);
            return;
        }
        // Nothing recent: ask the phone directly, and go there unless the map was touched meanwhile.
        goWhenFound.current = true;
        setLocating(true);
        try {
            const p = await mapNative.locate();
            if (mine !== search.current) {
                return;
            }
            const old = p.ageMs > 0;
            const speed = old ? 0 : Math.max(0, p.speed);
            const pos: LngLat = [p.lon, p.lat];
            setFix({
                pos,
                speed,
                course: speed > MOVING ? p.course : null,
                accuracy: p.accuracy,
                at: Date.now() - p.ageMs,
                old,
            });
            if (goWhenFound.current) {
                goWhenFound.current = false;
                moveTo(pos);
            }
        } catch (e: any) {
            if (mine === search.current) {
                setError(`${NO_POSITION} (${e?.message ?? 'unknown'})`);
            }
        } finally {
            if (mine === search.current) {
                setLocating(false);
            }
        }
    };

    const resetNorth = () => {
        mapNative.moveCamera({ heading: 0, duration: 400 });
    };

    // ---- navigation ------------------------------------------------------------------

    const goToMeRef = useRef(goToMe);
    goToMeRef.current = goToMe;

    const startNav = useCallback((next: Nav) => {
        lastAlert.current = '';
        setNav(next);
        setSelection(null);
        setMode('browse');
        goToMeRef.current();
        haptics.success();
    }, []);

    // A trip survives leaving the map and the app being closed: restore it once, then keep it saved.
    const navRestored = useRef(false);
    useEffect(() => {
        getMapNav()
            .then(saved => {
                if (saved) {
                    setNav(n => n ?? saved);
                    setLocated(true);
                }
            })
            .catch(e => logger.warn('Could not restore navigation', e))
            .finally(() => {
                navRestored.current = true;
            });
    }, []);
    useEffect(() => {
        if (navRestored.current) {
            setMapNav(nav).catch(e => logger.warn('Could not save navigation', e));
        }
    }, [nav]);

    // While navigating, check every few seconds that positions are still coming in.
    const [clock, setClock] = useState(Date.now());
    useEffect(() => {
        if (!nav) {
            return;
        }
        const id = setInterval(() => setClock(Date.now()), 4000);
        return () => clearInterval(id);
    }, [nav]);

    const navInfo: NavInfo | null = useMemo(() => {
        if (!nav || !fix) {
            return nav
                ? {
                      title: nav.kind === 'mark' ? nav.mark.name : nav.route.name,
                      toNext: 0,
                      bearing: 0,
                      remaining: 0,
                      eta: null,
                      arrived: false,
                      gps: 'waiting' as const,
                  }
                : null;
        }
        const age = fix.at ? Math.max(0, clock - fix.at) : 0;
        const stale = age > GPS_STALE_MS ? { gps: 'lost' as const, gpsAge: age } : {};
        if (nav.kind === 'mark') {
            const target: LngLat = [nav.mark.lon, nav.mark.lat];
            const d = distance(fix.pos, target);
            return {
                title: nav.mark.name,
                toNext: d,
                bearing: bearing(fix.pos, target),
                remaining: d,
                eta: formatEta(d, fix.speed),
                arrived: d <= ARRIVE_METERS,
                ...stale,
            };
        }
        const p = routeProgress(nav.route.points, fix.pos, nav.leg);
        return {
            title: nav.route.name,
            toNext: p.toNext,
            bearing: p.bearingToNext,
            remaining: p.remaining,
            eta: formatEta(p.remaining, fix.speed),
            turn: `${turnText(p.turn)} in ${formatDistance(p.toNext, prefs?.units ?? 'metric')}`,
            offCourse: p.offCourse,
            arrived: p.finished,
            ...stale,
        };
    }, [nav, fix, prefs?.units, clock]);

    // Move to the next leg as points are reached, and buzz on approach and arrival.
    useEffect(() => {
        // The last known position isn't progress along the route.
        if (!nav || !fix || fix.old) {
            return;
        }
        if (nav.kind === 'route') {
            const p = routeProgress(nav.route.points, fix.pos, nav.leg);
            if (p.leg !== nav.leg) {
                setNav({ ...nav, leg: p.leg });
                haptics.success();
            }
        }
        if (!navInfo) {
            return;
        }
        const key = nav.kind === 'route' ? `${nav.route.id}:${nav.leg}` : nav.mark.id;
        if (navInfo.arrived && lastAlert.current !== `${key}:arrived`) {
            lastAlert.current = `${key}:arrived`;
            haptics.success();
        } else if (!navInfo.arrived && navInfo.toNext < 100 && lastAlert.current !== `${key}:near`) {
            lastAlert.current = `${key}:near`;
            haptics.warning();
        }
    }, [fix, nav, navInfo]);

    /** Where the dotted "go here" line points. */
    const navTarget = useMemo((): LngLat | null => {
        if (nav?.kind === 'mark') {
            return [nav.mark.lon, nav.mark.lat];
        }
        return nav?.kind === 'route' ? nav.route.points[Math.min(nav.leg + 1, nav.route.points.length - 1)] : null;
    }, [nav]);

    // ---- recording ------------------------------------------------------------------

    const starting = useRef(false);
    const startRecording = async () => {
        // A double tap would start it twice and show an error for a recording that is fine.
        if (starting.current) {
            return;
        }
        starting.current = true;
        try {
            await beginRecording();
        } finally {
            starting.current = false;
        }
    };

    const beginRecording = async () => {
        if (!(await requestLocation())) {
            setError('Allow location access to record a track.');
            return;
        }
        if (!(await locationOn())) {
            setError(LOCATION_OFF);
            return;
        }
        setLocated(true);
        try {
            recording.setState(await mapNative.startTrack(trackName(), prefs?.units ?? 'metric'));
            mapNative.log('recording started');
            haptics.success();
        } catch (e: any) {
            mapNative.log(`recording did not start: ${e?.message}`);
            setError(e?.message ?? 'Could not start recording.');
        }
        recording.refresh();
        // For the live notification. Asked after starting: a prompt that is hidden or never
        // answers used to hold up the recording, and the button seemed dead.
        notifee.requestPermission().catch(() => undefined);
    };

    const pauseResume = async () => {
        try {
            recording.setState(
                recording.state.status === 'paused' ? await mapNative.resumeTrack() : await mapNative.pauseTrack(),
            );
        } catch (e: any) {
            setError(e?.message ?? 'Could not pause or resume the recording.');
        }
    };

    const stopRecording = async () => {
        try {
            const saved = await mapNative.stopTrack();
            recording.setState(IDLE);
            recording.refresh();
            if (saved) {
                haptics.success();
                setNaming({ kind: 'track', id: saved.id, name: saved.name, distance: saved.distance });
            } else {
                setError('No GPS points were recorded, so there was nothing to save.');
            }
        } catch (e: any) {
            setError(e?.message ?? 'Could not save the track.');
        }
    };

    // ---- taps on the map ---------------------------------------------------------------

    const onMapPress = (feature: GeoJSON.Feature) => {
        const coords = (feature.geometry as GeoJSON.Point | undefined)?.coordinates as LngLat | undefined;
        mapNative.log(`map tapped, mode ${mode}`);
        if (mode === 'mark') {
            if (coords) {
                haptics.tap();
                setMode('browse');
                setMarkEditor({ pos: coords });
            }
            return;
        }
        if (mode !== 'browse') {
            if (coords) {
                haptics.tap();
                setDraft(d => [...d, coords]);
            }
            return;
        }
        if (Date.now() - featurePressAt.current < 400) {
            return;
        }
        // A tap on a pin's icon: the pin may not catch the touch itself, so find it from the position.
        if (coords) {
            const zoom = cameraRef.current?.zoom ?? prefsRef.current?.camera?.zoom ?? START.zoom;
            const best = nearestPlace(shownMarks, coords, zoom);
            if (best) {
                haptics.tap();
                setSelection({ kind: 'mark', mark: best });
                return;
            }
        }
        setSelection(null);
    };

    const onMapLongPress = (feature: GeoJSON.Feature) => {
        const coords = (feature.geometry as GeoJSON.Point | undefined)?.coordinates as LngLat | undefined;
        mapNative.log(`map held, mode ${mode}`);
        // One pin that moves with each hold; saved only with Save. It used to save a place
        // every time, so holding a phone on a moving boat filled the map with spots.
        if (mode === 'browse' && coords) {
            haptics.toggle();
            setSelection({ kind: 'point', pos: coords });
        }
    };

    type LinePress = { features: GeoJSON.Feature[]; coordinates?: { latitude: number; longitude: number } };

    /** Drawing or adding a mark: a tap on a line or a pin goes on the map exactly where it was. */
    const drawnThrough = (e: LinePress) => {
        if (mode === 'browse') {
            return false;
        }
        const c = e.coordinates;
        if (c && Number.isFinite(c.latitude) && Number.isFinite(c.longitude)) {
            onMapPress({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [c.longitude, c.latitude] } });
        }
        return true;
    };

    const onRoutePress = (e: LinePress) => {
        if (drawnThrough(e)) {
            return;
        }
        const id = e.features[0]?.properties?.id;
        const r = routes.find(x => x.id === id);
        if (r) {
            featurePressAt.current = Date.now();
            setSelection({ kind: 'route', route: r });
        }
    };

    const onMarkPress = (e: LinePress) => {
        if (drawnThrough(e)) {
            return;
        }
        const id = e.features[0]?.properties?.id;
        const m = shownMarks.find(x => x.id === id);
        if (!m) {
            return;
        }
        featurePressAt.current = Date.now();
        haptics.tap();
        setSelection({ kind: 'mark', mark: m });
    };

    const onTrackPress = (e: LinePress) => {
        if (drawnThrough(e)) {
            return;
        }
        const id = e.features[0]?.properties?.id;
        const t = tracks.find(x => x.id === id) ?? null;
        if (t) {
            featurePressAt.current = Date.now();
            setSelection({ kind: 'track', track: t });
        }
    };

    // ---- places ----------------------------------------------------------------------

    /** Saves a place at once with a numbered name; rename it later with Edit. */
    const quickSave = async (pos: LngLat) => {
        haptics.toggle();
        const spots = marks.filter(m => /^Spot \d+$/.test(m.name)).map(m => Number(m.name.slice(5)));
        const mark: MapMark = {
            id: newId('mark'),
            name: `Spot ${spots.length ? Math.max(...spots) + 1 : 1}`,
            kind: 'spot',
            lat: pos[1],
            lon: pos[0],
            note: '',
            createdAt: Date.now(),
        };
        if (await saveMark(mark)) {
            haptics.success();
            await loadPlaces();
            setSelection({ kind: 'mark', mark });
        } else {
            setError('Could not save the place.');
        }
    };

    const saveHere = () => {
        if (fix && fix.at && Date.now() - (fix.at ?? 0) > GPS_STALE_MS) {
            setError('The GPS signal is lost, so your spot was not saved. Try again when it is back.');
        } else if (fix && fix.accuracy !== null && fix.accuracy > SAVE_ACCURACY) {
            setError(
                `Your position is only known to about ${formatDistance(fix.accuracy, units)}. Wait a moment for a precise one.`,
            );
        } else if (fix) {
            // Pressed again on the same spot: show the one just saved instead of piling up copies.
            const same = marks.find(m => Date.now() - m.createdAt < 60_000 && distance([m.lon, m.lat], fix.pos) < 15);
            if (same) {
                setSelection({ kind: 'mark', mark: same });
            } else {
                quickSave(fix.pos);
            }
        } else {
            setError(located ? 'Still waiting for a GPS fix.' : 'Allow location access to save where you are.');
        }
    };

    const saveMarkDraft = async (d: MarkDraft) => {
        const editing = markEditor;
        setMarkEditor(null);
        if (!editing) {
            return;
        }
        const mark: MapMark = editing.mark
            ? { ...editing.mark, ...d }
            : {
                  id: newId('mark'),
                  ...d,
                  lat: editing.pos[1],
                  lon: editing.pos[0],
                  createdAt: Date.now(),
              };
        if (await saveMark(mark)) {
            haptics.success();
            await loadPlaces();
            setSelection({ kind: 'mark', mark });
        } else {
            setError('Could not save the place.');
        }
    };

    const share = (name: string, pos: LngLat) => {
        const [lon, lat] = pos;
        Share.share({
            message: `${name}\n${formatCoords(lat, lon, prefs?.coords ?? 'dm')}\nhttps://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lon.toFixed(6)}#map=16/${lat.toFixed(6)}/${lon.toFixed(6)}`,
        }).catch(() => undefined);
    };

    const finishDraft = () => {
        if (mode === 'route' && draft.length >= 2) {
            setNaming({ kind: 'route', name: `Route ${shortDate(new Date())}` });
            return;
        }
        setMode('browse');
        setDraft([]);
    };

    const saveName = async () => {
        const n = naming;
        setNaming(null);
        if (!n) {
            return;
        }
        const name = n.name.trim() || (n.kind === 'route' ? 'Route' : trackName());
        if (n.kind === 'route') {
            const r: MapRoute = { id: newId('route'), name, points: draft, createdAt: Date.now() };
            if (await saveRoute(r)) {
                await loadPlaces();
                setSelection({ kind: 'route', route: r });
            } else {
                // The drawn points stay, to try again.
                setError('Could not save the route.');
                return;
            }
            setMode('browse');
            setDraft([]);
        } else if (n.id) {
            await mapNative.renameTrack(n.id, name).catch(() => false);
            if (prefs?.showTracks) {
                mapNative.listTracks().then(setTracks).catch(() => undefined);
            }
        }
    };

    /** Follow a track back (or again) as a route, e.g. back to the harbor. */
    const followTrack = async (summary: TrackSummary, reverse: boolean) => {
        const t = shownTrack?.id === summary.id ? shownTrack : await mapNative.getTrack(summary.id);
        if (!t || t.points.length < 2) {
            return;
        }
        const pts = thin(t.points.map(p => [p[1], p[0]] as LngLat), 30);
        const ordered = reverse ? [...pts].reverse() : pts;
        startNav({
            kind: 'route',
            route: { id: `track:${t.id}`, name: reverse ? `Back along ${t.name}` : t.name, points: ordered, createdAt: 0 },
            leg: 0,
        });
    };

    // ---- map files ----------------------------------------------------------------------

    const importMapFile = async () => {
        const unsubscribe = mapNative.onImportProgress((copied, total) => setImporting({ copied, total }));
        setImporting({ copied: 0, total: 0 });
        try {
            const file = await mapNative.importMap();
            if (file) {
                await loadFiles();
                // Copying takes minutes: the latest settings, not those from when it began.
                const latest = prefsRef.current;
                if (latest) {
                    savePrefs({ ...latest, base: fileBaseId(file) });
                }
                if (file.bounds) {
                    mapNative.moveCamera({ bounds: file.bounds, padding: [40, 40, 40, 40], duration: 800 });
                }
                setLayersOpen(false);
            }
        } catch (e: any) {
            setError(e?.message ?? 'Could not import that map.');
        } finally {
            unsubscribe();
            setImporting(null);
        }
    };

    const addOnlineMap = () => {
        const draftMap = addingOnline;
        if (!draftMap || !prefs) {
            return;
        }
        const url = draftMap.url.trim();
        if (!isWebUrl(url)) {
            setError('Enter a web address starting with https://');
            return;
        }
        const map: OnlineMap = { id: newId('online'), name: draftMap.name.trim() || 'My map', url, type: onlineMapType(url) };
        setAddingOnline(null);
        savePrefs({ ...prefs, custom: [...prefs.custom, map], base: `online:${map.id}` });
    };

    const removeOnlineMap = (map: OnlineMap) => {
        if (prefs) {
            savePrefs({
                ...prefs,
                custom: prefs.custom.filter(m => m.id !== map.id),
                base: prefs.base === `online:${map.id}` ? DEFAULT_MAP_PREFS.base : prefs.base,
            });
        }
    };

    // ---- what's drawn --------------------------------------------------------------------

    // Only what the style uses: changing units or toggles mustn't reload the map.
    // A map file waits for the file list and tile server, or Streets would load first and be thrown away.
    const baseKey = prefs?.base.startsWith('file:') && (!filesReady || serverUrl === null) ? undefined : prefs?.base;
    const custom = prefs?.custom;
    const seamarks = !!prefs?.seamarks;
    const base = useMemo(
        () => (baseKey && custom ? resolveBase({ ...DEFAULT_MAP_PREFS, base: baseKey, custom }, files) : null),
        [baseKey, custom, files],
    );
    const mapStyle = useMemo(
        () => (base ? buildStyle(base, { serverUrl, seamarks, dark: isDarkMode }) : undefined),
        [base, serverUrl, seamarks, isDarkMode],
    );

    /** An online map is showing and the phone has no internet: say so instead of a blank map. */
    const [offline, setOffline] = useState(false);
    const baseKind = base?.kind;
    useFocusEffect(
        useCallback(() => {
            if (baseKind !== 'online') {
                setOffline(false);
                return;
            }
            const check = () => mapNative.isOnline().then(on => setOffline(!on)).catch(() => undefined);
            check();
            const id = setInterval(check, 5000);
            return () => clearInterval(id);
        }, [baseKind]),
    );
    useEffect(() => {
        if (baseKey) {
            mapNative.log(`map shown: ${baseKey.startsWith('file:') ? 'chart file' : baseKey}`);
        }
    }, [baseKey]);

    useEffect(() => {
        if (error) {
            mapNative.log(`message shown: ${error}`);
        }
    }, [error]);
    useEffect(() => {
        mapNative.log(`map mode ${mode}, panel ${selection?.kind ?? (surveyOpen ? 'survey' : 'main')}`);
    }, [mode, selection?.kind, surveyOpen]);

    // Back leaves what's open on the map first, so no mode can get stuck and hide the main buttons.
    useFocusEffect(
        useCallback(() => {
            const sub = BackHandler.addEventListener('hardwareBackPress', () => {
                if (mode !== 'browse') {
                    setDraft([]);
                    setMode('browse');
                    return true;
                }
                if (selection) {
                    setShownTrack(null);
                    setSelection(null);
                    return true;
                }
                return false;
            });
            return () => sub.remove();
        }, [mode, selection]),
    );

    const shareReport = async () => {
        try {
            await Share.share({ message: (await mapNative.readLog()).slice(-60_000), title: 'Map problem report' });
        } catch (e: any) {
            setError(e?.message ?? 'The report could not be shared.');
        }
    };

    /** A map file has no tiles below its lowest zoom, so don't let the camera go there. */
    const fileMap = base?.kind === 'file' ? base.file : null;
    // 0, not undefined: the map would keep the previous map's limit and refuse to zoom out.
    const minZoom = fileMap ? fileMap.minZoom : 0;

    /** Opening a map file while looking elsewhere (or too far out) shows only black: jump to the file. */
    useEffect(() => {
        if (!fileMap || !mapReady) {
            return;
        }
        const cam = cameraRef.current ?? prefsRef.current?.camera ?? START;
        const [lon, lat] = cam.center;
        const b = fileMap.bounds;
        const inside = !b || (lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3]);
        if (inside && cam.zoom >= fileMap.minZoom) {
            return;
        }
        goWhenFound.current = false;
        if (b) {
            mapNative.moveCamera({ bounds: b, padding: [40, 40, 40, 40], duration: 600 });
        } else {
            mapNative.moveCamera({ center: cam.center, zoom: fileMap.minZoom, duration: 600 });
        }
        // Only when the chosen file or map readiness changes, not on every camera move.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fileMap?.id, mapReady]);

    const shownMarks = useMemo(() => {
        if (!prefs?.showMarks) {
            return [];
        }
        const inView = visible
            ? marks.filter(
                  m =>
                      m.lat <= visible.ne[1] &&
                      m.lat >= visible.sw[1] &&
                      m.lon <= visible.ne[0] &&
                      m.lon >= visible.sw[0],
              )
            : marks;
        return inView.slice(0, MAX_PINS);
    }, [marks, visible, prefs?.showMarks]);

    const routesShape = useMemo(() => collection(routes.map(r => line(r.points, { id: r.id }))), [routes]);
    const tracksShape = useMemo(
        () =>
            collection(
                prefs?.showTracks
                    ? tracks.filter(t => t.preview?.length > 1).map(t => line(t.preview.map(([la, lo]) => [lo, la]), { id: t.id }))
                    : [],
            ),
        [tracks, prefs?.showTracks],
    );
    const shownTrackShape = useMemo(
        () => collection(shownTrack ? [line(shownTrack.points.map(p => [p[1], p[0]]))] : []),
        [shownTrack],
    );
    const liveShape = useMemo(() => collection(recording.path.length > 1 ? [line(recording.path)] : []), [recording.path]);
    const surveyShape = useMemo(
        () => collection(survey.segments.filter(seg => seg.length > 1).map(seg => line(seg))),
        [survey.segments],
    );
    const surveyMarkers = survey.state.markers.filter(m => m.lat !== null && m.lon !== null);
    const navRoute = nav?.kind === 'route' ? nav.route : null;
    const navRouteShape = useMemo(() => collection(navRoute ? [line(navRoute.points)] : []), [navRoute]);
    const navLineShape = useMemo(
        () => collection(fix && navTarget ? [line([fix.pos, navTarget])] : []),
        [fix, navTarget],
    );
    const draftShape = useMemo(() => collection(draft.length > 1 ? [line(draft)] : []), [draft]);
    const draftPoints = useMemo(() => points(draft), [draft]);
    // Pins are React views the map moves every frame: built only when the marks or the
    // selection change, not on every GPS update, so zooming and panning stay smooth.
    const selectedMarkId = selection?.kind === 'mark' ? selection.mark.id : null;
    const markPins = useMemo(
        () =>
            // Drawn only: taps pass through to the map and land on the marks-hit layer.
            shownMarks.map(m => (
                <MarkerView key={m.id} coordinate={[m.lon, m.lat]} anchor={{ x: 0.5, y: 0.34 }} allowOverlap>
                    {/* The pin must be the marker's only, direct child: the map centers that view on the point. */}
                    <MarkPin kind={m.kind} name={m.name} selected={selectedMarkId === m.id} />
                </MarkerView>
            )),
        [shownMarks, selectedMarkId],
    );
    /** Where marks catch taps: the pins themselves don't reliably get touches on Android. */
    const marksHitShape = useMemo(
        () =>
            collection(
                shownMarks.map(m => ({
                    type: 'Feature',
                    properties: { id: m.id },
                    geometry: { type: 'Point', coordinates: [m.lon, m.lat] },
                })),
            ),
        [shownMarks],
    );
    const selectedRoute = selection?.kind === 'route' ? selection.route : null;
    const selectedRouteShape = useMemo(
        () => collection(selectedRoute ? [line(selectedRoute.points)] : []),
        [selectedRoute],
    );

    const drawColor = mode === 'measure' ? colors.warning : colors.accent;
    const layers = useMemo(
        () => ({
            tracks: { lineColor: TRACK_COLOR, lineWidth: 3, lineOpacity: 0.7, lineCap: 'round', lineJoin: 'round' } as const,
            shownTrack: { lineColor: TRACK_COLOR, lineWidth: 4.5, lineCap: 'round', lineJoin: 'round' } as const,
            routes: { lineColor: colors.accent, lineWidth: 3, lineOpacity: 0.55, lineDasharray: [2, 1.5] },
            selectedRoute: { lineColor: colors.accent, lineWidth: 5, lineCap: 'round' } as const,
            navRoute: { lineColor: colors.accent, lineWidth: 5, lineCap: 'round', lineJoin: 'round' } as const,
            navLine: { lineColor: colors.accent, lineWidth: 2.5, lineDasharray: [1, 1.5] },
            live: { lineColor: colors.primaryRed, lineWidth: 4, lineCap: 'round', lineJoin: 'round' } as const,
            survey: { lineColor: SURVEY_COLOR, lineWidth: 4.5, lineCap: 'round', lineJoin: 'round' } as const,
            draft: { lineColor: drawColor, lineWidth: 3, lineDasharray: [2, 1] },
            markHit: { circleRadius: 18, circleColor: '#000000', circleOpacity: 0.01 },
            draftPoints: { circleRadius: 5, circleColor: '#FFFFFF', circleStrokeWidth: 2.5, circleStrokeColor: drawColor },
        }),
        [colors, drawColor],
    );

    // ---- panels --------------------------------------------------------------------------

    const units = prefs?.units ?? 'metric';
    const coordFormat = prefs?.coords ?? 'dm';
    const fromYou = (pos: LngLat) =>
        fix ? `${formatDistance(distance(fix.pos, pos), units)} · ${formatBearing(bearing(fix.pos, pos))} from you` : null;

    const selectionPanel = (() => {
        if (!selection) {
            return null;
        }
        const close = () => {
            if (selection.kind === 'track') {
                setShownTrack(null);
            }
            setSelection(null);
        };
        let title = '';
        let lines: (string | null)[] = [];
        let actions: SheetAction[] = [];
        if (selection.kind === 'point' || selection.kind === 'mark') {
            const mark = selection.kind === 'mark' ? selection.mark : null;
            const pos: LngLat = mark ? [mark.lon, mark.lat] : selection.kind === 'point' ? selection.pos : [0, 0];
            title = mark ? mark.name : 'Dropped pin';
            lines = [formatCoords(pos[1], pos[0], coordFormat), fromYou(pos), mark?.note || null];
            const goMark: MapMark = mark ?? {
                id: 'pin',
                name: 'Dropped pin',
                kind: 'spot',
                lat: pos[1],
                lon: pos[0],
                note: '',
                createdAt: 0,
            };
            actions = [
                { icon: 'Navigate', label: 'Go', onPress: () => startNav({ kind: 'mark', mark: goMark }), tint: colors.accent },
                mark
                    ? { icon: 'Edit', label: 'Edit', onPress: () => setMarkEditor({ pos, mark }) }
                    : { icon: 'Pin', label: 'Save', onPress: () => quickSave(pos) },
                { icon: 'Share', label: 'Share', onPress: () => share(title, pos) },
                ...(mark ? [{ icon: 'Trash' as const, label: 'Delete', onPress: () => setDeleting(mark) }] : []),
            ];
        } else if (selection.kind === 'route') {
            const r = selection.route;
            title = r.name;
            lines = [`${formatDistance(pathLength(r.points), units)} · ${r.points.length} points`, fromYou(r.points[0])];
            actions = [
                { icon: 'Navigate', label: 'Follow', onPress: () => startNav({ kind: 'route', route: r, leg: 0 }), tint: colors.accent },
                {
                    icon: 'Restart',
                    label: 'Reverse',
                    onPress: () =>
                        startNav({ kind: 'route', route: { ...r, points: [...r.points].reverse(), name: `${r.name} (back)` }, leg: 0 }),
                },
                { icon: 'Pin', label: 'Saved', onPress: () => navigation.navigate('MapLibrary', { tab: 'routes' }) },
            ];
        } else {
            const t = selection.track;
            title = t.name;
            lines = [
                `${formatDistance(t.distance, units)} · ${formatDuration(t.endedAt - t.startedAt)}`,
                `${shortDate(new Date(t.startedAt))} · top speed ${formatSpeed(t.maxSpeed, units)}`,
            ];
            actions = [
                { icon: 'Restart', label: 'Go back', onPress: () => followTrack(t, true), tint: colors.accent },
                { icon: 'Navigate', label: 'Follow', onPress: () => followTrack(t, false) },
                { icon: 'Pin', label: 'Saved', onPress: () => navigation.navigate('MapLibrary', { tab: 'tracks' }) },
            ];
        }
        return (
            <SelectionPanel
                title={title}
                lines={lines.filter((l): l is string => !!l)}
                actions={actions}
                onClose={close}
            />
        );
    })();

    const drawPanel =
        mode === 'browse' || mode === 'mark' ? null : (
            <DrawPanel
                title={mode === 'route' ? 'Plan a route' : 'Measure'}
                detail={
                    draft.length === 0
                        ? 'Tap the map to add points'
                        : draft.length === 1
                        ? 'Tap the next point'
                        : `${formatDistance(pathLength(draft), units)} · ${formatBearing(bearing(draft[draft.length - 2], draft[draft.length - 1]))} last leg`
                }
                canUndo={draft.length > 0}
                // Measuring saves nothing, so its second button clears the points instead.
                cancelLabel={mode === 'measure' ? 'Clear' : 'Cancel'}
                canCancel={mode !== 'measure' || draft.length > 0}
                doneLabel={mode === 'route' ? 'Save route' : 'Done'}
                canDone={mode === 'measure' || draft.length >= 2}
                onUndo={() => setDraft(d => d.slice(0, -1))}
                onCancel={() => {
                    setDraft([]);
                    if (mode !== 'measure') {
                        setMode('browse');
                    }
                }}
                onDone={finishDraft}
            />
        );

    const startDrawing = (next: Mode) => {
        setSelection(null);
        setDraft([]);
        setMode(next);
    };

    if (!prefs || !mapStyle) {
        return <View style={[styles.flex, { backgroundColor: colors.background }]} />;
    }

    const initial = prefs.camera ?? START;

    return (
        <View style={[styles.flex, { backgroundColor: colors.background }]}>
            <View style={styles.flex} onTouchStart={() => (goWhenFound.current = false)}>
                <MapView
                    style={styles.flex}
                    mapStyle={mapStyle}
                    logoEnabled={false}
                    compassEnabled={false}
                    attributionEnabled
                    attributionPosition={{ bottom: panelHeight + insets.bottom + spacing.lg, left: spacing.sm }}
                    onPress={onMapPress}
                    onLongPress={onMapLongPress}
                    onRegionDidChange={onRegionDidChange}
                    onDidFinishLoadingStyle={() => {
                        mapNative.log('map style loaded');
                        setStyleReady(true);
                        // Can be moved from here on; with a slow connection the tiles may take minutes.
                        setMapReady(true);
                    }}
                    onDidFailLoadingMap={() => mapNative.log('MAP FAILED TO LOAD')}
                    onDidFinishLoadingMap={() => {
                        mapNative.log('map loaded');
                        setMapReady(true);
                    }}
                    regionDidChangeDebounceTime={300}>
                    <Camera
                        defaultSettings={{
                            centerCoordinate: initial.center,
                            zoomLevel: Math.max(initial.zoom, minZoom),
                        }}
                        minZoomLevel={minZoom}
                    />
                    {located ? (
                        <UserLocation
                            visible
                            renderMode="native"
                            androidRenderMode={moving ? 'gps' : 'compass'}
                            // The limit is ignored until the map has its style, so it's only given then.
                            androidPreferredFramesPerSecond={styleReady ? DOT_FPS : 0}
                            onUpdate={onLocation}
                        />
                    ) : null}

                    <ShapeSource id="tracks" shape={tracksShape} onPress={onTrackPress} hitbox={{ width: 16, height: 16 }}>
                        <LineLayer
                            id="tracks-line"
                            style={layers.tracks}
                        />
                    </ShapeSource>
                    <ShapeSource id="shown-track" shape={shownTrackShape}>
                        <LineLayer
                            id="shown-track-line"
                            style={layers.shownTrack}
                        />
                    </ShapeSource>
                    <ShapeSource id="routes" shape={routesShape} onPress={onRoutePress} hitbox={{ width: 16, height: 16 }}>
                        <LineLayer
                            id="routes-line"
                            style={layers.routes}
                        />
                    </ShapeSource>
                    <ShapeSource id="selected-route" shape={selectedRouteShape}>
                        <LineLayer id="selected-route-line" style={layers.selectedRoute} />
                    </ShapeSource>
                    <ShapeSource id="nav-route" shape={navRouteShape}>
                        <LineLayer
                            id="nav-route-line"
                            style={layers.navRoute}
                        />
                    </ShapeSource>
                    <ShapeSource id="nav-line" shape={navLineShape}>
                        <LineLayer id="nav-line-layer" style={layers.navLine} />
                    </ShapeSource>
                    <ShapeSource id="live-track" shape={liveShape}>
                        <LineLayer
                            id="live-track-line"
                            style={layers.live}
                        />
                    </ShapeSource>
                    <ShapeSource id="survey-track" shape={surveyShape}>
                        <LineLayer id="survey-track-line" style={layers.survey} />
                    </ShapeSource>
                    <ShapeSource id="draft" shape={draftShape}>
                        <LineLayer
                            id="draft-line"
                            style={layers.draft}
                        />
                    </ShapeSource>
                    <ShapeSource id="draft-points" shape={draftPoints}>
                        <CircleLayer
                            id="draft-points-circle"
                            style={layers.draftPoints}
                        />
                    </ShapeSource>

                    <ShapeSource id="marks-hit" shape={marksHitShape} onPress={onMarkPress} hitbox={{ width: 44, height: 44 }}>
                        <CircleLayer id="marks-hit-area" style={layers.markHit} />
                    </ShapeSource>

                    {markPins}
                    {surveyMarkers.map(m => (
                        <MarkerView key={`survey-${m.number}`} coordinate={[m.lon!, m.lat!]} anchor={{ x: 0.5, y: 0.34 }} allowOverlap>
                            <NumberPin number={m.number} color={SURVEY_COLOR} text={m.text} />
                        </MarkerView>
                    ))}
                    {selection?.kind === 'point' ? (
                        <MarkerView coordinate={selection.pos} anchor={{ x: 0.5, y: 1 }} allowOverlap>
                            <View style={styles.droppedPin}>
                                <Icon name="Pin" size={34} tint={colors.primaryRed} strokeWidth={2.2} />
                            </View>
                        </MarkerView>
                    ) : null}
                </MapView>
            </View>

            {/* Top: back; right: layers and compass. */}
            <View style={[styles.top, { top: insets.top + spacing.sm }]} pointerEvents="box-none">
                <MapButton icon="Back" label="Back" onPress={() => navigation.goBack()} />
                <View style={styles.topMiddle} pointerEvents="box-none">
                    {navInfo && <NavBanner nav={navInfo} units={units} onStop={() => setNav(null)} />}
                </View>
                <View>
                    <MapButton icon="Layers" label="Map layers" onPress={() => setLayersOpen(true)} />
                    <MapButton
                        icon={prefs.base === SATELLITE_BASE ? 'Map' : 'Satellite'}
                        label={prefs.base === SATELLITE_BASE ? 'Back to your map' : 'Satellite view'}
                        onPress={() => savePrefs(toggleSatellite(prefs))}
                        style={styles.stacked}
                    />
                    {Math.abs(mapHeading) > 1 && (
                        <MapButton icon="Compass" label="Point north up" onPress={resetNorth} style={styles.stacked}>
                            <View style={{ transform: [{ rotate: `${-mapHeading}deg` }] }}>
                                <Icon name="Navigate" size={20} tint={colors.primaryRed} />
                            </View>
                        </MapButton>
                    )}
                </View>
            </View>

            {/* Bottom: locate button over the panel. */}
            <View style={[styles.bottom, { paddingBottom: insets.bottom + spacing.sm }]} pointerEvents="box-none">
                <View style={styles.locateRow} pointerEvents="box-none">
                    <MapButton
                        icon="Pin"
                        label={mode === 'mark' ? 'Cancel adding a mark' : 'Add a mark on the map'}
                        active={mode === 'mark'}
                        onPress={() => (mode === 'mark' ? setMode('browse') : startDrawing('mark'))}
                        style={styles.stackedBottom}
                    />
                    <MapButton icon="PinAdd" label="Mark my location" onPress={saveHere} style={styles.stackedBottom} />
                    <MapButton icon="Locate" label={locating ? 'Stop looking for my location' : 'Go to my location'} onPress={onLocate}>
                        {locating ? <ActivityIndicator size="small" color={colors.accent} /> : undefined}
                    </MapButton>
                </View>
                {offline && (
                    <Pressable
                        onPress={() => (files.length ? savePrefs({ ...prefs, base: fileBaseId(files[0]) }) : setLayersOpen(true))}
                        accessibilityRole="button"
                        style={[styles.oldFix, { backgroundColor: colors.card, borderColor: colors.border }]}>
                        <ThemedText size="small">
                            {files.length
                                ? `No internet for this map. Tap to show ${files[0].name}`
                                : 'No internet for this map. Add a map file to use offline.'}
                        </ThemedText>
                    </Pressable>
                )}
                {fix?.old && (
                    <View style={[styles.oldFix, { backgroundColor: colors.card, borderColor: colors.border }]}>
                        <ThemedText size="small">Last known position, from {whenText(fix.at ?? 0)}. Looking for GPS…</ThemedText>
                    </View>
                )}
                <View onLayout={e => setPanelHeight(e.nativeEvent.layout.height)}>
                    {drawPanel ??
                        selectionPanel ??
                        (surveyOpen ? (
                            <SurveyPanel
                                survey={survey}
                                units={units}
                                onClose={() => setSurveyOpen(false)}
                                onStarted={() => {
                                    setLocated(true);
                                }}
                                onSaved={() => navigation.navigate('MapLibrary', { tab: 'surveys' })}
                            />
                        ) : (
                            <InfoPanel
                                fix={fix}
                                units={units}
                                recording={recording.state}
                                onRecord={startRecording}
                                onPauseResume={pauseResume}
                                onStopRecording={stopRecording}
                                onRoute={() => startDrawing('route')}
                                onMeasure={() => startDrawing('measure')}
                                onSaved={() => navigation.navigate('MapLibrary')}
                                onSurvey={() => setSurveyOpen(true)}
                                surveyLine={surveyActive ? surveySummary(survey.state) : null}
                                onStopNav={nav ? () => setNav(null) : undefined}
                            />
                        ))}
                </View>
            </View>

            <LayersDialog
                visible={layersOpen}
                onClose={() => setLayersOpen(false)}
                prefs={prefs}
                files={files}
                onChange={savePrefs}
                onAddFile={importMapFile}
                onAddOnline={() => {
                    setLayersOpen(false);
                    setAddingOnline({ name: '', url: '' });
                }}
                onRemoveOnline={removeOnlineMap}
                importing={importing}
                onCancelImport={() => mapNative.cancelImport()}
                onReport={shareReport}
            />

            <MarkEditor
                visible={!!markEditor}
                title={markEditor?.mark ? 'Edit place' : 'Save place'}
                initial={
                    markEditor?.mark
                        ? { name: markEditor.mark.name, kind: markEditor.mark.kind, note: markEditor.mark.note }
                        : { name: '', kind: 'spot', note: '' }
                }
                onCancel={() => setMarkEditor(null)}
                onSave={saveMarkDraft}
            />

            <Dialog
                visible={!!deleting}
                onClose={() => setDeleting(null)}
                title="Delete this place?"
                message={deleting ? `“${deleting.name}” will be removed from the map.` : undefined}
                icon="Trash"
                tone="danger"
                actions={confirmActions(
                    () => setDeleting(null),
                    'Delete',
                    async () => {
                        const mark = deleting;
                        setDeleting(null);
                        if (mark) {
                            await deleteMark(mark.id);
                            setSelection(null);
                            // Never keep guiding to a place that no longer exists.
                            setNav(n => (n?.kind === 'mark' && n.mark.id === mark.id ? null : n));
                            loadPlaces();
                        }
                    },
                    true,
                )}
            />

            <Dialog
                visible={!!naming}
                onClose={() => setNaming(null)}
                title={naming?.kind === 'track' ? 'Track saved' : 'Name the route'}
                message={
                    naming?.kind === 'track'
                        ? `${formatDistance(naming.distance ?? 0, units)} recorded. Give it a name, or keep this one.`
                        : undefined
                }
                actions={confirmActions(() => setNaming(null), 'Save', saveName)}>
                <TextField
                    value={naming?.name ?? ''}
                    onChangeText={name => setNaming(n => (n ? { ...n, name } : n))}
                    maxLength={60}
                    style={styles.field}
                />
            </Dialog>

            <Dialog
                visible={!!addingOnline}
                onClose={() => setAddingOnline(null)}
                title="Add online map"
                message="Paste a tile address with {z}, {x} and {y} in it, or a link to a map style (style.json)."
                actions={confirmActions(() => setAddingOnline(null), 'Add', addOnlineMap)}>
                <TextField
                    value={addingOnline?.name ?? ''}
                    onChangeText={name => setAddingOnline(a => (a ? { ...a, name } : a))}
                    placeholder="Name"
                    maxLength={40}
                    style={styles.field}
                />
                <TextField
                    value={addingOnline?.url ?? ''}
                    onChangeText={url => setAddingOnline(a => (a ? { ...a, url } : a))}
                    placeholder="https://…/{z}/{x}/{y}.png"
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    style={styles.field}
                />
            </Dialog>

            <Dialog visible={!!error} onClose={() => setError(null)} title="Map" message={error ?? undefined} icon="Alert" />
            {mode !== 'browse' && (
                <View style={[styles.hint, { top: insets.top + 64 }]} pointerEvents="none">
                    <ThemedText size="small" weight="medium" style={styles.hintText}>
                        {mode === 'route' ? 'Tap to add route points' : mode === 'mark' ? 'Tap where the mark goes' : 'Tap to measure'}
                    </ThemedText>
                </View>
            )}
        </View>
    );
};

const styles = StyleSheet.create({
    flex: {
        flex: 1,
    },
    top: {
        position: 'absolute',
        left: gutter,
        right: gutter,
        flexDirection: 'row',
        alignItems: 'flex-start',
    },
    topMiddle: {
        flex: 1,
        marginHorizontal: spacing.sm,
    },
    oldFix: {
        alignSelf: 'center',
        marginBottom: spacing.sm,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
        borderRadius: 12,
        borderWidth: 1,
    },
    stackedBottom: {
        marginBottom: spacing.sm,
    },
    stacked: {
        marginTop: spacing.sm,
    },
    bottom: {
        position: 'absolute',
        left: gutter,
        right: gutter,
        bottom: 0,
    },
    locateRow: {
        alignItems: 'flex-end',
        marginBottom: spacing.sm,
    },
    droppedPin: {
        alignItems: 'center',
    },
    field: {
        marginTop: spacing.md,
    },
    hint: {
        position: 'absolute',
        alignSelf: 'center',
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.xs + 2,
        borderRadius: 999,
        backgroundColor: 'rgba(20,22,26,0.78)',
    },
    hintText: {
        color: '#FFFFFF',
    },
});

export default MapScreen;
