// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { get } from "svelte/store";
import { createRecentActionsHandler } from "../useRecentActions";
import { recentActions, recentActionsPage, recentActionsTotalItems } from "../../stores";
import type { RecentAction } from "../../stores";

function makeAction(id: number, iso: string): RecentAction {
	return { id, action: "read", created_at: iso };
}

function fakeScroller(metrics: { scrollTop: number; scrollHeight: number; clientHeight: number }): HTMLDivElement {
	const el = document.createElement("div");
	for (const [key, value] of Object.entries(metrics)) {
		Object.defineProperty(el, key, { value, writable: true, configurable: true });
	}
	el.scrollTo = vi.fn() as unknown as typeof el.scrollTo;
	return el;
}

describe("useRecentActions", () => {
	beforeEach(() => {
		recentActions.set([]);
		recentActionsPage.set(1);
		recentActionsTotalItems.set(0);
	});

	it("newest-first keeps the store order (newest at top) and groups by date", () => {
		const newest = makeAction(2, "2026-12-26T10:00:00Z");
		const older = makeAction(1, "2026-12-25T10:00:00Z");
		recentActions.set([newest, older]);

		const handler = createRecentActionsHandler(async () => {}, "newest-first");
		const items = get(handler.groupedActions).flatMap((g) => g.items.map((a) => a.id));
		expect(items).toEqual([2, 1]);
	});

	it("chat order reverses the store (newest at bottom)", () => {
		const newest = makeAction(2, "2026-12-26T10:00:00Z");
		const older = makeAction(1, "2026-12-25T10:00:00Z");
		recentActions.set([newest, older]);

		const handler = createRecentActionsHandler(async () => {});
		const items = get(handler.groupedActions).flatMap((g) => g.items.map((a) => a.id));
		expect(items).toEqual([1, 2]);
	});

	it("newest-first loads the next page when scrolled to the bottom", async () => {
		recentActions.set([makeAction(2, "2026-12-26T10:00:00Z")]);
		recentActionsTotalItems.set(2);
		const onLoadPage = vi.fn(async (page: number, append?: boolean) => {
			recentActions.update((a) => [...a, makeAction(1, "2026-12-25T10:00:00Z")]);
			recentActionsPage.set(page);
			return append;
		});

		const handler = createRecentActionsHandler(onLoadPage, "newest-first");
		const scroller = fakeScroller({ scrollTop: 950, scrollHeight: 1000, clientHeight: 100 });

		await handler.handleScroll(new Event("scroll"), scroller);

		expect(onLoadPage).toHaveBeenCalledWith(2, true);
		expect(get(recentActions).map((a) => a.id)).toEqual([2, 1]);
	});

	it("newest-first ignores scroll events near the top", async () => {
		recentActions.set([makeAction(2, "2026-12-26T10:00:00Z")]);
		recentActionsTotalItems.set(2);
		const onLoadPage = vi.fn(async () => {});

		const handler = createRecentActionsHandler(onLoadPage, "newest-first");
		const scroller = fakeScroller({ scrollTop: 0, scrollHeight: 1000, clientHeight: 100 });

		await handler.handleScroll(new Event("scroll"), scroller);

		expect(onLoadPage).not.toHaveBeenCalled();
	});

	it("chat order loads the next page near the top and anchors scroll position", async () => {
		recentActions.set([makeAction(2, "2026-12-26T10:00:00Z")]);
		recentActionsTotalItems.set(2);
		const scroller = fakeScroller({ scrollTop: 10, scrollHeight: 1000, clientHeight: 100 });
		const onLoadPage = vi.fn(async (page: number) => {
			recentActions.update((a) => [...a, makeAction(1, "2026-12-25T10:00:00Z")]);
			recentActionsPage.set(page);
			Object.defineProperty(scroller, "scrollHeight", { value: 1400, configurable: true });
		});

		const handler = createRecentActionsHandler(onLoadPage);
		await handler.handleScroll(new Event("scroll"), scroller);

		expect(onLoadPage).toHaveBeenCalledWith(2, true);
		expect(scroller.scrollTop).toBe(410);
	});
});
