// @vitest-environment node
/**
 * Camera clamp bounds + aggregate LOD threshold (VISUAL-FEAT-001).
 * Pure math — no WebGL, no DOM.
 */
import { describe, it, expect } from "vitest";
import {
	CAMERA_DISTANCE_MAX,
	CAMERA_DISTANCE_MIN,
	CAMERA_PAN_MARGIN,
	CAMERA_PITCH_MAX,
	CAMERA_PITCH_MIN,
	CAMERA_YAW_MAX,
	CAMERA_YAW_MIN,
	LOD_AGGREGATE_ZOOM_THRESHOLD,
	aggregateClusterCount,
	clampCameraRig,
	fitDistance,
	isAggregateLod,
	rigCameraPosition,
	viewportToRig
} from "../camera";

const BOUNDS = { worldWidth: 1280, worldHeight: 800 };

describe("clampCameraRig", () => {
	it("clamps pitch, yaw, distance, and target into their bounds", () => {
		const out = clampCameraRig({ pitch: 99, yaw: 99, distance: 1e9, targetX: 99999, targetY: -99999 }, BOUNDS);
		expect(out.pitch).toBe(CAMERA_PITCH_MAX);
		expect(out.yaw).toBe(CAMERA_YAW_MAX);
		expect(out.distance).toBe(CAMERA_DISTANCE_MAX);
		expect(out.targetX).toBe(BOUNDS.worldWidth + CAMERA_PAN_MARGIN);
		expect(out.targetY).toBe(-CAMERA_PAN_MARGIN);
	});

	it("clamps below the minimums", () => {
		const out = clampCameraRig({ pitch: -99, yaw: -99, distance: -5, targetX: -1e6, targetY: 1e6 }, BOUNDS);
		expect(out.pitch).toBe(CAMERA_PITCH_MIN);
		expect(out.yaw).toBe(CAMERA_YAW_MIN);
		expect(out.distance).toBe(CAMERA_DISTANCE_MIN);
		expect(out.targetX).toBe(-CAMERA_PAN_MARGIN);
		expect(out.targetY).toBe(BOUNDS.worldHeight + CAMERA_PAN_MARGIN);
	});

	it("falls back to the lower bound for NaN inputs instead of propagating NaN", () => {
		const out = clampCameraRig({ pitch: NaN, yaw: NaN, distance: NaN, targetX: NaN, targetY: NaN }, BOUNDS);
		expect(out.pitch).toBe(CAMERA_PITCH_MIN);
		expect(out.yaw).toBe(CAMERA_YAW_MIN);
		expect(out.distance).toBe(CAMERA_DISTANCE_MIN);
		expect(Number.isFinite(out.targetX)).toBe(true);
		expect(Number.isFinite(out.targetY)).toBe(true);
	});
});

describe("isAggregateLod", () => {
	it("switches to aggregate strictly below the threshold", () => {
		expect(isAggregateLod(LOD_AGGREGATE_ZOOM_THRESHOLD)).toBe(false);
		expect(isAggregateLod(LOD_AGGREGATE_ZOOM_THRESHOLD - 0.001)).toBe(true);
		expect(isAggregateLod(LOD_AGGREGATE_ZOOM_THRESHOLD + 0.001)).toBe(false);
	});

	it("treats non-finite zoom as non-aggregate", () => {
		expect(isAggregateLod(NaN)).toBe(false);
		expect(isAggregateLod(Infinity)).toBe(false);
	});
});

describe("aggregateClusterCount", () => {
	it("is one cluster for a non-empty room and zero for an empty room", () => {
		expect(aggregateClusterCount(0)).toBe(0);
		expect(aggregateClusterCount(-1)).toBe(0);
		expect(aggregateClusterCount(1)).toBe(1);
		expect(aggregateClusterCount(16)).toBe(1);
		expect(aggregateClusterCount(NaN)).toBe(0);
	});
});

describe("viewportToRig", () => {
	it("zooms in by reducing distance and centers on the panned world point", () => {
		const base = { pitch: 0.9, yaw: 0, distance: 1000, targetX: 0, targetY: 0 };
		const rig = viewportToRig(2, 0, 0, 1000, 600, base);
		expect(rig.targetX).toBeCloseTo(250, 5);
		expect(rig.targetY).toBeCloseTo(150, 5);
		expect(rig.distance).toBeCloseTo(fitDistance(1000, 600) / 2, 5);
	});

	it("clamps extreme zoom/pan into the camera bounds", () => {
		const base = { pitch: 0.9, yaw: 0, distance: 1000, targetX: 0, targetY: 0 };
		const rig = viewportToRig(0.1, -1e7, 1e7, 1000, 600, base);
		// viewportToRig clamps zoom to [0.1, 3], so distance is fit/0.1 (within max).
		expect(rig.distance).toBeCloseTo(fitDistance(1000, 600) / 0.1, 5);
		expect(rig.distance).toBeLessThanOrEqual(CAMERA_DISTANCE_MAX);
		expect(rig.targetX).toBeLessThanOrEqual(1000 + CAMERA_PAN_MARGIN);
		expect(rig.targetY).toBeGreaterThanOrEqual(-CAMERA_PAN_MARGIN);
	});
});

describe("rigCameraPosition", () => {
	it("elevates the camera above the target by sin(pitch) * distance", () => {
		const pos = rigCameraPosition({ pitch: Math.PI / 2, yaw: 0, distance: 500, targetX: 10, targetY: 20 });
		expect(pos.y).toBeCloseTo(500, 5);
		expect(pos.x).toBeCloseTo(10, 5);
		expect(pos.z).toBeCloseTo(20, 5);
	});
});
