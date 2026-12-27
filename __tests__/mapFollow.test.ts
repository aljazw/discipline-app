import { LngLat } from '../src/types/types';
import { takesOver, needsRecenter } from '../src/utils/mapFollow';

const at: LngLat = [14.5, 45];
const camera = { center: at, zoom: 16, heading: 0 };

describe('following your position', () => {
    it('leaves the map alone while standing still', () => {
        expect(needsRecenter(camera, at, null)).toBe(false);
        // About half a meter of GPS jitter.
        expect(needsRecenter(camera, [14.500006, 45], null)).toBe(false);
    });
    it('recenters after real movement, sooner when zoomed in', () => {
        const tenMeters: LngLat = [14.50013, 45];
        expect(needsRecenter(camera, tenMeters, null)).toBe(true);
        expect(needsRecenter({ ...camera, zoom: 10 }, tenMeters, null)).toBe(false);
    });
    it('turns with the heading, also across north', () => {
        expect(needsRecenter({ ...camera, heading: 359 }, at, 1)).toBe(false);
        expect(needsRecenter({ ...camera, heading: 355 }, at, 5)).toBe(true);
        expect(needsRecenter({ ...camera, heading: 90 }, at, null)).toBe(false);
    });
    it('stops for a drag, pinch, turn or double-tap zoom, but not for a tap', () => {
        expect(takesOver({ fingers: 1, moved: 80, sinceLastMs: 5000 })).toBe(true);
        expect(takesOver({ fingers: 2, moved: 5, sinceLastMs: 5000 })).toBe(true);
        expect(takesOver({ fingers: 1, moved: 0, sinceLastMs: 120 })).toBe(true);
        expect(takesOver({ fingers: 1, moved: 5, sinceLastMs: 5000 })).toBe(false);
    });
});
