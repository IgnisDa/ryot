import { describe, expect, it } from "bun:test";

import { createWorkflowJobId, resolveWorkflowJob } from "./job-id";

const resolve = (jobId: string, userId = "user_1") => resolveWorkflowJob("secret", userId, jobId);

describe("workflow job ids", () => {
	it("returns null when the execution id is changed", () => {
		const jobId = createWorkflowJobId("secret", { itemCount: 3, executionId: "run_123" }, "user_1");

		expect(resolve(jobId.replace("run_123", "run_124"))).toBeNull();
	});
});
