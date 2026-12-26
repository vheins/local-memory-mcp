<script lang="ts">
	import { onMount, onDestroy } from "svelte";
	import { ArenaRenderer } from "../lib/arena/arenaRenderer";
	import type { ArenaRendererLike } from "../lib/arena/arenaRendererContract";
	import type { ArenaScene, ArenaLayoutConfig } from "../lib/arena/arenaTypes";
	import { getArenaLayoutManager } from "../lib/arena/arena-layout/ArenaLayoutManager";
	import { aggregateZoneCounts, placeTasksInZones, sectionsToZones } from "../lib/arena/arenaTransform-layout";
	import { arenaStageHeight } from "../lib/arena/stageSize";
	import { supportsWebGL2 } from "../lib/arena/three/webglSupport";

	let {
		scene = null,
		isDark = false,
		reducedMotion = false,
		reducedTransparency = false,
		zoom = 1.0,
		panX = 0,
		panY = 0,
		onrenderer,
		onlayout,
		oncanvas
	}: {
		scene?: ArenaScene | null;
		loading?: boolean;
		isDark?: boolean;
		reducedMotion?: boolean;
		reducedTransparency?: boolean;
		zoom?: number;
		panX?: number;
		panY?: number;
		onrenderer?: (r: ArenaRendererLike) => void;
		onlayout?: (l: ArenaLayoutConfig) => void;
		oncanvas?: (c: HTMLCanvasElement) => void;
	} = $props();

	let canvas: HTMLCanvasElement;
	let wrapEl: HTMLDivElement;
	let renderer: ArenaRendererLike | null = null;
	/** "three" when WebGL2 is available (lazy chunk), "2d" when falling back. */
	let backend: "three" | "2d" = $state("2d");
	let layout: ArenaLayoutConfig | null = null;
	/** Last measured wrapEl size key — re-inits are idempotent so the
	 * ResizeObserver cannot feedback-loop (canvas attr changes alter the
	 * CSS `height:auto` wrap size → RO fires → re-init with identical dims).
	 * Also avoids the transient "ResizeObserver loop completed with
	 * undelivered notifications" console error on mount. */
	let lastInitKey = "";
	let destroyed = false;
	/** Guards the async dynamic import so a late resolve cannot mount a
	 * renderer after the component was destroyed or re-initialised. */
	let initGeneration = 0;

	/**
	 * Re-place task workstations after a resize: the shared layout manager has
	 * new dimensions, so positions baked at the old size are recomputed from
	 * the current scene's task list (in place — the renderer reads the same
	 * scene object every frame).
	 */
	function reBakePositions(currentScene: ArenaScene): void {
		const manager = getArenaLayoutManager();
		const tasks = Array.from(currentScene.tasks.values());
		const zones = sectionsToZones(manager.getSections());
		manager.setOccupancy(
			aggregateZoneCounts(
				tasks,
				zones.map((z) => z.id)
			)
		);
		const positions = placeTasksInZones(tasks, zones);
		for (const t of currentScene.tasks.values()) {
			const p = positions.get(t.id);
			if (p) {
				t.x = p.x;
				t.y = p.y;
			}
		}
	}

	/** Canvas height for the arena stage — shared with AgentArena bootstrap. */
	function stageHeight(): number {
		return arenaStageHeight(window.innerHeight);
	}

	/**
	 * Mount the renderer for the measured size. WebGL2 → lazy-loaded Three.js
	 * chunk; any WebGL failure falls back to the legacy Canvas 2D renderer.
	 */
	async function initCanvas(): Promise<void> {
		if (!canvas || !wrapEl || destroyed) return;
		const w = wrapEl.clientWidth || 960;
		const h = stageHeight();
		const dpr = Math.min(window.devicePixelRatio || 1, 3);
		const key = `${w}x${h}@${dpr}`;
		if (key === lastInitKey) return;
		lastInitKey = key;

		const generation = ++initGeneration;
		// Backing store sized in DEVICE pixels for the 2D path; the WebGL
		// renderer sizes its own buffer (DPR capped at 2) via setSize.
		canvas.width = Math.round(w * dpr);
		canvas.height = Math.round(h * dpr);
		canvas.style.width = `${w}px`;
		canvas.style.height = `${h}px`;

		const manager = getArenaLayoutManager();
		manager.setDimensions(w, h);
		layout = { canvasWidth: w, canvasHeight: h, layoutManager: manager };
		onlayout?.(layout);
		oncanvas?.(canvas);

		if (scene) reBakePositions(scene);

		if (!renderer) {
			const created = await createRenderer(generation);
			if (!created || generation !== initGeneration || destroyed) return;
			renderer = created;
			renderer.setViewport(zoom, panX, panY);
			renderer.setReducedMotion(reducedMotion);
			renderer.setReducedTransparency(reducedTransparency);
			renderer.start();
			onrenderer?.(renderer);
		}
		if (scene && layout) renderer.update(scene, layout, isDark);
	}

	async function createRenderer(generation: number): Promise<ArenaRendererLike | null> {
		if (supportsWebGL2()) {
			try {
				const mod = await import("../lib/arena/three/index");
				if (generation !== initGeneration || destroyed) return null;
				backend = "three";
				return mod.createArenaThreeRenderer(canvas);
			} catch (err) {
				// WebGL context creation or chunk load failed — fall back to 2D.
				console.warn("[Arena] WebGL renderer unavailable, using 2D fallback:", err);
			}
		}
		if (generation !== initGeneration || destroyed) return null;
		backend = "2d";
		return new ArenaRenderer(canvas);
	}

	onMount(() => {
		const tid = setTimeout(() => {
			void initCanvas();
		}, 60);
		let ro: ResizeObserver | null = null;
		if (typeof ResizeObserver !== "undefined") {
			ro = new ResizeObserver(() => {
				void initCanvas();
			});
			ro.observe(wrapEl);
		}
		return () => {
			clearTimeout(tid);
			ro?.disconnect();
		};
	});

	onDestroy(() => {
		destroyed = true;
		initGeneration++;
		renderer?.dispose?.();
		renderer?.stop();
	});
</script>

<div class="arena-canvas-wrap" bind:this={wrapEl} data-backend={backend}>
	<!-- Keyboard-reachable application surface (P1-5): the interaction layer
	     routes arrows/1-5/r/e/Space assuming canvas focus. -->
	<!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
	<canvas
		bind:this={canvas}
		class="arena-canvas"
		tabindex="0"
		role="application"
		aria-label="Agent Arena world — arrow keys navigate entities, 1 to 5 focus rooms, r resets view, e toggles timeline"
	></canvas>
</div>

<style>
	.arena-canvas-wrap {
		position: relative;
		width: 100%;
		background: var(--color-bg);
	}
	.arena-canvas {
		display: block;
		width: 100%;
		height: auto;
	}
</style>
