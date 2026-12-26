/**
 * Lazy-loaded Three.js renderer factory.
 *
 * The viewport dynamic-imports this module ONLY after `supportsWebGL2()`
 * succeeds, so the `three` dependency stays in its own chunk. The default
 * export creates the renderer (throwing if WebGL context creation fails, which
 * the caller catches to mount the 2D fallback).
 */
import { ArenaThreeRenderer } from "./renderer";
import type { ArenaRendererLike } from "../arenaRendererContract";

export type ThreeRendererFactory = (canvas: HTMLCanvasElement) => ArenaRendererLike;

export function createArenaThreeRenderer(canvas: HTMLCanvasElement): ArenaRendererLike {
	return new ArenaThreeRenderer(canvas);
}

export { ArenaThreeRenderer };
