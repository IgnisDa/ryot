import {
	GetPresignedS3UrlDocument,
	PresignedPutS3UrlDocument,
} from "@ryot/generated/graphql/backend/graphql";
import { getGraphqlClient, registerTestUser } from "src/utils";
import { beforeAll, describe, expect, it } from "vitest";

describe("Presigned file download authorization", () => {
	const url = process.env.API_BASE_URL as string;
	const client = getGraphqlClient(url);
	const headers = (key: string) => ({ Authorization: `Bearer ${key}` });
	let ownerKey: string;
	let ownerId: string;
	let attackerKey: string;

	const uploadAsset = async () => {
		const { presignedPutS3Url } = await client.request(
			PresignedPutS3UrlDocument,
			{ prefix: "download-security" },
			headers(ownerKey),
		);
		const response = await fetch(presignedPutS3Url.uploadUrl, {
			method: "PUT",
			body: "Private file contents",
		});
		expect(response.ok).toBe(true);
		return presignedPutS3Url.key;
	};

	const requestDownload = (key: string, apiKey: string) =>
		client.request(GetPresignedS3UrlDocument, { key }, headers(apiKey));

	beforeAll(async () => {
		[ownerKey, ownerId] = await registerTestUser(url);
		[attackerKey] = await registerTestUser(url);
	});

	it("lets the uploader download their own file", async () => {
		const key = await uploadAsset();
		const { getPresignedS3Url } = await requestDownload(key, ownerKey);
		const response = await fetch(getPresignedS3Url);
		expect(response.ok).toBe(true);
		expect(await response.text()).toBe("Private file contents");
	});

	it("rejects downloads of another user's upload", async () => {
		const key = await uploadAsset();
		await expect(requestDownload(key, attackerKey)).rejects.toThrow(
			"You are not authorized to access this file",
		);
	});

	it.each([
		() => `exports/${ownerId}/export.json`,
		() => "some-other-app/secret.txt",
		() => `uploads/users/${ownerId}/../${ownerId}/file`,
		() => "uploads/users/",
	])("rejects keys outside the caller's uploads (case %#)", async (makeKey) => {
		await expect(requestDownload(makeKey(), attackerKey)).rejects.toThrow(
			"You are not authorized to access this file",
		);
	});

	it("keeps legacy uploads without a user namespace downloadable", async () => {
		const { getPresignedS3Url } = await requestDownload(
			"uploads/exercises/legacy-file",
			attackerKey,
		);
		expect(getPresignedS3Url).toContain("uploads/exercises/legacy-file");
	});
});
