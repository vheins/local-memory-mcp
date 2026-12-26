/**
 * Shared renderer contract for the Agent Arena viewport.
 *
 * Both the WebGL2 Three.js renderer (lazy-loaded) and the legacy Canvas 2D
 * renderer implement this surface, so the interaction layer, minimap, and
 * viewport component do not depend on which backend is active.
 */
import type { ArenaScene, ArenaLayoutConfig, ZoneRect } from "./arenaTypes";
import type { FilterState } from "./arenaEvents";

export interface ArenaRendererLike {
	update(scene: ArenaScene, layout: ArenaLayoutConfig, isDark: boolean): void;
	setHovered(id: string | null): void;
	setFilter(filter: FilterState): void;
	setReducedMotion(enabled: boolean): void;
	setReducedTransparency(enabled: boolean): void;
	setSelected(id: string | null, type: "agent" | "task" | "repository" | null): void;
	getSelected(): { id: string | null; type: "agent" | "task" | "repository" | null };
	start(): void;
	stop(): void;
	/** Optional full resource release (WebGL renderer). 2D fallback has no dispose. */
	dispose?(): void;
	/** Optional orbit control (Three.js camera); the 2D renderer ignores it. */
	orbitBy?(dx: number, dy: number): void;
	/** Optional camera reset (Three.js camera) — the store reset still applies. */
	resetCamera?(): void;
	setViewport(zoom: number, panX: number, panY: number): void;
	getViewportWorldBounds(): { x: number; y: number; w: number; h: number };
	getZones(): ZoneRect[];
	getViewportInfo(): { zoom: number; panX: number; panY: number; canvasW: number; canvasH: number };
	hitTestAgent(mx: number, my: number): string | null;
	hitTestAgentWithPos(mx: number, my: number): { id: string; wx: number; wy: number } | null;
	hitTestTask(mx: number, my: number): string | null;
	hitTest(mx: number, my: number): { type: "agent" | "task"; id: string } | null;
	focusEntity(id: string, type: "agent" | "task"): void;
}
