// @vitest-environment node
/**
 * Arena stage sizing (VISUAL-FEAT-001): the arena root must fit inside the
 * desktop viewport (P2-5) without collapsing the world on short screens.
 */
import { describe, it, expect } from "vitest";
import { ARENA_CHROME_HEIGHT, ARENA_STAGE_MAX_HEIGHT, ARENA_STAGE_MIN_HEIGHT, arenaStageHeight } from "../stageSize";

describe("arenaStageHeight", () => {
	it("fits the arena inside a 900px desktop viewport", () => {
		const h = arenaStageHeight(900);
		expect(h).toBe(900 - ARENA_CHROME_HEIGHT);
		// root height = stage + fixed chrome; must not exceed the viewport
		expect(h + ARENA_CHROME_HEIGHT).toBeLessThanOrEqual(900);
	});

	it("fits the arena inside an 844px mobile viewport without hitting the floor", () => {
		const h = arenaStageHeight(844);
		expect(h).toBeGreaterThanOrEqual(ARENA_STAGE_MIN_HEIGHT);
		expect(h + ARENA_CHROME_HEIGHT).toBeLessThanOrEqual(844);
	});

	it("caps at the maximum on tall viewports", () => {
		expect(arenaStageHeight(2000)).toBe(ARENA_STAGE_MAX_HEIGHT);
	});

	it("keeps a legible floor on short viewports", () => {
		expect(arenaStageHeight(600)).toBe(ARENA_STAGE_MIN_HEIGHT);
		expect(arenaStageHeight(300)).toBe(ARENA_STAGE_MIN_HEIGHT);
	});

	it("falls back to a sane default for non-finite input", () => {
		expect(arenaStageHeight(Number.NaN)).toBe(520);
		expect(arenaStageHeight(0)).toBe(520);
	});
});
