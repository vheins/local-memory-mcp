/**
 * Raycast picking for the Three.js Arena scene.
 *
 * Replaces the Canvas 2D world-space radius tests with a real raycast against
 * the instanced workstation and agent meshes. `screenToNdc` is pure and
 * unit-tested in node; `ArenaPicker` wraps THREE.Raycaster.
 */
import * as THREE from "three";

export interface NdcPoint {
	x: number;
	y: number;
}

/** Convert CSS-pixel canvas coordinates to normalised device coordinates. */
export function screenToNdc(cx: number, cy: number, width: number, height: number): NdcPoint {
	const w = width > 0 ? width : 1;
	const h = height > 0 ? height : 1;
	return {
		x: (cx / w) * 2 - 1,
		y: -(cy / h) * 2 + 1
	};
}

export interface PickTarget {
	object: THREE.Object3D;
	type: "agent" | "task";
	/** Per-instance entity ids (InstancedMesh) or [entityId] for a plain mesh. */
	ids: string[];
}

export interface PickResult {
	type: "agent" | "task";
	id: string;
}

/** Raycast wrapper that maps an InstancedMesh hit to its entity id. */
export class ArenaPicker {
	private raycaster = new THREE.Raycaster();

	constructor(private readonly camera: THREE.Camera) {}

	/**
	 * Pick the nearest entity under a CSS-pixel point. Returns null when the
	 * ray misses every target or the hit cannot be mapped to an id.
	 */
	pick(cx: number, cy: number, width: number, height: number, targets: PickTarget[]): PickResult | null {
		// Aggregate LOD hides the workstation/agent meshes; hidden targets must
		// not remain hoverable or selectable (raycast ignores object.visible).
		const visibleTargets = targets.filter((t) => t.object.visible);
		if (visibleTargets.length === 0) return null;
		const ndc = screenToNdc(cx, cy, width, height);
		this.raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), this.camera);
		const objects = visibleTargets.map((t) => t.object);
		const hits = this.raycaster.intersectObjects(objects, false);
		for (const hit of hits) {
			const target = visibleTargets.find((t) => t.object === hit.object);
			if (!target) continue;
			const index = hit.instanceId ?? 0;
			const id = target.ids[index];
			if (id) return { type: target.type, id };
		}
		return null;
	}

	dispose(): void {
		this.raycaster = new THREE.Raycaster();
	}
}
