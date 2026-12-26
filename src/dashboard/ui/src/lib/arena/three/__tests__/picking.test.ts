// @vitest-environment node
/**
 * Picking NDC conversion + empty-section demand (VISUAL-FEAT-001).
 */
import { describe, it, expect } from "vitest";
import { screenToNdc } from "../picking";
import { demand, EMPTY_SECTION_DEMAND_FACTOR } from "../../arena-layout/grid";

describe("screenToNdc", () => {
	it("maps canvas corners to the expected NDC range", () => {
		expect(screenToNdc(0, 0, 800, 600)).toEqual({ x: -1, y: 1 });
		expect(screenToNdc(800, 600, 800, 600)).toEqual({ x: 1, y: -1 });
		const center = screenToNdc(400, 300, 800, 600);
		expect(center.x).toBeCloseTo(0, 6);
		expect(center.y).toBeCloseTo(0, 6);
	});

	it("is safe for zero-size canvases", () => {
		const p = screenToNdc(0, 0, 0, 0);
		expect(Number.isFinite(p.x)).toBe(true);
		expect(Number.isFinite(p.y)).toBe(true);
	});
});

describe("empty-section demand", () => {
	it("gives empty sections a reduced demand instead of their full weight", () => {
		expect(demand(0, 10)).toBe(10 * EMPTY_SECTION_DEMAND_FACTOR);
		expect(demand(0, 10)).toBeLessThan(demand(1, 10));
	});

	it("keeps the occupancy-aware formula for non-empty sections", () => {
		expect(demand(1, 5)).toBe(10);
		expect(demand(4, 3)).toBe(15);
	});
});
