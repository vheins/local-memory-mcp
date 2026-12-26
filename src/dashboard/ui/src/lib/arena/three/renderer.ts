/**
 * WebGL2 Three.js renderer lifecycle for the Agent Arena.
 *
 * Lazy-loaded from the Arena viewport (dynamic import) so `three` lands in its
 * own chunk. Owns the renderer, perspective camera, resize observer, DPR cap
 * (2), settle-freeze (animation loop stops when idle), visibility pause, and
 * full disposal on unmount. Implements ArenaRendererLike so the interaction
 * layer and minimap work unchanged.
 */
import * as THREE from "three";
import type { ArenaScene, ArenaLayoutConfig, ZoneRect } from "../arenaTypes";
import type { FilterState } from "../arenaEvents";
import type { ArenaRendererLike } from "../arenaRendererContract";
import { sectionsToZones } from "../arenaTransform-layout";
import { getArenaLayoutManager } from "../arena-layout/ArenaLayoutManager";
import type { ArenaLayoutManager } from "../arena-layout/ArenaLayoutManager";
import { filterEquals, getCanvasCssSize, type WanderState } from "../arena-renderer/utils";
import { updateAgents, updateHandoffAnim } from "../arena-renderer/physics";
import { isAggregateLod } from "./camera";
import { ArenaCameraController } from "./cameraController";
import { ArenaPicker } from "./picking";
import { buildArenaThreeScene, type ArenaThreeSceneHandle } from "./scene";
import { arenaStructuralSignature } from "./structuralSignature";

const MAX_DPR = 2;
const SETTLE_FREEZE_FRAMES = 20;
const SETTLE_FREEZE_MS = 600;

export class ArenaThreeRenderer implements ArenaRendererLike {
	private renderer: THREE.WebGLRenderer;
	private cameraController = new ArenaCameraController();
	private picker: ArenaPicker;
	private canvas: HTMLCanvasElement;
	private sceneRoot: THREE.Scene = new THREE.Scene();
	private handle: ArenaThreeSceneHandle | null = null;
	private layoutManager: ArenaLayoutManager = getArenaLayoutManager();
	private scene: ArenaScene | null = null;
	private layout: ArenaLayoutConfig | null = null;
	private isDark = false;
	private hoveredId: string | null = null;
	private selectedId: string | null = null;
	private selectedType: "agent" | "task" | "repository" | null = null;
	private activeFilter: FilterState = { repository: null, roles: [], priorities: [], statuses: [], search: "" };
	private reducedMotion = false;
	private reducedTransparency = false;
	private viewportZoom = 1;
	private viewportPanX = 0;
	private viewportPanY = 0;
	private cssWidth = 960;
	private cssHeight = 520;
	private wander = new Map<string, WanderState>();
	private firstSeenHandoffs = new Map<string, number>();
	private rafLoopActive = false;
	private paused = false;
	private disposed = false;
	private ts = 0;
	private prevTs = 0;
	private quietFrames = 0;
	private lastActivityTs = 0;
	private frozen = false;
	private freezeGapPending = false;
	private lastSignature: string | null = null;
	private sceneDirty = true;
	private lastRenderedHovered: string | null = null;
	private lastRenderedSelected: string | null = null;
	private lastRenderedSelectedType: "agent" | "task" | "repository" | null = null;
	private lastRenderedZoom = 1;
	private lastRenderedPanX = 0;
	private lastRenderedPanY = 0;
	private lastRenderedFilter: FilterState | null = null;
	private lastRenderedReducedMotion = false;
	private lastRenderedReducedTransparency = false;
	private lastRenderedIsDark = false;
	private lastRenderedLayout: ArenaLayoutConfig | null = null;
	private lastAggregate = false;
	private resizeObserver: ResizeObserver | null = null;
	private onVisibilityChange = (): void => {
		if (typeof document === "undefined") return;
		if (document.hidden) {
			this.paused = true;
			this.stopLoop();
		} else {
			this.paused = false;
			this.wake();
		}
	};

	constructor(canvas: HTMLCanvasElement) {
		this.canvas = canvas;
		this.renderer = new THREE.WebGLRenderer({
			canvas,
			antialias: true,
			alpha: false,
			powerPreference: "low-power"
		});
		this.renderer.setPixelRatio(Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, MAX_DPR));
		this.picker = new ArenaPicker(this.cameraController.camera);
		this.sceneRoot.background = new THREE.Color("#0a0e1a");
		this.sceneRoot.add(new THREE.AmbientLight("#ffffff", 1));
		this.measure();
		this.renderer.setSize(this.cssWidth, this.cssHeight, false);
		this.cameraController.setSize(this.cssWidth, this.cssHeight);
		this.applyCamera();
		if (typeof ResizeObserver !== "undefined") {
			this.resizeObserver = new ResizeObserver(() => this.resize());
			this.resizeObserver.observe(canvas);
		}
		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", this.onVisibilityChange);
			if (document.hidden) this.paused = true;
		}
	}

	// ── ArenaRendererLike ────────────────────────────────────────────────
	update(scene: ArenaScene, layout: ArenaLayoutConfig, isDark: boolean): void {
		const sig = arenaStructuralSignature(scene);
		const prevLayout = this.layout;
		const prevIsDark = this.isDark;
		this.sceneDirty = sig !== this.lastSignature;
		const needsRebuild = this.sceneDirty || prevLayout !== layout || prevIsDark !== isDark;
		this.lastSignature = sig;
		this.scene = scene;
		this.layout = layout;
		this.layoutManager = layout.layoutManager ?? getArenaLayoutManager();
		this.isDark = isDark;
		if (needsRebuild) {
			this.rebuildScene();
			// An unchanged poll must not wake a settled loop (no idle rAF).
			this.wake();
		}
	}

	setHovered(id: string | null): void {
		if (id === this.hoveredId) return;
		this.hoveredId = id;
		this.wake();
	}

	setFilter(filter: FilterState): void {
		if (!filterEquals(filter, this.activeFilter)) {
			this.activeFilter = {
				repository: filter.repository,
				roles: [...filter.roles],
				priorities: [...filter.priorities],
				statuses: [...filter.statuses],
				search: filter.search
			};
			this.sceneDirty = true;
			this.rebuildScene();
			this.wake();
		}
	}

	setReducedMotion(enabled: boolean): void {
		if (enabled === this.reducedMotion) return;
		this.reducedMotion = enabled;
		this.wake();
	}

	setReducedTransparency(enabled: boolean): void {
		if (enabled === this.reducedTransparency) return;
		this.reducedTransparency = enabled;
		this.sceneDirty = true;
		this.rebuildScene();
		this.wake();
	}

	setSelected(id: string | null, type: "agent" | "task" | "repository" | null): void {
		if (id === this.selectedId && type === this.selectedType) return;
		this.selectedId = id;
		this.selectedType = type;
		this.wake();
	}

	getSelected() {
		return { id: this.selectedId, type: this.selectedType };
	}

	start(): void {
		this.frozen = false;
		this.quietFrames = 0;
		this.freezeGapPending = false;
		this.lastActivityTs = typeof performance !== "undefined" ? performance.now() : 0;
		this.lastSignature = null;
		this.sceneDirty = true;
		this.wake();
	}

	stop(): void {
		this.stopLoop();
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.stopLoop();
		if (this.resizeObserver) {
			this.resizeObserver.disconnect();
			this.resizeObserver = null;
		}
		if (typeof document !== "undefined") {
			document.removeEventListener("visibilitychange", this.onVisibilityChange);
		}
		this.handle?.dispose();
		this.handle = null;
		this.picker.dispose();
		this.sceneRoot.clear();
		this.renderer.dispose();
		this.renderer.forceContextLoss();
	}

	setViewport(zoom: number, panX: number, panY: number): void {
		const nextZoom = Math.max(0.1, Math.min(3, zoom));
		if (nextZoom === this.viewportZoom && panX === this.viewportPanX && panY === this.viewportPanY) return;
		this.viewportZoom = nextZoom;
		this.viewportPanX = panX;
		this.viewportPanY = panY;
		this.wake();
	}

	orbitBy(dx: number, dy: number): void {
		this.cameraController.orbitBy(dx, dy);
		this.wake();
	}

	resetCamera(): void {
		this.cameraController.reset();
		this.wake();
	}

	getViewportWorldBounds(): { x: number; y: number; w: number; h: number } {
		const z = this.viewportZoom || 1;
		return { x: -this.viewportPanX / z, y: -this.viewportPanY / z, w: this.cssWidth / z, h: this.cssHeight / z };
	}

	getZones(): ZoneRect[] {
		if (!this.layout) return [];
		return sectionsToZones(this.layoutManager.getSections());
	}

	getViewportInfo() {
		return {
			zoom: this.viewportZoom,
			panX: this.viewportPanX,
			panY: this.viewportPanY,
			canvasW: this.cssWidth,
			canvasH: this.cssHeight
		};
	}

	hitTestAgent(mx: number, my: number): string | null {
		const hit = this.hitTest(mx, my);
		return hit?.type === "agent" ? hit.id : null;
	}

	hitTestAgentWithPos(mx: number, my: number): { id: string; wx: number; wy: number } | null {
		if (!this.scene) return null;
		const hit = this.hitTest(mx, my);
		if (!hit) return null;
		const agent = this.scene.agents.get(hit.id);
		if (agent) return { id: agent.id, wx: agent.x, wy: agent.y };
		const task = this.scene.tasks.get(hit.id);
		if (task) return { id: task.id, wx: task.x, wy: task.y };
		return null;
	}

	hitTestTask(mx: number, my: number): string | null {
		const hit = this.hitTest(mx, my);
		return hit?.type === "task" ? hit.id : null;
	}

	hitTest(mx: number, my: number): { type: "agent" | "task"; id: string } | null {
		if (!this.handle || !this.scene) return null;
		return this.picker.pick(mx, my, this.cssWidth, this.cssHeight, this.handle.pickTargets);
	}

	focusEntity(id: string, type: "agent" | "task"): void {
		if (!this.scene) return;
		const entity = type === "agent" ? this.scene.agents.get(id) : this.scene.tasks.get(id);
		if (!entity) return;
		const pos = "targetX" in entity ? { x: entity.targetX, y: entity.targetY } : { x: entity.x, y: entity.y };
		// Center the viewport on the entity at 2x (same contract as the 2D
		// renderer); the camera rig derives its target from the viewport.
		this.setViewport(2.0, this.cssWidth / 2 - pos.x * 2, this.cssHeight / 2 - pos.y * 2);
	}

	// ── Internals ────────────────────────────────────────────────────────
	private measure(): void {
		const css = getCanvasCssSize(this.canvas);
		const w = this.canvas.clientWidth || css.w || 960;
		const h = this.canvas.clientHeight || css.h || 520;
		this.cssWidth = w > 0 ? w : 960;
		this.cssHeight = h > 0 ? h : 520;
	}

	private resize(): void {
		if (this.disposed) return;
		this.measure();
		this.renderer.setPixelRatio(Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, MAX_DPR));
		this.renderer.setSize(this.cssWidth, this.cssHeight, false);
		this.cameraController.setSize(this.cssWidth, this.cssHeight);
		// Scene geometry is centred on the canvas size, so a resize rebuilds it.
		this.sceneDirty = true;
		if (this.scene && this.layout) this.rebuildScene();
		this.wake();
	}

	private rebuildScene(): void {
		if (!this.scene || !this.layout) return;
		const sections = this.layoutManager.getSections();
		if (this.handle) {
			this.sceneRoot.remove(this.handle.root);
			this.handle.dispose();
			this.handle = null;
		}
		this.handle = buildArenaThreeScene({
			scene: this.scene,
			sections,
			canvasWidth: this.cssWidth,
			canvasHeight: this.cssHeight,
			isDark: this.isDark,
			reducedTransparency: this.reducedTransparency,
			filter: this.activeFilter
		});
		this.sceneRoot.add(this.handle.root);
		this.sceneRoot.background = new THREE.Color(this.isDark ? "#0a0e1a" : "#dde3ed");
		this.lastSignature = arenaStructuralSignature(this.scene);
		this.sceneDirty = false;
		// A fresh handle defaults to detailed LOD; re-apply the current LOD state
		// before rendering so a rebuild while zoomed out stays in aggregate mode.
		const aggregate = isAggregateLod(this.viewportZoom);
		this.lastAggregate = aggregate;
		this.handle.setAggregateLod(aggregate);
		this.renderOnce();
	}

	private applyCamera(): void {
		this.cameraController.apply(this.viewportZoom, this.viewportPanX, this.viewportPanY);
	}

	private hasRenderWork(): boolean {
		return (
			this.sceneDirty ||
			this.layout !== this.lastRenderedLayout ||
			this.isDark !== this.lastRenderedIsDark ||
			this.hoveredId !== this.lastRenderedHovered ||
			this.selectedId !== this.lastRenderedSelected ||
			this.selectedType !== this.lastRenderedSelectedType ||
			this.viewportZoom !== this.lastRenderedZoom ||
			this.viewportPanX !== this.lastRenderedPanX ||
			this.viewportPanY !== this.lastRenderedPanY ||
			this.reducedMotion !== this.lastRenderedReducedMotion ||
			this.reducedTransparency !== this.lastRenderedReducedTransparency ||
			!this.lastRenderedFilter ||
			!filterEquals(this.activeFilter, this.lastRenderedFilter)
		);
	}

	private snapshotRendered(): void {
		this.sceneDirty = false;
		this.lastRenderedLayout = this.layout;
		this.lastRenderedIsDark = this.isDark;
		this.lastRenderedHovered = this.hoveredId;
		this.lastRenderedSelected = this.selectedId;
		this.lastRenderedSelectedType = this.selectedType;
		this.lastRenderedZoom = this.viewportZoom;
		this.lastRenderedPanX = this.viewportPanX;
		this.lastRenderedPanY = this.viewportPanY;
		this.lastRenderedReducedMotion = this.reducedMotion;
		this.lastRenderedReducedTransparency = this.reducedTransparency;
		this.lastRenderedFilter = {
			repository: this.activeFilter.repository,
			roles: [...this.activeFilter.roles],
			priorities: [...this.activeFilter.priorities],
			statuses: [...this.activeFilter.statuses],
			search: this.activeFilter.search
		};
	}

	/** Resume the animation loop when work is pending and the tab is visible. */
	private wake(): void {
		if (this.disposed || this.paused) return;
		this.frozen = false;
		this.quietFrames = 0;
		this.lastActivityTs = typeof performance !== "undefined" ? performance.now() : 0;
		if (!this.rafLoopActive) {
			this.rafLoopActive = true;
			this.renderer.setAnimationLoop(this.loop);
		}
	}

	private stopLoop(): void {
		if (this.rafLoopActive) {
			this.renderer.setAnimationLoop(null);
			this.rafLoopActive = false;
		}
	}

	private loop = (ts: number): void => {
		this.ts = ts;
		if (!this.hasRenderWork()) {
			this.quietFrames++;
			if (this.quietFrames >= SETTLE_FREEZE_FRAMES || ts - this.lastActivityTs >= SETTLE_FREEZE_MS) {
				this.frozen = true;
				this.freezeGapPending = true;
				this.stopLoop();
				return;
			}
		} else {
			this.quietFrames = 0;
			this.lastActivityTs = ts;
		}
		if (this.freezeGapPending) {
			this.freezeGapPending = false;
			this.prevTs = ts;
		}
		const dt = Math.min((ts - this.prevTs) / 1000, 0.05);
		this.prevTs = ts;
		try {
			this.stepSim(dt, ts);
			this.renderOnce();
			this.snapshotRendered();
		} catch (err) {
			console.error("[ArenaThreeRenderer] frame error:", err);
		}
	};

	private stepSim(dt: number, ts: number): void {
		if (!this.scene || !this.layout) return;
		const sections = this.layoutManager.getSections();
		const inProgress = sections.find((s) => s.id === "in_progress") ?? sections[0];
		if (inProgress) {
			const c = inProgress.contentRect;
			updateAgents(
				this.scene.agents,
				this.wander,
				{
					id: inProgress.id,
					label: inProgress.label,
					x: c.x,
					y: c.y,
					w: c.w,
					h: c.h,
					color: inProgress.visual.color
				},
				dt,
				ts,
				this.reducedMotion,
				updateHandoffAnim
			);
		}
		// Soft separation happens inside updateAgents (shared with the 2D fallback).
		this.handle?.syncAgents(this.scene);
	}

	private renderOnce(): void {
		if (!this.layout) return;
		this.applyCamera();
		const aggregate = isAggregateLod(this.viewportZoom);
		if (aggregate !== this.lastAggregate) {
			this.lastAggregate = aggregate;
			this.handle?.setAggregateLod(aggregate);
		}
		if (this.scene && this.handle) {
			const now = typeof performance !== "undefined" ? performance.now() : Date.now();
			for (const h of this.scene.handoffs) {
				if (!this.firstSeenHandoffs.has(h.id)) this.firstSeenHandoffs.set(h.id, now);
			}
			for (const id of Array.from(this.firstSeenHandoffs.keys())) {
				if (!this.scene.handoffs.some((h) => h.id === id)) this.firstSeenHandoffs.delete(id);
			}
			this.handle.updateSelectionRing(this.scene, this.hoveredId, this.selectedId);
			this.handle.updateHandoffs(
				this.scene,
				{ hoveredId: this.hoveredId, selectedId: this.selectedId },
				this.firstSeenHandoffs,
				now,
				this.activeFilter
			);
		}
		this.renderer.render(this.sceneRoot, this.cameraController.camera);
	}
}
