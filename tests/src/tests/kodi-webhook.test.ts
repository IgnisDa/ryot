import {
	CreateOrUpdateUserIntegrationDocument,
	IntegrationProvider,
	UserIntegrationsDocument,
	UserMetadataDetailsDocument,
} from "@ryot/generated/graphql/backend/graphql";
import {
	executeTestDatabaseSql,
	overlapIntegrationSaves,
} from "src/setup/security-database";
import { getGraphqlClient, registerTestUser } from "src/utils";
import { expect, it } from "vitest";

const setupKodi = async () => {
	const url = process.env.API_BASE_URL as string;
	const client = getGraphqlClient(url);
	const [apiKey] = await registerTestUser(url);
	const headers = { Authorization: `Bearer ${apiKey}` };

	const readIntegration = async () => {
		const { userIntegrations } = await client.request(
			UserIntegrationsDocument,
			{},
			headers,
		);
		expect(userIntegrations).toHaveLength(1);
		return userIntegrations[0];
	};
	const save = async (
		consumedOn: string | null | undefined,
		integrationId?: string,
		disableOnContinuousErrors = false,
	) => {
		await client.request(
			CreateOrUpdateUserIntegrationDocument,
			{
				input: {
					integrationId,
					name: "Android TV",
					minimumProgress: "2",
					maximumProgress: "95",
					extraSettings: { consumedOn, disableOnContinuousErrors },
					provider: integrationId ? undefined : IntegrationProvider.Kodi,
				},
			},
			headers,
		);
		const saved = await readIntegration();
		expect(saved).toMatchObject({
			name: "Android TV",
			provider: IntegrationProvider.Kodi,
		});
		return saved;
	};

	const integration = await save("  Cinema Player  ");
	expect(integration.extraSettings.consumedOn).toBe("Cinema Player");
	const saveWithoutLabel = () => save(undefined, integration.id, true);
	return {
		url,
		save,
		apiKey,
		client,
		headers,
		integration,
		readIntegration,
		saveWithoutLabel,
	};
};

it("overrides the Kodi provider for new history entries until cleared", async () => {
	const { url, save, client, headers, integration, readIntegration } =
		await setupKodi();
	executeTestDatabaseSql(`
		INSERT INTO metadata (id, lot, source, title, identifier, assets, movie_specifics)
		SELECT id, 'movie', 'tmdb', id, id,
			'{"s3_images":[],"s3_videos":[],"remote_images":[],"remote_videos":[]}'::jsonb,
			'{"runtime":90}'::jsonb
		FROM (VALUES ('kodi-override'), ('kodi-default')) AS movies(id)
	`);

	const history = async (metadataId: string) => {
		const result = await client.request(
			UserMetadataDetailsDocument,
			{ metadataId },
			headers,
		);
		return result.userMetadataDetails.response.history;
	};
	const watch = async (identifier: string, provider: string) => {
		const before = (await readIntegration()).triggerResult.length;
		const response = await fetch(`${url}/_i/${integration.id}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ identifier, lot: "movie", progress: 98 }),
		});
		expect(response.status).toBe(202);
		await expect
			.poll(async () => (await readIntegration()).triggerResult.length, {
				timeout: 10_000,
			})
			.toBe(before + 1);
		expect((await readIntegration()).triggerResult[0].error).toBeNull();
		const entries = await history(identifier);
		expect(entries).toMatchObject([
			{ progress: "100", providersConsumedOn: [provider] },
		]);
		return entries[0].id;
	};

	const original = await watch("kodi-override", "Cinema Player");
	await save("Living room", integration.id);
	expect(await watch("kodi-override", "Cinema Player")).toBe(original);
	const cleared = await save("   ", integration.id);
	expect(cleared.extraSettings.consumedOn).toBeNull();
	expect(await watch("kodi-override", "Cinema Player")).toBe(original);
	await watch("kodi-default", "Kodi");
});

it("preserves omitted labels and clears them on explicit requests", async () => {
	const { url, save, apiKey, integration, readIntegration, saveWithoutLabel } =
		await setupKodi();
	await saveWithoutLabel();
	expect((await readIntegration()).extraSettings).toEqual({
		consumedOn: "Cinema Player",
		disableOnContinuousErrors: true,
	});

	const cleared = await save(null, integration.id);
	expect(cleared.extraSettings.consumedOn).toBeNull();
	await save("Living room", integration.id);
	const action = `${url}/settings/integrations?intent=createOrUpdate`;
	const response = await fetch(action, {
		method: "POST",
		headers: { Origin: url, Cookie: `Auth=${apiKey}` },
		body: new URLSearchParams({
			name: "Android TV",
			minimumProgress: "2",
			maximumProgress: "95",
			integrationId: integration.id,
			"extraSettings.consumedOn": "",
		}),
	});
	expect(response.ok).toBe(true);
	expect((await readIntegration()).extraSettings.consumedOn).toBeNull();
});

it.each([
	"Living room",
	null,
])("preserves a concurrent change to %s when the label is omitted", async (consumedOn) => {
	const { save, integration, readIntegration, saveWithoutLabel } =
		await setupKodi();
	await overlapIntegrationSaves(
		integration.id,
		() => save(consumedOn, integration.id),
		saveWithoutLabel,
	);
	expect((await readIntegration()).extraSettings).toEqual({
		consumedOn,
		disableOnContinuousErrors: true,
	});
});
