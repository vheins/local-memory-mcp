/**
 * Three.js scene builder for the Agent Arena.
 *
 * Translates the existing `ArenaScene` + `ArenaLayoutManager` section bounds
 * into a WebGL scene graph: rooms from SectionBounds (empty rooms collapse to
 * a flat mat with a muted label), workstations and agents as InstancedMesh,
 * two-line task label sprites, claim links, and aggregate-LOD cluster badges.
 * World coordinates are arena CSS pixels centred on the canvas origin.
 */
import * as THREE from "three";
import type { ArenaScene, VisualAgent, VisualTask } from "../arenaTypes";
import type { SectionBounds } from "../arena-layout/types";
import type { FilterState } from "../arenaEvents";
import { STATUS_TO_ZONE } from "../arenaTransform-utils";
import { matchesAgentFilter, matchesTaskFilter, isFilterActive } from "../arena-renderer/utils";
import { createRoomLabelSprite, createTaskLabelSprite, createClusterLabelSprite, disposeSprite } from "./labels";
import type { PickTarget } from "./picking";
import { shouldShowHandoff, type HandoffRefs } from "../handoffVisibility";

export interface ArenaBuildInput {
	scene: ArenaScene;
	sections: SectionBounds[];
	canvasWidth: number;
	canvasHeight: number;
	isDark: boolean;
	reducedTransparency: boolean;
	filter: FilterState;
}

export interface ArenaThreeSceneHandle {
	root: THREE.Group;
	pickTargets: PickTarget[];
	taskIds: string[];
	agentIds: string[];
	/** Re-write agent instance matrices from the live scene positions (wander sim). */
	syncAgents(scene: ArenaScene): void;
	updateSelectionRing(scene: ArenaScene, hoveredId: string | null, selectedId: string | null): void;
	updateHandoffs(
		scene: ArenaScene,
		refs: HandoffRefs,
		firstSeen: Map<string, number>,
		now: number,
		filter: FilterState
	): void;
	setAggregateLod(aggregate: boolean): void;
	dispose(): void;
}

const TASK_PRIORITY_COLORS: Record<string, string> = {
	p0: "#ef4444",
	p1: "#f59e0b",
	p2: "#3b82f6",
	p3: "#64748b"
};

function disposeObject(root: THREE.Object3D): void {
	root.traverse((obj) => {
		// Sprites share a module-level geometry owned by Three; disposeSprite
		// handles their material/texture only.
		if (obj instanceof THREE.Sprite) {
			disposeSprite(obj);
			return;
		}
		const mesh = obj as THREE.Mesh;
		if (mesh.geometry) mesh.geometry.dispose();
		const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
		if (Array.isArray(mat)) {
			for (const m of mat) disposeMaterial(m);
		} else if (mat) {
			disposeMaterial(mat);
		}
	});
}

function disposeMaterial(material: THREE.Material): void {
	const withMap = material as THREE.Material & { map?: THREE.Texture | null };
	if (withMap.map && !(material instanceof THREE.SpriteMaterial)) withMap.map.dispose();
	material.dispose();
}

function zoneOfTask(task: VisualTask): string {
	return STATUS_TO_ZONE[task.status] ?? "pending";
}

function pointInRect(x: number, y: number, rect: { x: number; y: number; w: number; h: number }): boolean {
	return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

interface TaskInstance {
	task: VisualTask;
	zoneId: string;
}

/**
 * Build the static scene graph for one scene snapshot. The returned handle
 * owns only the objects it creates and must be disposed before rebuilding.
 */
export function buildArenaThreeScene(input: ArenaBuildInput): ArenaThreeSceneHandle {
	const { scene, sections, canvasWidth, canvasHeight, isDark, reducedTransparency, filter } = input;
	const halfW = canvasWidth / 2;
	const halfH = canvasHeight / 2;
	const root = new THREE.Group();
	root.name = "arena-root";

	const hasFilter = isFilterActive(filter);
	const visibleTasks = Array.from(scene.tasks.values()).filter(
		(t) => !hasFilter || matchesTaskFilter(t, filter, scene.agents)
	);
	const visibleAgents = Array.from(scene.agents.values()).filter(
		(a) => !hasFilter || matchesAgentFilter(a, filter, scene.tasks)
	);

	// ── Global floor ──────────────────────────────────────────────────────
	const floor = new THREE.Mesh(
		new THREE.PlaneGeometry(canvasWidth, canvasHeight),
		new THREE.MeshBasicMaterial({ color: isDark ? "#0a0e1a" : "#dde3ed" })
	);
	floor.rotation.x = -Math.PI / 2;
	floor.position.y = -0.5;
	root.add(floor);

	// ── Rooms ─────────────────────────────────────────────────────────────
	const roomsGroup = new THREE.Group();
	roomsGroup.name = "rooms";
	root.add(roomsGroup);
	const clusters = new THREE.Group();
	clusters.name = "clusters";
	clusters.visible = false;
	root.add(clusters);

	for (const section of sections) {
		const { rect, visual } = section;
		const cx = rect.x + rect.w / 2 - halfW;
		const cz = rect.y + rect.h / 2 - halfH;
		const sectionTasks = visibleTasks.filter((t) => zoneOfTask(t) === section.id);
		const sectionAgents = visibleAgents.filter((a) => pointInRect(a.targetX, a.targetY, rect));
		const empty = sectionTasks.length === 0 && sectionAgents.length === 0;
		const color = new THREE.Color(visual.color);

		if (empty) {
			// Empty rooms collapse to a flat mat with a muted label.
			const mat = new THREE.Mesh(
				new THREE.BoxGeometry(rect.w, 1.5, rect.h),
				new THREE.MeshBasicMaterial({
					color: color.clone().multiplyScalar(isDark ? 0.32 : 0.6),
					transparent: !reducedTransparency,
					opacity: reducedTransparency ? 1 : 0.75
				})
			);
			mat.position.set(cx, 0.25, cz);
			roomsGroup.add(mat);
		} else {
			const slab = new THREE.Mesh(
				new THREE.BoxGeometry(rect.w, 6, rect.h),
				new THREE.MeshBasicMaterial({
					color: color.clone().multiplyScalar(isDark ? 0.28 : 0.55)
				})
			);
			slab.position.set(cx, 3, cz);
			roomsGroup.add(slab);
			const edges = new THREE.LineSegments(
				new THREE.EdgesGeometry(slab.geometry),
				new THREE.LineBasicMaterial({ color: visual.color })
			);
			edges.position.copy(slab.position);
			roomsGroup.add(edges);
		}

		const label = createRoomLabelSprite(
			section.label,
			`${sectionTasks.length} tasks · ${sectionAgents.length} agents`,
			visual.color,
			isDark,
			empty
		);
		label.position.set(cx, empty ? 6 : 16, rect.y - halfH + 10);
		roomsGroup.add(label);

		// Aggregate LOD cluster badge (one per non-empty room).
		if (!empty) {
			const cluster = createClusterLabelSprite(sectionTasks.length + sectionAgents.length, visual.color);
			cluster.position.set(cx, 30, cz);
			clusters.add(cluster);
		}
	}

	// ── Workstations (InstancedMesh) ──────────────────────────────────────
	const tasks: TaskInstance[] = visibleTasks.map((task) => ({ task, zoneId: zoneOfTask(task) }));
	const taskIds = tasks.map((t) => t.task.id);
	let taskMesh: THREE.InstancedMesh | null = null;
	if (tasks.length > 0) {
		const geom = new THREE.BoxGeometry(34, 8, 22);
		const mat = new THREE.MeshBasicMaterial({ color: "#ffffff" });
		taskMesh = new THREE.InstancedMesh(geom, mat, tasks.length);
		taskMesh.name = "workstations";
		const dummy = new THREE.Object3D();
		const zoneColor = new Map(sections.map((s) => [s.id, s.visual.color]));
		tasks.forEach(({ task, zoneId }, i) => {
			dummy.position.set(task.x - halfW, 7, task.y - halfH);
			dummy.updateMatrix();
			taskMesh!.setMatrixAt(i, dummy.matrix);
			taskMesh!.setColorAt(i, new THREE.Color(zoneColor.get(zoneId) ?? "#64748b"));
		});
		taskMesh.instanceMatrix.needsUpdate = true;
		if (taskMesh.instanceColor) taskMesh.instanceColor.needsUpdate = true;
		taskMesh.computeBoundingSphere();
		taskMesh.userData.entityIds = taskIds;
		root.add(taskMesh);
	}

	// ── Task labels: two lines (code + title), no fixed 12-char cut ───────
	const taskLabels = new THREE.Group();
	taskLabels.name = "task-labels";
	for (const { task } of tasks) {
		const repoShort = task.repo.split("/").pop() ?? "";
		const codeLine = repoShort ? `${repoShort}·${task.taskCode}` : task.taskCode;
		const label = createTaskLabelSprite(codeLine, task.title, isDark);
		label.position.set(task.x - halfW, 34, task.y - halfH + 22);
		taskLabels.add(label);
	}
	root.add(taskLabels);

	// ── Agents (InstancedMesh) ────────────────────────────────────────────
	const agentIds = visibleAgents.map((a) => a.id);
	let agentMesh: THREE.InstancedMesh | null = null;
	if (visibleAgents.length > 0) {
		const geom = new THREE.CapsuleGeometry(8, 14, 4, 8);
		const mat = new THREE.MeshBasicMaterial({ color: "#ffffff" });
		agentMesh = new THREE.InstancedMesh(geom, mat, visibleAgents.length);
		agentMesh.name = "agents";
		const dummy = new THREE.Object3D();
		visibleAgents.forEach((agent, i) => {
			dummy.position.set(agent.x - halfW, 18, agent.y - halfH);
			dummy.updateMatrix();
			agentMesh!.setMatrixAt(i, dummy.matrix);
			agentMesh!.setColorAt(i, new THREE.Color(agent.color || "#8b5cf6"));
		});
		agentMesh.instanceMatrix.needsUpdate = true;
		if (agentMesh.instanceColor) agentMesh.instanceColor.needsUpdate = true;
		agentMesh.computeBoundingSphere();
		agentMesh.userData.entityIds = agentIds;
		root.add(agentMesh);
	}

	// ── Claim links (subtle) — endpoints track live agent positions ────────
	const claimLinks: Array<{ agentId: string; taskId: string }> = [];
	for (const agent of visibleAgents) {
		for (const tid of agent.claimedTaskIds) {
			if (!scene.tasks.has(tid)) continue;
			claimLinks.push({ agentId: agent.id, taskId: tid });
		}
	}
	let claimAttr: THREE.Float32BufferAttribute | null = null;
	if (claimLinks.length > 0) {
		const positions = new Float32Array(claimLinks.length * 6);
		const geom = new THREE.BufferGeometry();
		claimAttr = new THREE.Float32BufferAttribute(positions, 3);
		geom.setAttribute("position", claimAttr);
		const lines = new THREE.LineSegments(
			geom,
			new THREE.LineBasicMaterial({
				color: isDark ? "#94a3b8" : "#64748b",
				transparent: !reducedTransparency,
				opacity: reducedTransparency ? 0.45 : 0.22
			})
		);
		lines.name = "claim-links";
		root.add(lines);
	}

	/** Re-write claim-link endpoints from live agent positions (same as 2D). */
	const syncClaimLinks = (sceneData: ArenaScene): void => {
		if (!claimAttr) return;
		const arr = claimAttr.array as Float32Array;
		claimLinks.forEach(({ agentId, taskId }, i) => {
			const agent = sceneData.agents.get(agentId);
			const task = sceneData.tasks.get(taskId);
			if (!agent || !task) return;
			const o = i * 6;
			arr[o] = agent.x - halfW;
			arr[o + 1] = 10;
			arr[o + 2] = agent.y - halfH;
			arr[o + 3] = task.x - halfW;
			arr[o + 4] = 10;
			arr[o + 5] = task.y - halfH;
		});
		claimAttr.needsUpdate = true;
	};
	syncClaimLinks(scene);

	// ── Handoff beams (only hovered/selected/recent) ──────────────────────
	// One persistent LineSegments with a preallocated position buffer: per-frame
	// updates rewrite the buffer in place instead of allocating new GPU objects.
	const handoffGroup = new THREE.Group();
	handoffGroup.name = "handoff-beams";
	root.add(handoffGroup);
	let handoffCapacity = Math.max(1, scene.handoffs.length);
	const handoffGeom = new THREE.BufferGeometry();
	const handoffAttr = new THREE.Float32BufferAttribute(new Float32Array(handoffCapacity * 6), 3);
	handoffGeom.setAttribute("position", handoffAttr);
	handoffGeom.setDrawRange(0, 0);
	const handoffLines = new THREE.LineSegments(
		handoffGeom,
		new THREE.LineBasicMaterial({
			color: "#f59e0b",
			transparent: !reducedTransparency,
			opacity: reducedTransparency ? 0.8 : 0.55
		})
	);
	handoffLines.name = "handoff-beam";
	handoffLines.frustumCulled = false;
	handoffLines.visible = false;
	handoffGroup.add(handoffLines);

	// ── Hover / selection ring ────────────────────────────────────────────
	const ring = new THREE.Mesh(
		new THREE.RingGeometry(16, 21, 28),
		new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.9, side: THREE.DoubleSide })
	);
	ring.name = "selection-ring";
	ring.rotation.x = -Math.PI / 2;
	ring.position.y = 2;
	ring.visible = false;
	root.add(ring);

	const pickTargets: PickTarget[] = [];
	if (agentMesh) pickTargets.push({ object: agentMesh, type: "agent", ids: agentIds });
	if (taskMesh) pickTargets.push({ object: taskMesh, type: "task", ids: taskIds });

	const findEntityPosition = (sceneData: ArenaScene, id: string | null): { x: number; y: number } | null => {
		if (!id) return null;
		const agent: VisualAgent | undefined = sceneData.agents.get(id);
		if (agent) return { x: agent.x, y: agent.y };
		const task: VisualTask | undefined = sceneData.tasks.get(id);
		if (task) return { x: task.x, y: task.y };
		return null;
	};

	const handle: ArenaThreeSceneHandle = {
		root,
		pickTargets,
		taskIds,
		agentIds,
		syncAgents(sceneData) {
			syncClaimLinks(sceneData);
			if (!agentMesh) return;
			const dummy = new THREE.Object3D();
			agentIds.forEach((id, i) => {
				const agent = sceneData.agents.get(id);
				if (!agent) return;
				dummy.position.set(agent.x - halfW, 18, agent.y - halfH);
				dummy.updateMatrix();
				agentMesh!.setMatrixAt(i, dummy.matrix);
			});
			agentMesh.instanceMatrix.needsUpdate = true;
			// Matrices moved: refresh the sphere so frustum culling and
			// InstancedMesh.raycast test the live positions, not the old ones.
			agentMesh.computeBoundingSphere();
		},
		updateSelectionRing(sceneData, hoveredId, selectedId) {
			const pos = findEntityPosition(sceneData, selectedId) ?? findEntityPosition(sceneData, hoveredId);
			if (!pos) {
				ring.visible = false;
				return;
			}
			ring.visible = true;
			ring.position.set(pos.x - halfW, 2, pos.y - halfH);
			const mat = ring.material as THREE.MeshBasicMaterial;
			mat.color.set(selectedId ? "#f59e0b" : "#ffffff");
		},
		updateHandoffs(sceneData, refs, firstSeen, now, activeFilter) {
			const activeFilterOn = isFilterActive(activeFilter);
			const pts: number[] = [];
			for (const h of sceneData.handoffs) {
				const from = sceneData.agents.get(h.fromAgentId);
				if (!from) continue;
				if (activeFilterOn && !matchesAgentFilter(from, activeFilter, sceneData.tasks)) continue;
				let toX: number;
				let toY: number;
				if (h.toAgentId) {
					const to = sceneData.agents.get(h.toAgentId);
					if (!to) continue;
					toX = to.x;
					toY = to.y;
				} else if (h.taskId) {
					const t = sceneData.tasks.get(h.taskId);
					if (!t) continue;
					toX = t.x;
					toY = t.y;
				} else continue;
				const seen = firstSeen.get(h.id) ?? 0;
				if (!shouldShowHandoff(h, refs, seen, now)) continue;
				pts.push(from.x - halfW, 14, from.y - halfH, toX - halfW, 14, toY - halfH);
			}
			const count = pts.length / 6;
			if (count === 0) {
				handoffLines.visible = false;
				handoffGeom.setDrawRange(0, 0);
				return;
			}
			// Grow the buffer only when the beam count exceeds its capacity.
			if (count > handoffCapacity) {
				handoffCapacity = count;
				handoffGeom.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(count * 6), 3));
			}
			const attr = handoffGeom.getAttribute("position") as THREE.Float32BufferAttribute;
			const arr = attr.array as Float32Array;
			for (let i = 0; i < count * 6; i++) arr[i] = pts[i];
			attr.needsUpdate = true;
			handoffGeom.setDrawRange(0, count * 2);
			handoffLines.visible = true;
		},
		setAggregateLod(aggregate) {
			clusters.visible = aggregate;
			taskLabels.visible = !aggregate;
			if (taskMesh) taskMesh.visible = !aggregate;
			if (agentMesh) agentMesh.visible = !aggregate;
		},
		dispose() {
			disposeObject(root);
		}
	};
	return handle;
}

/** Exposed for tests: task priority → marker color (kept for parity with 2D LOD). */
export function taskMarkerColor(priorityLevel: string): string {
	return TASK_PRIORITY_COLORS[priorityLevel] ?? "#64748b";
}
