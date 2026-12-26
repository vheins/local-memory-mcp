// @vitest-environment node
/**
 * Picking NDC conversion + empty-section demand (VISUAL-FEAT-001).
 */
import { describe, it, expect } from "vitest";
import * as THREE from "three";
import { ArenaPicker, screenToNdc } from "../picking";
import { demand, EMPTY_SECTION_DEMAND_FACTOR } from "../../arena-layout/grid";

describe("screenToNdc", () => {
	it("maps canvas corners to the expected NDC range", () => {
		expect(screenToNdc(0, 0, 800, 600)).toEqual({ x: -1, y: 1 });
		expect(screenToNdc(800, 600, 800, 600)).toEqual({ x: 1, y: -1 });
		const center = screenToNdc(400, 300, 800, 600);
		expect(center.x).toBeCloseTo(0, 6);
		expect(center.y).toBeCloseTo(0, 6);
	});

	it("is safe for zero-size canvases", () => {
		const p = screenToNdc(0, 0, 0, 0);
		expect(Number.isFinite(p.x)).toBe(true);
		expect(Number.isFinite(p.y)).toBe(true);
	});
});

describe("ArenaPicker visibility", () => {
	it("returns null for meshes hidden at aggregate LOD (FIXR-004)", () => {
		const camera = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 100);
		camera.position.set(0, 0, 5);
		camera.lookAt(0, 0, 0);
		camera.updateMatrixWorld();

		const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 1);
		mesh.setMatrixAt(0, new THREE.Matrix4());
		mesh.instanceMatrix.needsUpdate = true;
		mesh.updateMatrixWorld();

		const picker = new ArenaPicker(camera);
		const targets = [{ object: mesh, type: "agent" as const, ids: ["a1"] }];

		// Visible: ray through canvas centre hits the instance.
		expect(picker.pick(400, 300, 800, 600, targets)).toEqual({ type: "agent", id: "a1" });

		// Hidden (aggregate LOD): must not be pickable.
		mesh.visible = false;
		expect(picker.pick(400, 300, 800, 600, targets)).toBeNull();
	});
});

describe("empty-section demand", () => {
	it("gives empty sections a reduced demand instead of their full weight", () => {
		expect(demand(0, 10)).toBe(10 * EMPTY_SECTION_DEMAND_FACTOR);
		expect(demand(0, 10)).toBeLessThan(demand(1, 10));
	});

	it("keeps the occupancy-aware formula for non-empty sections", () => {
		expect(demand(1, 5)).toBe(10);
		expect(demand(4, 3)).toBe(15);
	});
});
