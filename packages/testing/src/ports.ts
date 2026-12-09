import { tmpdir } from "node:os";

import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { Effect, FileSystem, Layer, Path } from "effect";
import getPort from "get-port";

const isRunning = (pid: number) =>
	Effect.try({ catch: () => false, try: () => process.kill(pid, 0) }).pipe(
		Effect.orElseSucceed(() => false),
	);

const reserve = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const reservations = path.join(tmpdir(), "ryot-test-ports");
	yield* fs.makeDirectory(reservations, { recursive: true });
	const port = yield* Effect.promise(() => getPort());
	const lock = path.join(reservations, String(port));
	yield* fs.writeFileString(lock, String(process.pid), { flag: "wx" }).pipe(
		Effect.tapError(() =>
			Effect.gen(function* () {
				const owner = Number(yield* fs.readFileString(lock));
				if (owner > 0 && !(yield* isRunning(owner))) {
					yield* fs.remove(lock);
				}
			}).pipe(Effect.ignore),
		),
	);
	return port;
}).pipe(Effect.retry({ times: 20 }), Effect.orDie);

export const reserveTestPort = Effect.scoped(
	Layer.build(Layer.merge(BunFileSystem.layer, BunPath.layer)).pipe(
		Effect.flatMap((context) => Effect.provide(reserve, context)),
	),
);
