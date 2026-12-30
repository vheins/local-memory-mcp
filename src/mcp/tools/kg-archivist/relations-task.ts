import { randomUUID } from "crypto";
import type { SQLiteStore } from "../../storage/sqlite";
import { logger } from "../../utils/logger";
import { KG_MAX_TASK_RELATION_ENTITIES } from "../../utils/constants";
import { KG_RELATION_CONFIDENCE_SEMANTIC } from "./relations-conf";
import { extractEntities, type ExtractedEntity } from "./extract";
import { observationText } from "./observation-text";

// ---------------------------------------------------------------------------
// Task-specific semantic relations
// ---------------------------------------------------------------------------

/** Optional task relation inputs (parent link + decision references). */
export interface TaskRelationsOptions {
	parentId?: string | null;
	decisionRefs?: string[];
}

/** One task relation edge to persist together with its observation. */
export interface PlannedTaskRelation {
	from_entity: string;
	from_type: string;
	to_entity: string;
	to_type: string;
	relation_type: "depends_on" | "inspired_by";
}

/**
 * Await-free write plan for {@link applyTaskRelations} (TASK-449): every NLP
 * extraction happened in {@link prepareTaskRelations} BEFORE the caller
 * acquires the exclusive write lock. The lock callback is reentrant
 * in-process, so it must not await — any yield inside it would let a
 * same-process prune interleave and late KG writes could land after the delete.
 */
export interface PreparedTaskRelations {
	now: string;
	repo: string;
	owner: string;
	observation: string;
	edges: PlannedTaskRelation[];
}

/**
 * Run the async extraction phase for a task's semantic relations without
 * writing anything: extracts entities from the task content and its parent
 * task (when present), and returns the relation edges to write. Returns null
 * when there is nothing to write.
 */
export async function prepareTaskRelations(
	content: string,
	title: string,
	owner: string,
	repo: string,
	db: SQLiteStore,
	options?: TaskRelationsOptions
): Promise<PreparedTaskRelations | null> {
	if (!content || content.trim().length === 0) return null;

	// Extract entities from current task content
	let entities: ExtractedEntity[];
	try {
		entities = await extractEntities(content);
	} catch (err) {
		logger.warn("[KG-Archivist] Entity extraction failed for task relations, skipping", {
			error: String(err)
		});
		return null;
	}

	if (entities.length === 0) return null;

	const now = new Date().toISOString();
	// Bounded relation fan-out (audit F13): both sides of every cross-product
	// are capped, so one task can add at most N² edges per parent link and
	// N per decision ref.
	const relationEntities = entities.slice(0, KG_MAX_TASK_RELATION_ENTITIES);
	const entityNames = relationEntities.map((e) => e.name);
	const entityTypeByName = new Map(relationEntities.map((e) => [e.name, e.type]));
	const fromType = (name: string): string => entityTypeByName.get(name) ?? "concept";
	const edges: PlannedTaskRelation[] = [];

	// ── 1. parent_id → depends_on relations ──
	if (options?.parentId) {
		const parentTask = db.tasks.getTaskById(options.parentId);
		// Skip canceled parents (mirror worker.ts:241-242): a canceled parent's
		// entities were already orphan-swept, so extracting from it would only
		// re-create dangling relation targets (TASK-065 / MEM-473).
		if (parentTask && parentTask.status !== "canceled") {
			const parentContent = `${parentTask.title}\n${parentTask.description ?? ""}`;
			let parentEntities: ExtractedEntity[];
			try {
				parentEntities = await extractEntities(parentContent);
			} catch (err) {
				logger.warn("[KG-Archivist] Entity extraction failed for parent task, skipping parent relations", {
					error: String(err)
				});
				parentEntities = [];
			}

			if (parentEntities.length > 0) {
				const parentSlice = parentEntities.slice(0, KG_MAX_TASK_RELATION_ENTITIES);
				for (const taskEntityName of entityNames) {
					for (const parentEntity of parentSlice) {
						edges.push({
							from_entity: taskEntityName,
							from_type: fromType(taskEntityName),
							to_entity: parentEntity.name,
							to_type: parentEntity.type,
							relation_type: "depends_on"
						});
					}
				}
			}
		}
	}

	// ── 2. decision_refs → inspired_by relations ──
	if (options?.decisionRefs && options.decisionRefs.length > 0) {
		for (const ref of options.decisionRefs) {
			const decisionName = ref.trim();
			if (!decisionName) continue;

			// Create inspired_by relations from task entities to this decision
			for (const taskEntityName of entityNames) {
				edges.push({
					from_entity: taskEntityName,
					from_type: fromType(taskEntityName),
					to_entity: decisionName,
					to_type: "decision",
					relation_type: "inspired_by"
				});
			}
		}
	}

	return {
		now,
		repo,
		owner: owner ?? "",
		// The observation text MUST go through observationText() (audit
		// F12 / TASK-045): free-form relation texts are unreachable by every
		// deleter (`deleteObservationsAndOrphans` matches on
		// `observationText(domain, title)`), so they would leak forever.
		observation: observationText("task", title),
		edges
	};
}

/**
 * Persist a {@link PreparedTaskRelations} plan SYNCHRONOUSLY — no awaits,
 * safe to run inside the exclusive write lock (TASK-449). Failures are logged
 * at `warn` and never thrown.
 */
export function applyTaskRelations(plan: PreparedTaskRelations, db: SQLiteStore): void {
	for (const edge of plan.edges) {
		try {
			// ensureRelation upserts BOTH endpoints — the task entity AND the
			// parent/decision entity — then inserts the edge, all in one BEGIN
			// IMMEDIATE transaction. A concurrent orphan-sweep can therefore
			// neither delete a fresh endpoint between the upsert and the insert
			// nor sweep it afterwards (TASK-073 / MEM-482).
			db.knowledgeGraph.ensureRelation({
				from_entity: edge.from_entity,
				from_type: edge.from_type,
				to_entity: edge.to_entity,
				to_type: edge.to_type,
				relation_type: edge.relation_type,
				repo: plan.repo,
				owner: plan.owner,
				created_at: plan.now,
				confidence: KG_RELATION_CONFIDENCE_SEMANTIC
			});
			db.knowledgeGraph.insertObservation({
				id: randomUUID(),
				entity_name: edge.from_entity,
				observation: plan.observation,
				repo: plan.repo,
				owner: plan.owner,
				created_at: plan.now
			});
		} catch (err) {
			logger.warn(
				edge.relation_type === "depends_on"
					? "[KG-Archivist] Failed to save depends_on relation"
					: "[KG-Archivist] Failed to save inspired_by relation",
				{ error: String(err), from: edge.from_entity, to: edge.to_entity }
			);
		}
	}
}

/**
 * Extracts entities from task content and creates semantic KG relations based
 * on task metadata:
 *
 * - **parent_id → `depends_on`**: Links entities from the current task to
 *   entities extracted from the parent task's title/description.
 * - **decision_refs → `inspired_by`**: Ensures an entity exists for each
 *   decision reference (e.g. "ADR-006") and links task entities to it.
 *
 * Observations: Each relation also generates an observation record to make
 * the linkage queryable via the KG query engine.
 * Failures are logged at `warn` level but never thrown.
 *
 * **Bounded cross-products (audit F13).** Both relation families are Cartesian
 * products — `|task entities| × |parent entities|` and `|task entities| ×
 * |decision refs|` — so an unbounded writer makes the edge cost quadratic in
 * the entity count of two documents. Measured on a real corpus: 346 parented
 * tasks produced 260,421 `depends_on` edges (20.2% of the entire graph), ~750
 * edges per parent link. Both sides are therefore capped at
 * `KG_MAX_TASK_RELATION_ENTITIES`; extraction order (people → places →
 * organizations → nouns) means the retained slice keeps the most specific
 * entity types.
 */
export async function saveTaskRelations(
	content: string,
	title: string,
	owner: string,
	repo: string,
	db: SQLiteStore,
	options?: TaskRelationsOptions
): Promise<void> {
	const plan = await prepareTaskRelations(content, title, owner, repo, db, options);
	if (plan) applyTaskRelations(plan, db);
}
