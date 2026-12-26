<script lang="ts">
	import { onDestroy } from "svelte";
	import { derived } from "svelte/store";
	import type { ArenaRendererLike } from "../lib/arena/arenaRendererContract";
	import type { ArenaScene, ArenaLayoutConfig } from "../lib/arena/arenaTypes";
	import { arenaStateManager } from "../lib/arena/arenaStateManager";
	import Icon from "../lib/Icon.svelte";
	import HoverTooltip from "./HoverTooltip.svelte";
	import ArenaMinimap from "./ArenaMinimap.svelte";
	import ArenaViewportCanvas from "./ArenaViewportCanvas.svelte";
	import ArenaViewportControls from "./ArenaViewportControls.svelte";
	import ArenaViewportInteraction from "./ArenaViewportInteraction.svelte";

	// ── Props ────────────────────────────────────────────────────────────────
	let {
		scene = null,
		loading = false,
		isDark = false,
		reducedMotion = false,
		reducedTransparency = false,
		onlayout
	}: {
		scene?: ArenaScene | null;
		loading?: boolean;
		isDark?: boolean;
		reducedMotion?: boolean;
		reducedTransparency?: boolean;
		/** Forward the measured canvas layout up (so the arena handler bakes at real dims). */
		onlayout?: (l: ArenaLayoutConfig) => void;
	} = $props();

	// ── Shared state ────────────────────────────────────────────────────────
	let renderer: ArenaRendererLike | null = $state(null);
	let layout: ArenaLayoutConfig | null = $state(null);
	let arenaCanvas: HTMLCanvasElement | null = $state(null);
	let hoverEntityType: "agent" | "task" | "repository" | null = $state(null);
	let hoverEntityId: string | null = $state(null);
	let tooltipPos: { x: number; y: number } | null = $state(null);

	// ── Store ──────────────────────────────────────────────────────────────
	const uiStore = derived(arenaStateManager.getStore(), ($s) => $s.ui);
	let currentZoom = $derived($uiStore.zoom);
	let currentPanX = $derived($uiStore.panX);
	let currentPanY = $derived($uiStore.panY);
	const zoomPercent = $derived(Math.round(currentZoom * 100));

	// ── Push viewport changes to renderer ──────────────────────────────────
	$effect(() => {
		if (renderer) renderer.setViewport(currentZoom, currentPanX, currentPanY);
	});

	// ── Push accessibility prefs to renderer ────────────────────────────────
	$effect(() => {
		if (renderer) renderer.setReducedMotion(reducedMotion);
	});
	$effect(() => {
		if (renderer) renderer.setReducedTransparency(reducedTransparency);
	});

	// ── Push selection to renderer (handoff-beam gating + selection ring) ──
	let currentSelectedId = $derived($uiStore.selectedEntityId);
	let currentSelectedType = $derived($uiStore.selectedEntityType);
	$effect(() => {
		if (renderer) renderer.setSelected(currentSelectedId, currentSelectedType);
	});

	// ── Push filter to renderer ────────────────────────────────────────────
	const filterUnsub = arenaStateManager.getStore().subscribe(($state) => {
		if (renderer) renderer.setFilter($state.ui.activeFilter);
	});
	onDestroy(() => filterUnsub());

	// ── Push scene + theme to renderer ──────────────────────────────────────
	$effect(() => {
		if (renderer && scene && layout) renderer.update(scene, layout, isDark);
	});

	// ── Zoom control callbacks ─────────────────────────────────────────────
	function zoomIn(): void {
		arenaStateManager.setZoom(Math.min(3.0, currentZoom * (1 + 0.15)));
	}
	function zoomOut(): void {
		arenaStateManager.setZoom(Math.max(0.1, currentZoom * (1 - 0.15)));
	}
	function resetView(): void {
		arenaStateManager.resetView();
		renderer?.resetCamera?.();
	}

	// ── Interaction callbacks ──────────────────────────────────────────────
	function onRendererReady(r: ArenaRendererLike): void {
		renderer = r;
	}
	function onLayoutReady(l: ArenaLayoutConfig): void {
		layout = l;
		onlayout?.(l);
	}
	function onCanvasReady(c: HTMLCanvasElement): void {
		arenaCanvas = c;
	}
	function onHover(id: string | null, type: "agent" | "task" | null, pos: { x: number; y: number } | null): void {
		hoverEntityId = id;
		hoverEntityType = type;
		tooltipPos = pos;
	}
</script>

<div class="arena-wrap">
	<div class="arena-stage">
		<ArenaViewportCanvas
			{scene}
			{loading}
			{isDark}
			{reducedMotion}
			{reducedTransparency}
			zoom={currentZoom}
			panX={currentPanX}
			panY={currentPanY}
			onrenderer={onRendererReady}
			onlayout={onLayoutReady}
			oncanvas={onCanvasReady}
		/>

		{#if arenaCanvas}
			<ArenaViewportInteraction
				{renderer}
				{scene}
				canvas={arenaCanvas}
				zoom={currentZoom}
				panX={currentPanX}
				panY={currentPanY}
				onhover={onHover}
			/>
		{/if}

		<HoverTooltip entityType={hoverEntityType} entityId={hoverEntityId} position={tooltipPos} />

		<!-- Empty: no active agents -->
		{#if scene && scene.agents.size === 0 && !loading}
			<div class="arena-empty">
				<Icon name="users" size={30} strokeWidth={1.2} />
				<div style="font-weight:700;font-size:0.9rem">No active agents</div>
				<div class="arena-empty-sub">Agents appear here when they claim tasks across your repositories</div>
			</div>
		{/if}
	</div>

	<!-- DOM chrome below the stage: never overlays rooms at any viewport size -->
	<div class="arena-chrome" aria-label="Arena view controls">
		<ArenaViewportControls {zoomPercent} onzoomIn={zoomIn} onzoomOut={zoomOut} onresetView={resetView} />
		<ArenaMinimap {renderer} {layout} {scene} {isDark} {currentZoom} />
	</div>
</div>

<style>
	.arena-wrap {
		position: relative;
		width: 100%;
		display: flex;
		flex-direction: column;
		background: var(--color-bg);
	}
	.arena-stage {
		position: relative;
		width: 100%;
	}
	.arena-chrome {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 8px 12px;
		border-top: 1px solid var(--color-border);
		background: var(--color-surface, var(--color-bg));
	}
	:global(.arena-canvas:focus-visible) {
		outline: 3px solid var(--color-primary);
		outline-offset: 2px;
	}
	:global(.sr-only) {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}
	.arena-empty {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 10px;
		color: var(--color-text-muted);
		pointer-events: none;
	}
	.arena-empty-sub {
		font-size: 0.73rem;
		opacity: 0.6;
		text-align: center;
		max-width: 280px;
	}
	@media (max-width: 640px) {
		.arena-chrome {
			flex-wrap: wrap;
			justify-content: center;
		}
	}
</style>
