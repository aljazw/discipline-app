/**
 * Keeping the map centered on you. Done here rather than by the map library:
 * its follow mode moves the camera on every frame, which cancels a zoom in
 * progress and keeps the whole map redrawing even when you stand still.
 */
import { LngLat } from '../types/types';
import { angleDelta, distance } from './geo';

/** Smaller moves than this (screen dp) aren't worth redrawing the map for. */
const MIN_SHIFT = 2;
/** ...nor smaller turns (degrees). */
export const MIN_TURN = 3;
/** A finger dragged further than this (dp) moves the map away from you. */
const DRAG = 24;
/** A touch this soon after another is a double-tap or one-finger zoom. */
const QUICK_ZOOM_MS = 350;

/** Meters per dp; the map's world is 512 dp wide at zoom 0. */
const metersPerDp = (lat: number, zoom: number) => (40_075_016 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);

/** Whether the camera is far enough off your position (or heading, when turning with you) to move it. */
export const needsRecenter = (
    camera: { center: LngLat; zoom: number; heading: number },
    pos: LngLat,
    heading: number | null,
): boolean =>
    distance(camera.center, pos) / metersPerDp(pos[1], camera.zoom) >= MIN_SHIFT ||
    (heading !== null && Math.abs(angleDelta(camera.heading, heading)) >= MIN_TURN);

/**
 * Whether a finished touch moved, zoomed or turned the map by hand. Any of these stops following
 * until the locate button is pressed again; a plain tap doesn't.
 */
export const takesOver = (touch: { fingers: number; moved: number; sinceLastMs: number }): boolean =>
    touch.fingers > 1 || touch.moved > DRAG || touch.sinceLastMs <= QUICK_ZOOM_MS;
