// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { mount, unmount } from "svelte";
import GlobalCommandCenter from "../GlobalCommandCenter.svelte";
import { globalDashboardStats, globalTaskTimeStats, currentRepo } from "../../lib/stores";

describe("GlobalCommandCenter throughput scope", () => {
	it("labels the throughput panel and each card as global", () => {
		currentRepo.set("repo-a");
		globalTaskTimeStats.set({
			daily: { completed: 5, added: 2, tokens: 10, avgDuration: 1, history: [] },
			weekly: { completed: 283, added: 20, tokens: 2000, avgDuration: 2, history: [] },
			monthly: { completed: 300, added: 40, tokens: 4000, avgDuration: 3, history: [] },
			overall: { completed: 500, added: 60, tokens: 5000, avgDuration: 4, history: [] }
		});
		globalDashboardStats.set(null);

		const target = document.createElement("div");
		const component = mount(GlobalCommandCenter, { target });

		const subheading = Array.from(target.querySelectorAll(".subheading")).find((el) =>
			el.textContent?.includes("Throughput")
		);
		expect(subheading?.textContent).toContain("Global · all workspaces");

		const scopes = Array.from(target.querySelectorAll(".mini-scope")).map((el) => el.textContent?.trim());
		expect(scopes).toEqual(["Global", "Global", "Global", "Global"]);
		expect(target.textContent).toContain("5");
		expect(target.textContent).toContain("283");

		unmount(component);
	});
});
