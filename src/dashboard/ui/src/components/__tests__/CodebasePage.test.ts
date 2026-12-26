// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, unmount, tick } from "svelte";
import CodebasePage from "../CodebasePage.svelte";
import { currentRepo } from "../../lib/stores";

const { mockApi } = vi.hoisted(() => ({
	mockApi: {
		codebaseIndexStatus: vi.fn(),
		codebaseArchitecture: vi.fn()
	}
}));

vi.mock("../../lib/api", () => ({ api: mockApi }));
vi.mock("../../lib/Icon.svelte", () => ({ default: () => ({}) }));

async function flush() {
	for (let i = 0; i < 5; i++) {
		await tick();
		await Promise.resolve();
	}
}

describe("CodebasePage index-status states", () => {
	beforeEach(() => {
		currentRepo.set("repo-a");
		mockApi.codebaseIndexStatus.mockReset();
		mockApi.codebaseArchitecture.mockReset();
	});

	it("renders a retryable error state when the index-status request fails", async () => {
		mockApi.codebaseIndexStatus.mockRejectedValue(new Error("HTTP 500"));
		const target = document.createElement("div");
		const component = mount(CodebasePage, { target, props: { repo: "repo-a" } });
		await flush();

		const alert = target.querySelector('[role="alert"]');
		expect(alert).not.toBeNull();
		expect(alert?.textContent).toContain("Couldn't load codebase index");
		expect(target.textContent).not.toContain("No codebase index found");
		expect(target.querySelector(".sr-only")?.textContent).toContain("Failed to load codebase index");
		const retry = Array.from(target.querySelectorAll("button")).find((b) => b.textContent?.includes("Try again"));
		expect(retry).toBeDefined();

		// Retry re-requests and recovers to the genuine empty state.
		mockApi.codebaseIndexStatus.mockResolvedValue({ indexed: false });
		retry?.click();
		await flush();
		expect(target.querySelector('[role="alert"]')).toBeNull();
		expect(target.textContent).toContain("No codebase index found");

		unmount(component);
	});

	it("keeps the empty state for a genuine 200 with no index", async () => {
		mockApi.codebaseIndexStatus.mockResolvedValue({ indexed: false });
		const target = document.createElement("div");
		const component = mount(CodebasePage, { target, props: { repo: "repo-a" } });
		await flush();

		expect(target.querySelector('[role="alert"]')).toBeNull();
		expect(target.textContent).toContain("No codebase index found");
		expect(target.querySelector(".sr-only")?.textContent).toContain("No codebase index found");

		unmount(component);
	});
});
