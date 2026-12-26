// @vitest-environment jsdom
/**
 * Three.js Arena scene regression tests (VISUAL-FIXR-002, -003, -005, -006).
 *
 * Builds a real ArenaThreeSceneHandle over a minimal scene + section set and
 * asserts scene-graph invariants directly on the Three objects. jsdom provides
 * a null 2D context; label sprites skip drawing when getContext returns null.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as THREE from "three";
import { buildArenaThreeScene } from "../scene";
import type { ArenaScene, VisualAgent, VisualTask } from "../../arenaTypes";
import type { SectionBounds } from "../../arena-layout/types";
import type { FilterState } from "../../arenaEvents";

const W = 1280;
const H = 800;

const EMPTY_FILTER: FilterState = { repository: null, roles: [], priorities: [], statuses: [], search: "" };

const SECTIONS: SectionBounds[] = [
	{
		id: "in_progress",
		label: "In Progress",
		rect: { x: 0, y: 0, w: 640, h: 400 },
		contentRect: { x: 20, y: 60, w: 600, h: 320 },
		visual: { color: "#3b82f6" }
	},
	{
		id: "pending",
		label: "Pending",
		rect: { x: 640, y: 0, w: 640, h: 400 },
		contentRect: { x: 660, y: 60, w: 600, h: 320 },
		visual: { color: "#f59e0b" }
	}
] as unknown as SectionBounds[];

function makeAgent(id: string, overrides: Partial<VisualAgent> = {}): VisualAgent {
	return {
		id,
		name: id,
		role: "executor",
		model: "",
		color: "#06b6d4",
		x: 200,
		y: 200,
		targetX: 200,
		targetY: 200,
		vx: 0,
		vy: 0,
		state: "processing",
		health: "healthy",
		currentAction: "idle",
		healthRing: 100,
		facing: "down",
		walkPhase: 0,
		claimedTaskIds: [],
		repos: [],
		handoffAnim: null,
		...overrides
	} as unknown as VisualAgent;
}

function makeTask(id: string, overrides: Partial<VisualTask> = {}): VisualTask {
	return {
		id,
		title: "Task title",
		repo: "owner/repo",
		taskCode: "T-1",
		status: "in_progress",
		priorityLevel: "p1",
		x: 400,
		y: 200,
		progress: 0,
		retryCount: 0,
		...overrides
	} as unknown as VisualTask;
}

function makeScene(agents: VisualAgent[], tasks: VisualTask[], handoffs: ArenaScene["handoffs"] = []): ArenaScene {
	return {
		agents: new Map(agents.map((a) => [a.id, a])),
		tasks: new Map(tasks.map((t) => [t.id, t])),
		handoffs,
		repositories: new Map()
	} as unknown as ArenaScene;
}

function build(scene: ArenaScene, extra: Partial<Parameters<typeof buildArenaThreeScene>[0]> = {}) {
	return buildArenaThreeScene({
		scene,
		sections: SECTIONS,
		canvasWidth: W,
		canvasHeight: H,
		isDark: true,
		reducedTransparency: false,
		filter: EMPTY_FILTER,
		...extra
	});
}

function findByName<T extends THREE.Object3D>(root: THREE.Object3D, name: string): T | null {
	let found: T | null = null;
	root.traverse((o) => {
		if (!found && o.name === name) found = o as T;
	});
	return found;
}

describe("ArenaThreeScene", () => {
	beforeEach(() => {
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("places initial agent instances at live x/y and refreshes the bounding sphere on sync (FIXR-002)", () => {
		// Spawn position (x/y) deliberately differs from the target beside a task.
		const scene = makeScene([makeAgent("a1", { x: 120, y: 140, targetX: 400, targetY: 300 })], []);
		const handle = build(scene);
		const agents = findByName<THREE.InstancedMesh>(handle.root, "agents")!;

		const m = new THREE.Matrix4();
		agents.getMatrixAt(0, m);
		const pos = new THREE.Vector3().setFromMatrixPosition(m);
		expect(pos.x).toBeCloseTo(120 - W / 2, 5);
		expect(pos.z).toBeCloseTo(140 - H / 2, 5);

		const before = agents.boundingSphere!.clone();

		// Move the agent far away via syncAgents and re-check matrix + sphere.
		scene.agents.get("a1")!.x = 900;
		scene.agents.get("a1")!.y = 700;
		handle.syncAgents(scene);

		agents.getMatrixAt(0, m);
		const moved = new THREE.Vector3().setFromMatrixPosition(m);
		expect(moved.x).toBeCloseTo(900 - W / 2, 5);
		expect(moved.z).toBeCloseTo(700 - H / 2, 5);
		expect(agents.boundingSphere!.center.distanceTo(before.center)).toBeGreaterThan(1);
		expect(agents.boundingSphere!.containsPoint(moved)).toBe(true);

		handle.dispose();
	});

	it("anchors selection ring, claim links and handoff beams to live agent positions (FIXR-003)", () => {
		const scene = makeScene(
			[makeAgent("a1", { x: 120, y: 140, targetX: 400, targetY: 300, claimedTaskIds: ["t1"] })],
			[makeTask("t1", { x: 500, y: 260 })],
			[{ id: "h1", fromAgentId: "a1", toAgentId: "a1", taskId: "t1" }] as unknown as ArenaScene["handoffs"]
		);
		const handle = build(scene);
		const ring = findByName<THREE.Mesh>(handle.root, "selection-ring")!;
		const links = findByName<THREE.LineSegments>(handle.root, "claim-links")!;
		const linkAttr = links.geometry.getAttribute("position") as THREE.BufferAttribute;

		// Ring at the live spawn position, not the target.
		handle.updateSelectionRing(scene, null, "a1");
		expect(ring.visible).toBe(true);
		expect(ring.position.x).toBeCloseTo(120 - W / 2, 5);
		expect(ring.position.z).toBeCloseTo(140 - H / 2, 5);

		// Claim link endpoint starts at live x/y.
		expect(linkAttr.getX(0)).toBeCloseTo(120 - W / 2, 5);
		expect(linkAttr.getZ(0)).toBeCloseTo(140 - H / 2, 5);

		// Move the agent; syncAgents updates the link, ring follows live position.
		scene.agents.get("a1")!.x = 700;
		scene.agents.get("a1")!.y = 520;
		handle.syncAgents(scene);
		expect(linkAttr.getX(0)).toBeCloseTo(700 - W / 2, 5);
		expect(linkAttr.getZ(0)).toBeCloseTo(520 - H / 2, 5);
		handle.updateSelectionRing(scene, null, "a1");
		expect(ring.position.x).toBeCloseTo(700 - W / 2, 5);
		expect(ring.position.z).toBeCloseTo(520 - H / 2, 5);

		// Handoff beam uses the live position too.
		const firstSeen = new Map<string, number>([["h1", 1000]]);
		handle.updateHandoffs(scene, { hoveredId: "a1", selectedId: null }, firstSeen, 1000, EMPTY_FILTER);
		const beam = findByName<THREE.LineSegments>(handle.root, "handoff-beam")!;
		const beamAttr = beam.geometry.getAttribute("position") as THREE.BufferAttribute;
		expect(beamAttr.getX(0)).toBeCloseTo(700 - W / 2, 5);
		expect(beamAttr.getZ(0)).toBeCloseTo(520 - H / 2, 5);

		handle.dispose();
	});

	it("does not dispose Three's shared Sprite geometry while disposing sprite materials (FIXR-005)", () => {
		const scene = makeScene([makeAgent("a1")], [makeTask("t1")]);
		const handle = build(scene);

		let sprite: THREE.Sprite | null = null;
		handle.root.traverse((o) => {
			if (!sprite && o instanceof THREE.Sprite) sprite = o;
		});
		expect(sprite).not.toBeNull();
		const spriteGeometry = (sprite as unknown as THREE.Sprite).geometry;
		const geomDispose = vi.spyOn(spriteGeometry, "dispose");
		const matDispose = vi.spyOn((sprite as unknown as THREE.Sprite).material, "dispose");

		handle.dispose();

		expect(geomDispose).not.toHaveBeenCalled();
		expect(matDispose).toHaveBeenCalled();
	});

	it("reuses one handoff geometry and material across per-frame updates (FIXR-006)", () => {
		const scene = makeScene([makeAgent("a1"), makeAgent("a2", { x: 300, y: 320 })], [], [
			{ id: "h1", fromAgentId: "a1", toAgentId: "a2", taskId: "t1" }
		] as unknown as ArenaScene["handoffs"]);
		const handle = build(scene);
		const beam = findByName<THREE.LineSegments>(handle.root, "handoff-beam")!;
		const geom = beam.geometry;
		const mat = beam.material;
		const firstSeen = new Map<string, number>([["h1", 1000]]);
		const refs = { hoveredId: "a1", selectedId: null };

		handle.updateHandoffs(scene, refs, firstSeen, 1000, EMPTY_FILTER);
		expect(beam.visible).toBe(true);
		expect(geom.drawRange.count).toBe(2);

		// Move the agent and update again: same geometry/material, new positions.
		scene.agents.get("a1")!.x = 640;
		handle.updateHandoffs(scene, refs, firstSeen, 1016, EMPTY_FILTER);
		expect(beam.geometry).toBe(geom);
		expect(beam.material).toBe(mat);
		const attr = geom.getAttribute("position") as THREE.BufferAttribute;
		expect(attr.getX(0)).toBeCloseTo(640 - W / 2, 5);

		// No visible beams hides the line and clears the draw range.
		handle.updateHandoffs(scene, { hoveredId: null, selectedId: null }, new Map(), 1e9, EMPTY_FILTER);
		expect(beam.visible).toBe(false);
		expect(geom.drawRange.count).toBe(0);
		expect(beam.geometry).toBe(geom);

		handle.dispose();
	});
});
