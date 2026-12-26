import {
	ProcessAccessLinkDocument,
	RevokeAccessLinkDocument,
} from "@ryot/generated/graphql/backend/graphql";
import { createTestAccessLink } from "src/setup/security-database";
import { getGraphqlClient, registerTestUser } from "src/utils";
import { beforeAll, describe, expect, it } from "vitest";

describe("Temporary upload endpoint security", () => {
	const url = process.env.API_BASE_URL as string;
	const uploadUrl = `${url}/backend/upload`;
	const client = getGraphqlClient(url);
	let apiKey: string;
	let userId: string;

	const buildFormData = (fileName = "export.csv") => {
		const formData = new FormData();
		formData.append("files[]", new Blob(["a,b\n1,2\n"]), fileName);
		return formData;
	};

	const upload = (key: string) =>
		fetch(uploadUrl, {
			method: "POST",
			body: buildFormData(),
			headers: { Authorization: `Bearer ${key}` },
		});

	const sharedSession = async (allowEdits: boolean) => {
		const id = createTestAccessLink(userId, false, allowEdits);
		const { processAccessLink } = await client.request(
			ProcessAccessLinkDocument,
			{ input: { id } },
		);
		if (processAccessLink.__typename !== "ProcessAccessLinkResponse")
			throw new Error("Expected a shared session");
		return { id, key: processAccessLink.apiKey };
	};

	beforeAll(async () => {
		[apiKey, userId] = await registerTestUser(url);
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

	it("denies temporary uploads from a read-only link", async () => {
		const { key } = await sharedSession(false);
		expect((await upload(key)).status).toBe(403);
	});

	it("stops accepting uploads when an editable link is revoked", async () => {
		const { id, key } = await sharedSession(true);
		expect((await upload(key)).status).toBe(200);
		await client.request(
			RevokeAccessLinkDocument,
			{ accessLinkId: id },
			{ Authorization: `Bearer ${apiKey}` },
		);
		expect((await upload(key)).status).toBe(403);
	});

	it("accepts uploads from an authenticated user", async () => {
		const response = await upload(apiKey);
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
