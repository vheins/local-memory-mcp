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
});
