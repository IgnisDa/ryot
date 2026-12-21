import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { AppConfig } from "#platform/config/service";
import { LocalStorageService } from "#platform/storage/local-storage";
import { S3Service } from "#platform/storage/s3";
import { makeRequiredConfigLayer } from "#testing/effect";

import { publicSystemConfig } from "./routes";

layer(makeRequiredConfigLayer({ SERVER_PRO_KEY: "test-key", FRONTEND_URL: "https://app.ryot.io" }))(
	(test) => {
		test.effect(
			"defaults to self-hosted even with the Cloud URL and a Pro entitlement",
			() =>
				Effect.gen(function* () {
					const config = publicSystemConfig("v11.4.0", yield* AppConfig.make, ["pro"], "local");
					expect(config.deployment).toBe("self-hosted");
				}),
			testTimeout,
		);
	},
);

for (const smtp of [false, true]) {
	for (const s3 of ["absent", "partial", "complete"] as const) {
		const configLayer = AppConfig.layer.pipe(
			Layer.provide(
				makeRequiredConfigLayer({
					...(smtp
						? {
								SERVER_SMTP_USER: "user",
								SERVER_SMTP_SERVER: "smtp.example",
								SERVER_SMTP_PASSWORD: "smtp-secret",
							}
						: {}),
					...(s3 !== "absent" ? { FILE_STORAGE_S3_URL: "https://s3.example" } : {}),
					...(s3 === "complete"
						? {
								FILE_STORAGE_S3_REGION: "us-east-1",
								FILE_STORAGE_S3_BUCKET_NAME: "bucket",
								FILE_STORAGE_S3_ACCESS_KEY_ID: "access",
								FILE_STORAGE_S3_SECRET_ACCESS_KEY: "s3-secret",
							}
						: {}),
				}),
			),
		);
		layer(
			ObjectStorageService.layer.pipe(
				Layer.provideMerge(Layer.mock(LocalStorageService)({})),
				Layer.provideMerge(S3Service.layer),
				Layer.provideMerge(configLayer),
			),
		)((test) => {
			test.effect(
				`reports public notification and storage settings with SMTP ${smtp} and S3 ${s3}`,
				() =>
					Effect.gen(function* () {
						const config = yield* AppConfig;
						const objectStorage = yield* ObjectStorageService;
						const publicConfig = publicSystemConfig(
							"v11.4.0",
							config,
							[],
							yield* objectStorage.permanentStorageProvider,
						);
						expect(publicConfig.notifications.smtpEnabled).toBe(smtp);
						expect(publicConfig.fileStorage.preferredPermanentUploadProvider).toBe(
							s3 === "complete" ? "s3" : "local",
						);
					}),
				testTimeout,
			);
		});
	}
}
