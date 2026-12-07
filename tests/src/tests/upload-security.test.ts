import { registerTestUser } from "src/utils";
import { beforeAll, describe, expect, it } from "vitest";

describe("Temporary upload endpoint security", () => {
	const url = process.env.API_BASE_URL as string;
	const uploadUrl = `${url}/backend/upload`;
	let apiKey: string;

	const buildFormData = (fileName = "export.csv") => {
		const formData = new FormData();
		formData.append("files[]", new Blob(["a,b\n1,2\n"]), fileName);
		return formData;
	};

	beforeAll(async () => {
		[apiKey] = await registerTestUser(url);
	});

	it("rejects uploads without a session", async () => {
		const response = await fetch(uploadUrl, {
			method: "POST",
			body: buildFormData(),
		});

		expect(response.status).toBe(401);
	});

	it("rejects uploads with an invalid session", async () => {
		const response = await fetch(uploadUrl, {
			method: "POST",
			body: buildFormData(),
			headers: { Authorization: "Bearer invalid-session" },
		});

		expect(response.status).toBe(401);
	});

	it("accepts uploads from an authenticated user", async () => {
		const response = await fetch(uploadUrl, {
			method: "POST",
			body: buildFormData(),
			headers: { Authorization: `Bearer ${apiKey}` },
		});
		const paths = (await response.json()) as string[];

		expect(response.status).toBe(200);
		expect(paths).toHaveLength(1);
		expect(paths[0]).toMatch(/\/ryot-uploads\/[^/]+-export\.csv$/);
	});

	it("strips directory components from uploaded file names", async () => {
		const response = await fetch(uploadUrl, {
			method: "POST",
			body: buildFormData("../config.json"),
			headers: { Authorization: `Bearer ${apiKey}` },
		});
		const paths = (await response.json()) as string[];

		expect(response.status).toBe(200);
		expect(paths[0]).toMatch(/\/ryot-uploads\/[^/]+-config\.json$/);
	});
});
