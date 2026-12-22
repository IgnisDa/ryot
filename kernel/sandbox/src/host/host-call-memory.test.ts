import { expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";
import { Effect, Fiber } from "effect";

import { MiB } from "../protocol/limits";
import { makeHostCallMemory } from "./host-call-memory";
import { SANDBOX_LARGEST_CALL_BYTES } from "./transient-memory";

const largest = SANDBOX_LARGEST_CALL_BYTES;
const shareBytes = 2 * largest;
const makeMemory = () => makeHostCallMemory({ shareBytes, capacityBytes: 3 * largest });

type Member = ReturnType<ReturnType<typeof makeMemory>["open"]>;

const acquire = (member: Member, bytes: number) =>
	Effect.uninterruptibleMask((restore) => member.acquire(bytes, Effect.never, restore)).pipe(
		Effect.flatMap(Effect.fromNullishOr),
		Effect.orDie,
	);
const attempt = (member: Member, bytes: number, evidence: number) =>
	Effect.flatMap(acquire(member, MiB), (permit) =>
		Effect.uninterruptibleMask((restore) =>
			permit.grow({ bytes, evidence }, Effect.void, restore),
		).pipe(Effect.map((granted) => ({ permit, granted }))),
	);

it.effect("runs nobody waits for leave a person's call its room, however many they are", () =>
	Effect.scoped(
		Effect.gen(function* () {
			const memory = makeMemory();
			const [first, second] = [memory.open("background"), memory.open("requested")];
			const person = memory.open("interactive");
			const held = yield* acquire(first, largest);
			yield* acquire(second, largest);
			const waiting = yield* acquire(second, MiB).pipe(
				Effect.forkScoped({ startImmediately: true }),
			);
			expect(second.snapshot().waiting).toBe(1);

			const call = yield* acquire(person, largest);
			const queued = yield* acquire(person, MiB).pipe(
				Effect.forkScoped({ startImmediately: true }),
			);
			expect(person.snapshot()).toMatchObject({ waiting: 1, used: largest });
			held.shrink(largest - MiB);
			yield* Fiber.join(queued);
			expect(second.snapshot().waiting).toBe(1);
			call.release();
			held.release();
			yield* Fiber.join(waiting);
		}),
	),
);

it.effect("refuses evidence that would leave its runs no room to finish a call", () =>
	Effect.gen(function* () {
		const memory = makeMemory();
		const [first, second] = [memory.open("background"), memory.open("background")];
		const kept = yield* attempt(first, largest - MiB, largest - MiB);
		expect(kept.granted).toBe(true);
		kept.permit.shrink(largest - MiB, largest - MiB);
		const refused = yield* attempt(second, 2 * MiB, 2 * MiB);
		expect(refused.granted).toBe(false);
		refused.permit.release();

		const call = yield* acquire(second, largest);
		call.release();
		kept.permit.release();
		expect((yield* attempt(second, 2 * MiB, 2 * MiB)).granted).toBe(true);
	}),
);
