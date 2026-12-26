import {
	CreateAccessLinkDocument,
	GenerateAuthTokenDocument,
	ProcessAccessLinkDocument,
	RevokeAccessLinkDocument,
	UserAccessLinksDocument,
	UserCollectionsListDocument,
	UserIntegrationsDocument,
	UserNotificationPlatformsDocument,
} from "@ryot/generated/graphql/backend/graphql";
import { registerPasswordUser } from "src/setup/authentication-fixtures";
import { createTestAccessLink } from "src/setup/security-database";
import { getGraphqlClient } from "src/utils";
import { describe, expect, it } from "vitest";

describe("Private account settings", () => {
	const client = getGraphqlClient(process.env.API_BASE_URL as string);
	const headers = (key: string) => ({ Authorization: `Bearer ${key}` });

	it("keeps private settings available after direct sign-in", async () => {
		const user = await registerPasswordUser(client);
		const auth = headers(user.apiKey);
		const id = createTestAccessLink(user.userId);
		const { userAccessLinks } = await client.request(
			UserAccessLinksDocument,
			{},
			auth,
		);
		expect(userAccessLinks.map((link) => link.id)).toContain(id);
		await expect(
			client.request(UserIntegrationsDocument, {}, auth),
		).resolves.toHaveProperty("userIntegrations");
		await expect(
			client.request(UserNotificationPlatformsDocument, {}, auth),
		).resolves.toHaveProperty("userNotificationPlatforms");
		await expect(
			client.request(GenerateAuthTokenDocument, {}, auth),
		).resolves.toHaveProperty("generateAuthToken");
	});

	it.each([
		{ name: "public profile", isPublic: true, allowEdits: false },
		{ name: "read-only link", isPublic: false, allowEdits: false },
		{ name: "editable link", isPublic: false, allowEdits: true },
	])("allows browsing but denies private settings for a $name", async ({
		isPublic,
		allowEdits,
	}) => {
		const user = await registerPasswordUser(client);
		const id = createTestAccessLink(user.userId, isPublic, allowEdits);
		const input = isPublic ? { username: user.username } : { id };
		const { processAccessLink } = await client.request(
			ProcessAccessLinkDocument,
			{ input },
		);
		if (processAccessLink.__typename !== "ProcessAccessLinkResponse")
			throw new Error("Expected a shared session");
		const auth = headers(processAccessLink.apiKey);
		await expect(
			client.request(UserCollectionsListDocument, {}, auth),
		).resolves.toHaveProperty("userCollectionsList");
		await expect(
			client.request(UserIntegrationsDocument, {}, auth),
		).rejects.toThrow("Direct account sign-in required");
		await expect(
			client.request(UserNotificationPlatformsDocument, {}, auth),
		).rejects.toThrow("Direct account sign-in required");
		await expect(
			client.request(UserAccessLinksDocument, {}, auth),
		).rejects.toThrow("Direct account sign-in required");
		const mutationError = allowEdits
			? "Direct account sign-in required"
			: "NO_USER_ID";
		await expect(
			client.request(
				CreateAccessLinkDocument,
				{ input: { name: "Shared collection" } },
				auth,
			),
		).rejects.toThrow(mutationError);
		await expect(
			client.request(RevokeAccessLinkDocument, { accessLinkId: id }, auth),
		).rejects.toThrow(mutationError);
		await expect(
			client.request(GenerateAuthTokenDocument, {}, auth),
		).rejects.toThrow(mutationError);
	});
});
