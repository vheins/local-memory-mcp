/**
 * Soft agent separation for the 3D arena.
 *
 * Task-adjacent targets can coincide when several agents claim work in the
 * same room, which piled sprites and labels on top of each other. After the
 * physics step, overlapping agents are nudged apart along the line between
 * them (deterministic, no randomness) while staying inside the arena bounds.
 */

export interface SeparablePoint {
	x: number;
	y: number;
}

export interface SeparationBounds {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

/**
 * Push apart any pair of points closer than `minDist`. Mutates the points in
 * place; a point exactly on another is displaced along a deterministic angle
 * derived from its index so the result stays reproducible.
 */
export function separatePoints(points: SeparablePoint[], minDist: number, bounds?: SeparationBounds): void {
	if (!Number.isFinite(minDist) || minDist <= 0) return;
	for (let i = 0; i < points.length; i++) {
		for (let j = i + 1; j < points.length; j++) {
			const a = points[i];
			const b = points[j];
			const dx = b.x - a.x;
			const dy = b.y - a.y;
			const dist = Math.hypot(dx, dy);
			if (dist >= minDist) continue;
			if (dist < 1e-6) {
				// Coincident points: pick a deterministic unit direction and split
				// them to exactly minDist apart.
				const angle = (i * 2.399 + j * 0.7) % (Math.PI * 2);
				const ux = Math.cos(angle);
				const uy = Math.sin(angle);
				const half = minDist / 2;
				a.x -= ux * half;
				a.y -= uy * half;
				b.x += ux * half;
				b.y += uy * half;
				continue;
			}
			const push = (minDist - dist) / 2;
			const ux = dx / dist;
			const uy = dy / dist;
			a.x -= ux * push;
			a.y -= uy * push;
			b.x += ux * push;
			b.y += uy * push;
		}
	}
	if (!bounds) return;
	// Ignore inverted bounds (a room smaller than the clamp margin on tiny
	// canvases) rather than collapsing every point onto one edge.
	const minX = bounds.minX <= bounds.maxX ? bounds.minX : -Infinity;
	const maxX = bounds.minX <= bounds.maxX ? bounds.maxX : Infinity;
	const minY = bounds.minY <= bounds.maxY ? bounds.minY : -Infinity;
	const maxY = bounds.minY <= bounds.maxY ? bounds.maxY : Infinity;
	for (const p of points) {
		p.x = Math.min(maxX, Math.max(minX, p.x));
		p.y = Math.min(maxY, Math.max(minY, p.y));
	}
}
