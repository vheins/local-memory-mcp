/**
 * Camera controller for the Three.js Arena renderer.
 *
 * Owns the perspective camera and orbit rig so the renderer only forwards
 * viewport changes. The 2D-viewport → rig mapping stays in the pure helpers
 * of `camera.ts` (clamp bounds and aggregate LOD are unit-tested there).
 */
import * as THREE from "three";
import { CAMERA_PITCH_DEFAULT, clampCameraRig, rigCameraPosition, viewportToRig, type CameraRig } from "./camera";

export class ArenaCameraController {
	readonly camera: THREE.PerspectiveCamera;
	private rig: CameraRig = {
		pitch: CAMERA_PITCH_DEFAULT,
		yaw: 0,
		distance: 1200,
		targetX: 0,
		targetY: 0
	};
	private width = 960;
	private height = 520;

	constructor() {
		this.camera = new THREE.PerspectiveCamera(45, 1, 1, 20000);
	}

	/** Update the CSS-pixel viewport size and camera aspect. */
	setSize(width: number, height: number): void {
		this.width = width;
		this.height = height;
		this.camera.aspect = width / height;
		this.camera.updateProjectionMatrix();
	}

	/** Orbit the rig by a pointer delta (CSS pixels), clamped to bounds. */
	orbitBy(dx: number, dy: number): void {
		this.rig = clampCameraRig(
			{
				...this.rig,
				yaw: this.rig.yaw + dx * 0.005,
				pitch: this.rig.pitch + dy * 0.005
			},
			{ worldWidth: this.width, worldHeight: this.height }
		);
	}

	/** Restore the default pitch/yaw and recenter the target. */
	reset(): void {
		this.rig = {
			pitch: CAMERA_PITCH_DEFAULT,
			yaw: 0,
			distance: this.rig.distance,
			targetX: 0,
			targetY: 0
		};
	}

	/** Apply the 2D viewport (zoom + pan in CSS px) to the camera rig. */
	apply(zoom: number, panX: number, panY: number): void {
		this.rig = viewportToRig(zoom, panX, panY, this.width, this.height, this.rig);
		const pos = rigCameraPosition(this.rig);
		const halfW = this.width / 2;
		const halfH = this.height / 2;
		this.camera.position.set(pos.x - halfW, pos.y, pos.z - halfH);
		this.camera.lookAt(this.rig.targetX - halfW, 0, this.rig.targetY - halfH);
		this.camera.updateProjectionMatrix();
	}
}
