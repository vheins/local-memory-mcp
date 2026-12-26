// @vitest-environment node
/**
 * WebGL2 fallback detection (VISUAL-FEAT-001).
 * `supportsWebGL2` takes an injectable context factory so the probe is
 * deterministic in node without a real canvas.
 */
import { describe, it, expect, vi } from "vitest";
import { supportsWebGL2 } from "../webglSupport";

describe("supportsWebGL2", () => {
	it("returns true when the webgl2 context factory yields a context", () => {
		const factory = vi.fn(() => ({}) as unknown);
		expect(supportsWebGL2(factory)).toBe(true);
		expect(factory).toHaveBeenCalledWith("webgl2");
	});

	it("returns false when context creation yields null (WebGL unavailable)", () => {
		expect(supportsWebGL2(() => null)).toBe(false);
	});

	it("returns false when getContext throws instead of propagating", () => {
		expect(
			supportsWebGL2(() => {
				throw new Error("WebGL blocked");
			})
		).toBe(false);
	});

	it("probes only webgl2 — never falls back to webgl1", () => {
		const calls: string[] = [];
		supportsWebGL2((type) => {
			calls.push(type);
			return null;
		});
		expect(calls).toEqual(["webgl2"]);
	});
});
