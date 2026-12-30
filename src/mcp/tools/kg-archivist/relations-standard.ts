import { randomUUID } from "crypto";
import type { SQLiteStore } from "../../storage/sqlite";
import { logger } from "../../utils/logger";
import { KG_MAX_TASK_RELATION_ENTITIES } from "../../utils/constants";
import { KG_RELATION_CONFIDENCE_SEMANTIC } from "./relations-conf";
import { extractEntities, type ExtractedEntity } from "./extract";
import { observationText } from "./observation-text";

// ---------------------------------------------------------------------------
// Standard-specific semantic relations
// ---------------------------------------------------------------------------

/** Input for a standard's semantic relations (the DB fields the writer reads). */
export interface StandardRelationsInput {
	id: string;
	title: string;
	content: string;
	context: string;
	stack: string[];
	parent_id: string | null;
	owner: string;
	repo: string | null;
}

/** One standard relation edge to persist together with its observation. */
export interface PlannedStandardRelation {
	from_entity: string;
	from_type: string;
	to_entity: string;
	to_type: string;
	relation_type: "extends" | "related_to";
	/** Parent (`extends`) failures warn; similar (`related_to`) misses stay silent. */
	log_failure: boolean;
}

/**
 * Await-free write plan for {@link applyStandardRelations} (TASK-449): every
 * NLP extraction happened in {@link prepareStandardRelations} BEFORE the
 * caller acquires the exclusive write lock. The lock callback is reentrant
 * in-process, so it must not await — any yield inside it would let a
 * same-process prune interleave and late KG writes could land after the delete.
 */
export interface PreparedStandardRelations {
	now: string;
	repo: string;
	owner: string;
	observation: string;
	entities: ExtractedEntity[];
	edges: PlannedStandardRelation[];
}

/**
 * Run the async extraction phase for a standard's semantic relations without
 * writing anything: extracts entities from the supplementary fields, the
 * parent standard (when present), and similar standards, and returns the
 * relation edges to write. Returns null when there is nothing to write.
 */
export async function prepareStandardRelations(
	standard: StandardRelationsInput,
	db: SQLiteStore
): Promise<PreparedStandardRelations | null> {
	// ── 1. Extract entities from supplementary fields (title + context + stack) ──
	const supplementaryText = [standard.title, standard.context, ...(standard.stack ?? [])].filter(Boolean).join("\n");

	if (!supplementaryText.trim()) return null;

	let entities: ExtractedEntity[];
	try {
		entities = await extractEntities(supplementaryText);
	} catch (err) {
		logger.warn("[KG-Archivist] Entity extraction failed for standard relations, skipping", {
			error: String(err)
		});
		return null;
	}

	if (entities.length === 0) return null;

	const now = new Date().toISOString();
	const repo = standard.repo ?? "";
	const owner = standard.owner ?? "";
	// Bounded relation fan-out (audit F13) — the entity/observation writes
	// below still cover EVERY extracted entity; only the cross-products are
	// capped.
	const relationEntities = entities.slice(0, KG_MAX_TASK_RELATION_ENTITIES);
	const entityNames = relationEntities.map((e) => e.name);
	const entityTypeByName = new Map(relationEntities.map((e) => [e.name, e.type]));
	const fromType = (name: string): string => entityTypeByName.get(name) ?? "concept";
	const edges: PlannedStandardRelation[] = [];

	// ── 2. parent_id → extends relations ──
	if (standard.parent_id) {
		const parentStandard = db.standards.getById(standard.parent_id);
		if (parentStandard) {
			let parentEntities: ExtractedEntity[];
			try {
				const parentText = `${parentStandard.title}\n${parentStandard.content}`;
				parentEntities = await extractEntities(parentText);
			} catch (err) {
				logger.warn("[KG-Archivist] Entity extraction failed for parent standard, skipping extends relations", {
					error: String(err)
				});
				parentEntities = [];
			}

			if (parentEntities.length > 0) {
				for (const entityName of entityNames) {
					for (const parentEntity of parentEntities.slice(0, KG_MAX_TASK_RELATION_ENTITIES)) {
						edges.push({
							from_entity: entityName,
							from_type: fromType(entityName),
							to_entity: parentEntity.name,
							to_type: parentEntity.type,
							relation_type: "extends",
							log_failure: true
						});
					}
				}
			}
		}
	}

	// ── 3. similarity → related_to relations ──
	try {
		const similarStandards = db.standards.searchBySimilarity(standard.content, {
			owner: standard.owner || undefined,
			repo: standard.repo || undefined,
			limit: 5,
			minScore: 0.6
		});

		const relatedStandards = similarStandards.filter((s) => s.id !== standard.id);

		for (const similar of relatedStandards) {
			// Skip if already linked via parent_id→extends
			if (similar.id === standard.parent_id) continue;

			let similarEntities: ExtractedEntity[];
			try {
				const similarText = `${similar.title}\n${similar.content}`;
				similarEntities = await extractEntities(similarText);
			} catch (err) {
				logger.warn("[KG-Archivist] Entity extraction failed for similar standard, skipping related_to", {
					error: String(err),
					standardId: similar.id
				});
				continue;
			}

			if (similarEntities.length === 0) continue;

			for (const entityName of entityNames) {
				for (const similarEntity of similarEntities.slice(0, KG_MAX_TASK_RELATION_ENTITIES)) {
					edges.push({
						from_entity: entityName,
						from_type: fromType(entityName),
						to_entity: similarEntity.name,
						to_type: similarEntity.type,
						relation_type: "related_to",
						log_failure: false
					});
				}
			}
		}
	} catch (err) {
		logger.warn("[KG-Archivist] Failed to search similar standards for related_to relations", {
			error: String(err)
		});
	}

	return {
		now,
		repo,
		owner,
		observation: observationText("standard", standard.title),
		entities,
		edges
	};
}

/**
 * Persist a {@link PreparedStandardRelations} plan SYNCHRONOUSLY — no awaits,
 * safe to run inside the exclusive write lock (TASK-449). Failures are logged
 * at `warn` and never thrown.
 */
export function applyStandardRelations(plan: PreparedStandardRelations, db: SQLiteStore): void {
	const { now, repo, owner, observation } = plan;

	for (const entity of plan.entities) {
		try {
			// ensureObservation upserts the entity AND inserts the observation
			// in one BEGIN IMMEDIATE transaction, so a concurrent
			// orphan-sweep (deleteOrphanEntities) cannot delete the fresh
			// entity between the upsert and the observation insert — the
			// observations.entity_name → entities(name) FK can never fail
			// (TASK-073 / MEM-482).
			db.knowledgeGraph.ensureObservation({
				id: randomUUID(),
				name: entity.name,
				type: entity.type,
				description: null,
				observation,
				repo,
				owner,
				created_at: now
			});
		} catch (err) {
			logger.warn("[KG-Archivist] Failed to save standard entity", {
				error: String(err),
				entity: entity.name
			});
		}
	}

	for (const edge of plan.edges) {
		try {
			// Upsert both endpoints first (the target comes from another
			// document and may have been swept) so the FK on
			// relations.from_entity/to_entity cannot fail (TASK-065 / MEM-473).
			db.knowledgeGraph.ensureRelation({
				from_entity: edge.from_entity,
				from_type: edge.from_type,
				to_entity: edge.to_entity,
				to_type: edge.to_type,
				relation_type: edge.relation_type,
				repo,
				owner,
				created_at: now,
				confidence: KG_RELATION_CONFIDENCE_SEMANTIC
			});
			db.knowledgeGraph.insertObservation({
				id: randomUUID(),
				entity_name: edge.from_entity,
				// Contract-format text (audit F12 / TASK-045): the old
				// free-form `"extends relation: A → B"` could not be matched
				// by any deleter, so it leaked forever and pinned its entity
				// against the orphan sweep.
				observation,
				repo,
				owner,
				created_at: now
			});
		} catch (err) {
			if (edge.log_failure) {
				logger.warn("[KG-Archivist] Failed to save extends relation", {
					error: String(err),
					from: edge.from_entity,
					to: edge.to_entity
				});
			}
			// Silent for related_to: relation may already exist.
		}
	}
}

/**
 * Extracts entities from standard supplementary fields (title, context, stack)
 * and creates semantic KG relations for coding standards:
 *
 * - **parent_id → `extends`**: Links entities from the current standard to
 *   entities extracted from the parent standard's title/content.
 * - **similarity → `related_to`**: Links entities from the current standard
 *   to entities from semantically similar standards (using vector search).
 *
 * Entity extraction from the standard's main `content` field is handled
 * separately by `saveExtractions()`. This function handles the supplementary
 * fields that are specific to standards (context, stack, title).
 *
 * Observations: Each entity also generates an observation record.
 * Failures are logged at `warn` level but never thrown.
 *
 * **Bounded cross-products (audit F13).** `extends` is
 * `|entities| × |parent entities|` and `related_to` is
 * `|entities| × |similar entities| × up to 5 similar standards` — the widest
 * fan-out of any writer in the graph. Both sides of both products are capped at
 * `KG_MAX_TASK_RELATION_ENTITIES` so one standard write can add at most
 * N² + 5N² edges instead of an unbounded product of three document sizes.
 */
export async function saveStandardRelations(standard: StandardRelationsInput, db: SQLiteStore): Promise<void> {
	const plan = await prepareStandardRelations(standard, db);
	if (plan) applyStandardRelations(plan, db);
}
