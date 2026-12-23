import { expect } from "bun:test";

import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { migrateLegacyIntegrations } from "./integration-mapping";
import { insertUsers, legacyDatabaseLayer } from "./legacy-database.test-support";
import { withReservedConnection } from "./shared";

layer(legacyDatabaseLayer("legacy_integrations"))((test) => {
	test.effect("isolates invalid addresses from working and removed integrations on restart", () =>
		withReservedConnection((connection) =>
			Effect.gen(function* () {
				yield* insertUsers(connection, ["reader"]);
				yield* connection.executeRaw(
					`DO $$ BEGIN
					INSERT INTO "plugin_installation" (id,user_id,plugin_id) VALUES ('local','reader','media');
					CREATE TABLE "old_integration" (
						id text PRIMARY KEY, user_id text DEFAULT 'reader', lot text DEFAULT 'yank',
						provider text DEFAULT 'komga', name text, provider_specifics jsonb,
						sync_to_owned_collection boolean, is_disabled boolean, minimum_progress int,
						maximum_progress int, extra_settings jsonb, created_on timestamptz DEFAULT now(),
						last_finished_at timestamptz
					);
					INSERT INTO "old_integration" (id,provider,provider_specifics,is_disabled) VALUES
						('valid','komga','{"komga_base_url":"https://example.org","komga_api_key":"key"}',false),
						('invalid','komga','{"komga_base_url":"private","komga_api_key":"key"}',false),
						('missing','komga','{"komga_api_key":"key"}',true),
						('removed','generic_json','{}',false),
						('replaced','ryot_browser_extension','{}',false),
						('youtube','youtube_music','{"youtube_music_timezone":"Asia/Kolkata","youtube_music_auth_cookie":"cookie"}',false);
					END $$;`,
					[],
				);
				const migrate = migrateLegacyIntegrations(connection, {
					providerSlugs: ["komga", "youtube"],
					invalidUrls: new Set(["invalid", "missing"]),
					installations: [{ userId: "reader", installationId: "local" }],
				});
				yield* migrate;
				yield* migrate;
				expect(
					yield* connection.execute(
						'SELECT id, provider FROM "integration" ORDER BY id',
						[],
						undefined,
					),
				).toEqual([
					{ id: "valid", provider: "komga" },
					{ id: "youtube", provider: "youtube" },
				]);
				expect(
					yield* connection.execute(
						`SELECT provider_specifics AS settings FROM "integration" WHERE id = 'youtube'`,
						[],
						undefined,
					),
				).toEqual([
					{
						settings: {
							kind: "youtube",
							syncMusic: true,
							syncVideos: true,
							countShorts: true,
							authCookie: "cookie",
							timezone: "Asia/Kolkata",
						},
					},
				]);
				expect(
					yield* connection.execute(
						`SELECT source_id, status, reason FROM "upgrade_outcome" WHERE user_id='reader' ORDER BY source_id`,
						[],
						undefined,
					),
				).toEqual([
					{ status: "omitted", source_id: "invalid", reason: "invalid-url" },
					{ status: "omitted", source_id: "missing", reason: "invalid-url" },
					{ status: "omitted", source_id: "removed", reason: "unsupported" },
					{ status: "omitted", source_id: "replaced", reason: "unsupported" },
					{ reason: null, source_id: "valid", status: "transferred" },
					{ reason: null, source_id: "youtube", status: "transferred" },
				]);
				expect(
					yield* connection.execute(
						`SELECT DISTINCT detail->>'key' AS id FROM "migration_report_detail" d JOIN "migration_report" r ON d.report_seq=r.seq WHERE r.code='integration-invalid-url' ORDER BY id`,
						[],
						undefined,
					),
				).toEqual([{ id: "invalid" }, { id: "missing" }]);
			}),
		),
	);
});
