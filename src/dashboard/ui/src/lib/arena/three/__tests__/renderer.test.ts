// @vitest-environment jsdom
/**
 * ArenaThreeRenderer lifecycle regression tests (VISUAL-FIXR-001).
 *
 * `three`'s WebGLRenderer is replaced with a lightweight fake so the renderer
 * class can run in jsdom without a GPU; everything else is real Three math.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type * as ThreeNS from "three";
import type { ArenaScene, VisualAgent, VisualTask } from "../../arenaTypes";
import type { ArenaLayoutConfig } from "../../arenaTypes";
import type { ArenaLayoutManager } from "../../arena-layout/ArenaLayoutManager";
import type { SectionBounds } from "../../arena-layout/types";

const { fakeRendererState } = vi.hoisted(() => ({
	fakeRendererState: {
		animationLoop: null as null | ((ts: number) => void),
		dispose: vi.fn(),
		forceContextLoss: vi.fn()
	}
}));

vi.mock("three", async (importOriginal) => {
	const actual = await importOriginal<typeof ThreeNS>();
	class FakeWebGLRenderer {
		setPixelRatio = vi.fn();
		setSize = vi.fn();
		render = vi.fn();
		dispose = fakeRendererState.dispose;
		forceContextLoss = fakeRendererState.forceContextLoss;
		setAnimationLoop(fn: null | ((ts: number) => void)) {
			fakeRendererState.animationLoop = fn;
		}
	}
	return { ...actual, WebGLRenderer: FakeWebGLRenderer };
});

const { ArenaThreeRenderer } = await import("../renderer");

const W = 1280;
const H = 800;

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

const layoutManager = {
	getSections: () => SECTIONS
} as unknown as ArenaLayoutManager;

const LAYOUT: ArenaLayoutConfig = { canvasWidth: W, canvasHeight: H, layoutManager };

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

function makeScene(agents: VisualAgent[], tasks: VisualTask[]): ArenaScene {
	return {
		agents: new Map(agents.map((a) => [a.id, a])),
		tasks: new Map(tasks.map((t) => [t.id, t])),
		handoffs: [],
		repositories: new Map()
	} as unknown as ArenaScene;
}

function findByName<T extends ThreeNS.Object3D>(root: ThreeNS.Object3D, name: string): T | null {
	let found: T | null = null;
	root.traverse((o) => {
		if (!found && o.name === name) found = o as T;
	});
	return found;
}

function makeCanvas(): HTMLCanvasElement {
	const canvas = document.createElement("canvas");
	return canvas;
}

describe("ArenaThreeRenderer", () => {
	let renderer: InstanceType<typeof ArenaThreeRenderer>;

	beforeEach(() => {
		vi.clearAllMocks();
		fakeRendererState.animationLoop = null;
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
		renderer = new ArenaThreeRenderer(makeCanvas());
	});

	afterEach(() => {
		renderer.dispose();
		vi.restoreAllMocks();
	});

	it("keeps aggregate LOD after a scene rebuild while zoomed out (FIXR-001)", () => {
		const scene = makeScene([makeAgent("a1")], [makeTask("t1")]);
		renderer.update(scene, LAYOUT, true);

		// Zoom out into aggregate LOD and render once so lastAggregate flips true.
		renderer.setViewport(0.2, 0, 0);
		(renderer as unknown as { renderOnce: () => void }).renderOnce();

		const before = (renderer as unknown as { handle: { root: ThreeNS.Object3D } }).handle;
		expect(findByName<ThreeNS.Group>(before.root, "clusters")!.visible).toBe(true);
		expect(findByName<ThreeNS.InstancedMesh>(before.root, "agents")!.visible).toBe(false);

		// A structural change forces a rebuild while still zoomed out.
		renderer.update(makeScene([makeAgent("a1")], [makeTask("t1"), makeTask("t2")]), LAYOUT, true);
		const after = (renderer as unknown as { handle: { root: ThreeNS.Object3D } }).handle;
		expect(after).not.toBe(before);
		expect(findByName<ThreeNS.Group>(after.root, "clusters")!.visible).toBe(true);
		expect(findByName<ThreeNS.InstancedMesh>(after.root, "agents")!.visible).toBe(false);
		expect(findByName<ThreeNS.InstancedMesh>(after.root, "workstations")!.visible).toBe(false);
		expect(findByName<ThreeNS.Group>(after.root, "task-labels")!.visible).toBe(false);
	});

	it("does not rebuild the handle when a poll only changes live agent positions (FIXR-007)", () => {
		renderer.update(makeScene([makeAgent("a1", { x: 200, y: 200 })], [makeTask("t1")]), LAYOUT, true);
		const before = (renderer as unknown as { handle: unknown }).handle;

		// Wander moved the live position: incremental sync, no full rebuild.
		renderer.update(makeScene([makeAgent("a1", { x: 260, y: 230 })], [makeTask("t1")]), LAYOUT, true);
		expect((renderer as unknown as { handle: unknown }).handle).toBe(before);

		// A structural change (new task) still forces a rebuild.
		renderer.update(makeScene([makeAgent("a1", { x: 260, y: 230 })], [makeTask("t1"), makeTask("t2")]), LAYOUT, true);
		expect((renderer as unknown as { handle: unknown }).handle).not.toBe(before);
	});
});
