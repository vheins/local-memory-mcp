/**
 * WebGL2 capability probe used before lazy-loading the Three.js renderer.
 *
 * Kept free of any `three` import so the viewport can decide whether to fetch
 * the 3D chunk without paying the chunk cost on machines that only support
 * Canvas 2D. Accepts an injectable context factory for deterministic tests.
 */
export type ContextFactory = (type: string) => unknown;

function defaultCreateContext(type: string): unknown {
	if (typeof document === "undefined") return null;
	const probe = document.createElement("canvas");
	return probe.getContext(type);
}

/**
 * True when a WebGL2 context can be created. Never throws: a missing document,
 * a throwing `getContext`, or a null context all report false so callers fall
 * back to the 2D renderer.
 */
export function supportsWebGL2(createContext: ContextFactory = defaultCreateContext): boolean {
	try {
		return Boolean(createContext("webgl2"));
	} catch {
		return false;
	}
}
