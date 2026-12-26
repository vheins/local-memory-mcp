/**
 * CanvasTexture label sprites for the Three.js Arena scene.
 *
 * All text lives in sprites drawn onto 2D canvases so it stays crisp at the
 * native device pixel ratio without adding DOM nodes inside the WebGL canvas.
 * Room labels, two-line task labels (code + title, no fixed 12-char cut), and
 * aggregate cluster count badges all go through `makeSprite`.
 */
import * as THREE from "three";
import { ARENA_FONT_MONO, ARENA_FONT_STACK } from "../arena-renderer/utils";

const SPRITE_PADDING = 10;

function makeSprite(
	draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
	pixelW: number,
	pixelH: number,
	worldW: number,
	worldH: number
): THREE.Sprite {
	const canvas = document.createElement("canvas");
	canvas.width = pixelW;
	canvas.height = pixelH;
	const ctx = canvas.getContext("2d");
	if (ctx) draw(ctx, pixelW, pixelH);
	const texture = new THREE.CanvasTexture(canvas);
	texture.colorSpace = THREE.SRGBColorSpace;
	texture.minFilter = THREE.LinearFilter;
	texture.magFilter = THREE.LinearFilter;
	texture.needsUpdate = true;
	const material = new THREE.SpriteMaterial({
		map: texture,
		transparent: true,
		depthWrite: false
	});
	const sprite = new THREE.Sprite(material);
	sprite.scale.set(worldW, worldH, 1);
	return sprite;
}

/** Dispose a sprite's texture/material (sprites are rebuilt on scene updates). */
export function disposeSprite(sprite: THREE.Sprite): void {
	sprite.material.map?.dispose();
	sprite.material.dispose();
}

/** Fit text into maxWidth, ellipsizing only when it genuinely overflows. */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
	if (ctx.measureText(text).width <= maxWidth) return text;
	let out = text;
	while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
		out = out.slice(0, -1);
	}
	return `${out}…`;
}

/**
 * Room label sprite: section name plus a compact count line. Empty rooms get
 * a muted single-line label because they collapse to a flat mat.
 */
export function createRoomLabelSprite(
	label: string,
	subLabel: string,
	color: string,
	isDark: boolean,
	empty: boolean
): THREE.Sprite {
	const pixelW = 256;
	const pixelH = empty ? 64 : 88;
	return makeSprite(
		(ctx, w, h) => {
			ctx.clearRect(0, 0, w, h);
			ctx.fillStyle = isDark ? "rgba(15,23,42,0.78)" : "rgba(255,255,255,0.86)";
			ctx.beginPath();
			ctx.roundRect(2, 2, w - 4, h - 4, 10);
			ctx.fill();
			ctx.strokeStyle = color;
			ctx.lineWidth = 2;
			ctx.stroke();

			ctx.textAlign = "left";
			ctx.textBaseline = "middle";
			ctx.fillStyle = color;
			ctx.font = `700 24px ${ARENA_FONT_STACK}`;
			ctx.fillText(fitText(ctx, label.toUpperCase(), w - SPRITE_PADDING * 2), SPRITE_PADDING, empty ? h / 2 : 26);
			if (!empty) {
				ctx.fillStyle = isDark ? "rgba(203,213,225,0.9)" : "rgba(51,65,85,0.85)";
				ctx.font = `500 20px ${ARENA_FONT_STACK}`;
				ctx.fillText(fitText(ctx, subLabel, w - SPRITE_PADDING * 2), SPRITE_PADDING, 60);
			}
		},
		pixelW,
		pixelH,
		empty ? 150 : 170,
		empty ? 36 : 54
	);
}

/**
 * Task label sprite: two lines — task code line (repo·code, untruncated unless
 * wider than the cell) and the task title line. The full text is available in
 * the DOM tooltip; the sprite never applies the old fixed 12-char cut.
 */
export function createTaskLabelSprite(codeLine: string, title: string, isDark: boolean): THREE.Sprite {
	const pixelW = 320;
	const pixelH = 96;
	return makeSprite(
		(ctx, w, h) => {
			ctx.clearRect(0, 0, w, h);
			ctx.fillStyle = isDark ? "rgba(10,15,28,0.72)" : "rgba(255,255,255,0.82)";
			ctx.beginPath();
			ctx.roundRect(2, 2, w - 4, h - 4, 10);
			ctx.fill();
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			ctx.fillStyle = isDark ? "#e2e8f0" : "#0f172a";
			ctx.font = `700 24px ${ARENA_FONT_MONO}`;
			ctx.fillText(fitText(ctx, codeLine, w - SPRITE_PADDING * 2), w / 2, 30);
			ctx.fillStyle = isDark ? "rgba(148,163,184,0.95)" : "rgba(51,65,85,0.9)";
			ctx.font = `500 21px ${ARENA_FONT_STACK}`;
			ctx.fillText(fitText(ctx, title, w - SPRITE_PADDING * 2), w / 2, 66);
		},
		pixelW,
		pixelH,
		170,
		51
	);
}

/** Aggregate LOD cluster badge: count inside a colored disc. */
export function createClusterLabelSprite(count: number, color: string): THREE.Sprite {
	const pixelW = 128;
	const pixelH = 128;
	return makeSprite(
		(ctx, w, h) => {
			ctx.clearRect(0, 0, w, h);
			ctx.fillStyle = color;
			ctx.beginPath();
			ctx.arc(w / 2, h / 2, w / 2 - 6, 0, Math.PI * 2);
			ctx.fill();
			ctx.strokeStyle = "#ffffff";
			ctx.lineWidth = 4;
			ctx.stroke();
			ctx.fillStyle = "#ffffff";
			ctx.font = `800 52px ${ARENA_FONT_STACK}`;
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			ctx.fillText(String(count), w / 2, h / 2 + 2);
		},
		pixelW,
		pixelH,
		56,
		56
	);
}
