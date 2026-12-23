import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, FileSystem } from "effect";
import { SecureRandom } from "effect/crypto";

const configure = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const file = "apps/server/.env";
	if (yield* fs.exists(file)) {
		yield* Effect.logInfo(`Keeping existing ${file}.`);
		return;
	}
	const token = yield* (yield* SecureRandom.SecureRandom).uuidV4();
	yield* fs.writeFileString(
		file,
		`FILE_STORAGE_S3_BUCKET_NAME=ryot
FRONTEND_URL=http://localhost:3005
FILE_STORAGE_S3_URL=http://localhost:9000
FILE_STORAGE_S3_ACCESS_KEY_ID=rustfsadmin
FILE_STORAGE_S3_SECRET_ACCESS_KEY=rustfsadmin
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
SERVER_ADMIN_ACCESS_TOKEN=${token}
`,
		{ flag: "wx", mode: 0o600 },
	);
	yield* Effect.logInfo(`Created ${file}.`);
});
BunRuntime.runMain(
	configure.pipe(Effect.provide([BunServices.layer, SecureRandom.layerWebCrypto])),
);
