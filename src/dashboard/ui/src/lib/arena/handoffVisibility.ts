/**
 * Handoff beam visibility rule for the 3D arena.
 *
 * Handoff beams are limited to the hovered/selected entity or to handoffs
 * that first appeared within RECENT_HANDOFF_WINDOW_MS. This keeps dotted lines
 * from crossing the whole canvas at rest (legibility fix) while still showing
 * the live handoff when the user looks at it.
 */
import type { VisualHandoff } from "./arenaTypes";

/** How long a newly observed handoff stays "recently active". */
export const RECENT_HANDOFF_WINDOW_MS = 8000;

export interface HandoffRefs {
	hoveredId: string | null;
	selectedId: string | null;
}

/**
 * True when a handoff beam should be drawn. `firstSeenTs` is the timestamp
 * when the handoff id was first observed by the renderer (0 = unknown).
 */
export function shouldShowHandoff(
	handoff: Pick<VisualHandoff, "fromAgentId" | "toAgentId" | "taskId">,
	refs: HandoffRefs,
	firstSeenTs: number,
	now: number,
	windowMs: number = RECENT_HANDOFF_WINDOW_MS
): boolean {
	if (refs.hoveredId) {
		if (
			handoff.fromAgentId === refs.hoveredId ||
			handoff.toAgentId === refs.hoveredId ||
			handoff.taskId === refs.hoveredId
		) {
			return true;
		}
	}
	if (refs.selectedId) {
		if (
			handoff.fromAgentId === refs.selectedId ||
			handoff.toAgentId === refs.selectedId ||
			handoff.taskId === refs.selectedId
		) {
			return true;
		}
	}
	if (!Number.isFinite(firstSeenTs) || firstSeenTs <= 0) return false;
	return now - firstSeenTs <= windowMs;
}
