// @vitest-environment jsdom
/**
 * ArenaViewportCanvas: lazy Three.js selection, Canvas 2D fallback, and the
 * keyboard-reachable application surface (VISUAL-FEAT-001).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, unmount, tick } from "svelte";
import type { ComponentProps } from "svelte";
import type { ArenaRendererLike } from "../../lib/arena/arenaRendererContract";
import type { ArenaScene } from "../../lib/arena/arenaTypes";

const { webglAvailable, threeFactory, twoDDispose, twoDStop } = vi.hoisted(() => ({
	webglAvailable: { value: false },
	threeFactory: {
		impl: null as null | ((canvas: HTMLCanvasElement) => ArenaRendererLike)
	},
	twoDDispose: vi.fn(),
	twoDStop: vi.fn()
}));

function makeRendererStub(): ArenaRendererLike {
	return {
		update: vi.fn(),
		setHovered: vi.fn(),
		setFilter: vi.fn(),
		setReducedMotion: vi.fn(),
		setReducedTransparency: vi.fn(),
		setSelected: vi.fn(),
		getSelected: vi.fn(() => ({ id: null, type: null })),
		start: vi.fn(),
		stop: vi.fn(),
		dispose: vi.fn(),
		setViewport: vi.fn(),
		getViewportWorldBounds: vi.fn(() => ({ x: 0, y: 0, w: 960, h: 360 })),
		getZones: vi.fn(() => []),
		getViewportInfo: vi.fn(() => ({ zoom: 1, panX: 0, panY: 0, canvasW: 960, canvasH: 360 })),
		hitTestAgent: vi.fn(() => null),
		hitTestAgentWithPos: vi.fn(() => null),
		hitTestTask: vi.fn(() => null),
		hitTest: vi.fn(() => null),
		focusEntity: vi.fn()
	};
}

vi.mock("../../lib/arena/three/webglSupport", () => ({
	supportsWebGL2: () => webglAvailable.value
}));

vi.mock("../../lib/arena/three/index", () => ({
	createArenaThreeRenderer: (canvas: HTMLCanvasElement) => {
		if (!threeFactory.impl) throw new Error("WebGL context creation failed");
		return threeFactory.impl(canvas);
	}
}));

vi.mock("../../lib/arena/arenaRenderer", () => ({
	ArenaRenderer: class {
		dispose = twoDDispose;
		stop = twoDStop;
		update = vi.fn();
		setHovered = vi.fn();
		setFilter = vi.fn();
		setReducedMotion = vi.fn();
		setReducedTransparency = vi.fn();
		setSelected = vi.fn();
		getSelected = vi.fn(() => ({ id: null, type: null }));
		start = vi.fn();
		setViewport = vi.fn();
		getViewportWorldBounds = vi.fn(() => ({ x: 0, y: 0, w: 960, h: 360 }));
		getZones = vi.fn(() => []);
		getViewportInfo = vi.fn(() => ({ zoom: 1, panX: 0, panY: 0, canvasW: 960, canvasH: 360 }));
		hitTestAgent = vi.fn(() => null);
		hitTestAgentWithPos = vi.fn(() => null);
		hitTestTask = vi.fn(() => null);
		hitTest = vi.fn(() => null);
		focusEntity = vi.fn();
	}
}));

// Imported after the mocks so the component resolves the stubbed modules.
const { default: ArenaViewportCanvas } = await import("../ArenaViewportCanvas.svelte");

type CanvasProps = ComponentProps<typeof ArenaViewportCanvas>;

function makeScene(): ArenaScene {
	return {
		agents: new Map(),
		tasks: new Map(),
		handoffs: [],
		repositories: new Map()
	} as unknown as ArenaScene;
}

describe("ArenaViewportCanvas", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		webglAvailable.value = false;
		threeFactory.impl = null;
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	async function mountCanvas(props: CanvasProps = {}) {
		const target = document.createElement("div");
		const component = mount(ArenaViewportCanvas, { target, props });
		await vi.advanceTimersByTimeAsync(60);
		await tick();
		return { target, component };
	}

	it("exposes a labeled, keyboard-focusable application surface (P1-5)", async () => {
		const { target, component } = await mountCanvas({ scene: makeScene() });
		const canvas = target.querySelector("canvas.arena-canvas") as HTMLCanvasElement;
		expect(canvas).not.toBeNull();
		expect(canvas.tabIndex).toBe(0);
		expect(canvas.getAttribute("role")).toBe("application");
		expect(canvas.getAttribute("aria-label")).toMatch(/arrow keys/i);
		unmount(component);
	});

	it("falls back to Canvas 2D when WebGL2 is unavailable", async () => {
		const onrenderer = vi.fn();
		const { target, component } = await mountCanvas({ scene: makeScene(), onrenderer });
		const wrap = target.querySelector(".arena-canvas-wrap") as HTMLElement;
		expect(wrap.dataset.backend).toBe("2d");
		expect(onrenderer).toHaveBeenCalledTimes(1);
		unmount(component);
	});

	it("falls back to Canvas 2D when the Three factory throws", async () => {
		webglAvailable.value = true;
		threeFactory.impl = null; // mocked factory throws
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { target, component } = await mountCanvas({ scene: makeScene() });
		const wrap = target.querySelector(".arena-canvas-wrap") as HTMLElement;
		expect(wrap.dataset.backend).toBe("2d");
		expect(warn).toHaveBeenCalled();
		unmount(component);
	});

	it("uses the lazy Three.js backend when WebGL2 is available", async () => {
		webglAvailable.value = true;
		const stub = makeRendererStub();
		threeFactory.impl = () => stub;
		const onrenderer = vi.fn();
		const { target, component } = await mountCanvas({ scene: makeScene(), onrenderer });
		const wrap = target.querySelector(".arena-canvas-wrap") as HTMLElement;
		expect(wrap.dataset.backend).toBe("three");
		expect(onrenderer).toHaveBeenCalledWith(stub);
		expect(stub.start).toHaveBeenCalled();
		unmount(component);
		expect(stub.dispose).toHaveBeenCalled();
	});
});
