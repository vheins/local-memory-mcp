/**
 * Camera and LOD math for the Three.js Arena scene.
 *
 * Pure functions (no THREE import) so clamp bounds and the aggregate-LOD
 * threshold are unit-testable in the node environment. The scene renderer
 * maps arena CSS-pixel world coordinates (x right, y down) onto the X/Z ground
 * plane and uses Y for elevation.
 */

/** Orbit/pan bounds in world pixels — keeps the arena in frame without drifting away. */
export const CAMERA_PITCH_MIN = 0.35;
export const CAMERA_PITCH_MAX = 1.25;
export const CAMERA_PITCH_DEFAULT = 0.9;
export const CAMERA_YAW_MIN = -0.9;
export const CAMERA_YAW_MAX = 0.9;
export const CAMERA_DISTANCE_MIN = 140;
export const CAMERA_DISTANCE_MAX = 9000;
/** World-space pan bounds: canvas extent plus a margin so edge rooms stay reachable. */
export const CAMERA_PAN_MARGIN = 260;

/** Zoom below which workstations collapse into one aggregate cluster per room. */
export const LOD_AGGREGATE_ZOOM_THRESHOLD = 0.35;

export interface CameraRig {
	pitch: number;
	yaw: number;
	distance: number;
	targetX: number;
	targetY: number;
}

export interface CameraBounds {
	worldWidth: number;
	worldHeight: number;
}

function clamp(n: number, min: number, max: number): number {
	if (!Number.isFinite(n)) return min;
	return Math.min(max, Math.max(min, n));
}

/**
 * Clamp a camera rig to its orbit/pan limits. Non-finite inputs fall back to
 * the lower bound instead of producing NaN camera matrices.
 */
export function clampCameraRig(rig: CameraRig, bounds: CameraBounds): CameraRig {
	const margin = CAMERA_PAN_MARGIN;
	return {
		pitch: clamp(rig.pitch, CAMERA_PITCH_MIN, CAMERA_PITCH_MAX),
		yaw: clamp(rig.yaw, CAMERA_YAW_MIN, CAMERA_YAW_MAX),
		distance: clamp(rig.distance, CAMERA_DISTANCE_MIN, CAMERA_DISTANCE_MAX),
		targetX: clamp(rig.targetX, -margin, bounds.worldWidth + margin),
		targetY: clamp(rig.targetY, -margin, bounds.worldHeight + margin)
	};
}

/** True when the current zoom is far enough out to use aggregate clusters. */
export function isAggregateLod(zoom: number): boolean {
	if (!Number.isFinite(zoom)) return false;
	return zoom < LOD_AGGREGATE_ZOOM_THRESHOLD;
}

/**
 * Aggregate cluster count per section: one cluster badge for a non-empty
 * section, zero when the section has no workstations. At far distance the
 * individual desks/labels are hidden and only this cluster is drawn.
 */
export function aggregateClusterCount(taskCount: number): number {
	if (!Number.isFinite(taskCount) || taskCount <= 0) return 0;
	return 1;
}

/**
 * Distance that fits the whole arena at zoom 1 for a perspective camera.
 * Shared by the renderer and tests so zoom → camera distance stays consistent.
 */
export function fitDistance(canvasWidth: number, canvasHeight: number, fovDeg = 45): number {
	const aspect = canvasWidth > 0 && canvasHeight > 0 ? canvasWidth / canvasHeight : 1;
	const halfFov = (fovDeg * Math.PI) / 360;
	const tan = Math.tan(halfFov) || 1;
	const fitHeight = canvasHeight / (2 * tan);
	const fitWidth = canvasWidth / (2 * tan * aspect);
	return Math.max(fitHeight, fitWidth) * 1.15;
}

/**
 * Map the store's 2D viewport (zoom + pan in CSS pixels) onto the camera rig
 * target/distance. Keeps zoom controls, minimap navigation, zone focus, and
 * `r` reset working unchanged against the 3D camera.
 */
export function viewportToRig(
	zoom: number,
	panX: number,
	panY: number,
	canvasWidth: number,
	canvasHeight: number,
	rig: CameraRig
): CameraRig {
	const z = clamp(zoom, 0.1, 3);
	const centerX = (canvasWidth / 2 - panX) / z;
	const centerY = (canvasHeight / 2 - panY) / z;
	return clampCameraRig(
		{
			...rig,
			targetX: centerX,
			targetY: centerY,
			distance: fitDistance(canvasWidth, canvasHeight) / z
		},
		{ worldWidth: canvasWidth, worldHeight: canvasHeight }
	);
}

/** Camera position for a rig: spherical orbit around the rig target on the ground plane. */
export function rigCameraPosition(rig: CameraRig): { x: number; y: number; z: number } {
	const horizontal = Math.cos(rig.pitch) * rig.distance;
	return {
		x: rig.targetX + Math.sin(rig.yaw) * horizontal,
		y: Math.sin(rig.pitch) * rig.distance,
		z: rig.targetY + Math.cos(rig.yaw) * horizontal
	};
}
