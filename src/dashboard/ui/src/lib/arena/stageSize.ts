/**
 * Arena stage sizing shared by the arena bootstrap (AgentArena) and the canvas
 * mount (ArenaViewportCanvas). Keeping one formula means the layout manager's
 * initial dimensions match the measured canvas.
 *
 * Fixed vertical chrome accounted for (desktop 1440 and mobile 390 both land
 * near this total): topbar (60) + shell padding (48 desktop / 24 mobile) +
 * arena header (65 desktop / ~93 wrapped mobile) + collapsed filter bar (45) +
 * chrome row with minimap (119 desktop / 94 mobile) + legend (35 / 59 wrapped) +
 * collapsed repository cluster (45) + collapsed timeline handle (36) + root
 * border (2) ≈ 455 desktop / ~472 mobile. Subtracting it keeps the arena root
 * inside a 900px desktop viewport and an 844px mobile viewport; the 360px floor
 * keeps the world legible on short viewports and 800px caps it on tall displays.
 */
export const ARENA_CHROME_HEIGHT = 480;
export const ARENA_STAGE_MIN_HEIGHT = 360;
export const ARENA_STAGE_MAX_HEIGHT = 800;

export function arenaStageHeight(viewportHeight: number): number {
	if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return 520;
	const available = viewportHeight - ARENA_CHROME_HEIGHT;
	return Math.max(ARENA_STAGE_MIN_HEIGHT, Math.min(available, ARENA_STAGE_MAX_HEIGHT));
}
