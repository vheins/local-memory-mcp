/**
 * Structural scene signature for the Three.js renderer's rebuild decision.
 *
 * The shared `sceneSignature` (arena-renderer/utils.ts) hashes live agent x/y
 * for the 2D renderer's wake detection. The Three renderer mutates those
 * positions every active frame through the wander sim and updates agent
 * instances incrementally via `syncAgents`, so hashing them here would rebuild
 * the entire scene graph (rooms, sprite textures, InstancedMeshes, claim links)
 * on every poll that arrives after any agent moved.
 *
 * This signature covers only what the scene build actually bakes: agent/task/
 * handoff/repository identity and structural attributes (status, claimed tasks,
 * labels, task positions). Live agent wander positions (x/y and targetX/targetY)
 * are intentionally excluded.
 */
import type { ArenaScene } from "../arenaTypes";

export function arenaStructuralSignature(scene: ArenaScene): string {
	let h = 0;
	const mix = (v: string | number) => {
		if (typeof v === "number") {
			h = (h * 31 + v) | 0;
			return;
		}
		const len = v.length;
		h = (h * 31 + len) | 0;
		h = (h * 31 + (v.charCodeAt(0) || 0)) | 0;
		h = (h * 31 + (v.charCodeAt(len - 1) || 0)) | 0;
		if (len > 2) h = (h * 31 + (v.charCodeAt(len >> 1) || 0)) | 0;
		let roll = 0x811c9dc5;
		for (let i = 0; i < len; i++) {
			roll ^= v.charCodeAt(i);
			roll = Math.imul(roll, 0x01000193);
		}
		h = (h * 31 + roll) | 0;
	};
	mix(scene.agents.size);
	mix(scene.tasks.size);
	mix(scene.handoffs.length);
	mix(scene.repositories.size);
	for (const a of scene.agents.values()) {
		mix(a.id);
		mix(a.name);
		mix(a.role);
		for (const repo of a.repos) mix(repo);
		mix(a.state);
		mix(a.currentAction);
		mix(a.health);
		mix(a.color);
		for (const tid of a.claimedTaskIds) mix(tid);
	}
	for (const t of scene.tasks.values()) {
		mix(t.id);
		mix(Math.round(t.x));
		mix(Math.round(t.y));
		mix(t.status);
		mix(t.priorityLevel);
		mix(t.taskCode);
		mix(t.title);
		mix(t.repo);
		mix(t.claimedByAgentId ?? "");
	}
	for (const hp of scene.handoffs) {
		mix(hp.id ?? "");
		mix(hp.fromAgentId ?? "");
		mix(hp.toAgentId ?? "");
		mix(hp.taskId ?? "");
	}
	for (const r of scene.repositories.values()) mix(r.id);
	return String(h);
}
