// @vitest-environment node
/**
 * Handoff beam visibility rule + agent separation (VISUAL-FEAT-001).
 */
import { describe, it, expect } from "vitest";
import { RECENT_HANDOFF_WINDOW_MS, shouldShowHandoff } from "../../handoffVisibility";
import { separatePoints } from "../../arena-renderer/separation";
import { updateAgents } from "../../arena-renderer/physics";
import type { VisualAgent, ZoneRect } from "../../arenaTypes";

function makeAgent(id: string, x: number, y: number): VisualAgent {
	return {
		id,
		name: id,
		role: "executor",
		model: "",
		color: "#8b5cf6",
		x,
		y,
		targetX: x,
		targetY: y,
		vx: 0,
		vy: 0,
		state: "processing",
		health: "healthy",
		healthRing: 100,
		facing: "down",
		walkPhase: 0,
		claimedTaskIds: [],
		repos: [],
		handoffAnim: null
	} as unknown as VisualAgent;
}

describe("updateAgents separation", () => {
	it("pushes two co-located processing agents apart (P0-1 pile-up)", () => {
		const agents = new Map<string, VisualAgent>([
			["a1", makeAgent("a1", 200, 200)],
			["a2", makeAgent("a2", 200, 200)]
		]);
		const zone: ZoneRect = {
			id: "in_progress",
			label: "In Progress",
			x: 100,
			y: 100,
			w: 400,
			h: 300,
			color: "#3b82f6"
		};
		updateAgents(agents, new Map(), zone, 0.016, 1000, false, () => {});
		const a1 = agents.get("a1")!;
		const a2 = agents.get("a2")!;
		expect(Math.hypot(a2.x - a1.x, a2.y - a1.y)).toBeGreaterThanOrEqual(21.9);
	});

	it("does not move agents when reduced motion is enabled", () => {
		const agents = new Map<string, VisualAgent>([
			["a1", makeAgent("a1", 200, 200)],
			["a2", makeAgent("a2", 200, 200)]
		]);
		const zone: ZoneRect = {
			id: "in_progress",
			label: "In Progress",
			x: 100,
			y: 100,
			w: 400,
			h: 300,
			color: "#3b82f6"
		};
		updateAgents(agents, new Map(), zone, 0.016, 1000, true, () => {});
		expect(agents.get("a1")!.x).toBe(200);
		expect(agents.get("a2")!.y).toBe(200);
	});
});

describe("shouldShowHandoff", () => {
	const handoff = { fromAgentId: "a1", toAgentId: "a2", taskId: "t1" };

	it("hides an old handoff when nothing is hovered or selected", () => {
		expect(shouldShowHandoff(handoff, { hoveredId: null, selectedId: null }, 1000, 1000 + 60000)).toBe(false);
	});

	it("shows a recently seen handoff within the window", () => {
		const now = 10000;
		expect(shouldShowHandoff(handoff, { hoveredId: null, selectedId: null }, now, now)).toBe(true);
		expect(shouldShowHandoff(handoff, { hoveredId: null, selectedId: null }, now - RECENT_HANDOFF_WINDOW_MS, now)).toBe(
			true
		);
		expect(
			shouldShowHandoff(handoff, { hoveredId: null, selectedId: null }, now - RECENT_HANDOFF_WINDOW_MS - 1, now)
		).toBe(false);
	});

	it("shows a handoff touching the hovered or selected entity regardless of age", () => {
		expect(shouldShowHandoff(handoff, { hoveredId: "a1", selectedId: null }, 0, 1e9)).toBe(true);
		expect(shouldShowHandoff(handoff, { hoveredId: "a2", selectedId: null }, 0, 1e9)).toBe(true);
		expect(shouldShowHandoff(handoff, { hoveredId: null, selectedId: "t1" }, 0, 1e9)).toBe(true);
		expect(shouldShowHandoff(handoff, { hoveredId: null, selectedId: "other" }, 0, 1e9)).toBe(false);
	});
});

describe("separatePoints", () => {
	it("pushes two coincident points apart to the minimum distance", () => {
		const pts = [
			{ x: 100, y: 100 },
			{ x: 100, y: 100 }
		];
		separatePoints(pts, 20);
		// Coincident points are split along a deterministic unit angle: each
		// moves half of minDist away from the midpoint.
		expect(Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)).toBeCloseTo(20, 5);
	});

	it("leaves points already at or beyond minDist untouched", () => {
		const pts = [
			{ x: 0, y: 0 },
			{ x: 50, y: 0 }
		];
		separatePoints(pts, 20);
		expect(pts).toEqual([
			{ x: 0, y: 0 },
			{ x: 50, y: 0 }
		]);
	});

	it("clamps displaced points inside bounds", () => {
		const pts = [
			{ x: 1, y: 1 },
			{ x: 1, y: 1 }
		];
		separatePoints(pts, 40, { minX: 0, minY: 0, maxX: 500, maxY: 500 });
		for (const p of pts) {
			expect(p.x).toBeGreaterThanOrEqual(0);
			expect(p.y).toBeGreaterThanOrEqual(0);
			expect(p.x).toBeLessThanOrEqual(500);
			expect(p.y).toBeLessThanOrEqual(500);
		}
	});
});
