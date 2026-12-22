import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import { Deferred, Effect } from "effect";

import type { SlotPlan } from "./memory-plan";
import { SANDBOX_LARGEST_CALL_BYTES } from "./transient-memory";

export type HostCallPermit = {
	readonly release: () => void;
	/** Gives back everything above `bytes`, `evidence` of which stays held until the run ends. */
	readonly shrink: (bytes: number, evidence?: number) => void;
	/** Adds memory for a batch's settlement and its evidence, unless `patience` ends first. */
	readonly grow: (
		amount: Amount,
		patience: Effect.Effect<unknown>,
		restore: Restore,
	) => Effect.Effect<boolean>;
};

type Amount = { readonly bytes: number; readonly evidence: number };

type Account = { used: number; evidence: number; readonly capacity: number };

type Restore = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

type Waiter = Amount & {
	readonly shares: readonly Account[];
	readonly granted: Deferred.Deferred<void>;
};

const lanes = [
	"interactive",
	"requested",
	"background",
] as const satisfies readonly ExecutionLane[];

const account = (capacity: number): Account => ({ used: 0, capacity, evidence: 0 });

// Evidence stays until its run ends, and that run may first need another call. Every account
// therefore keeps room for the largest call beside its evidence, so calls always finish.
const fits = (held: Account, { bytes, evidence }: Amount) =>
	held.used + bytes <= held.capacity &&
	(evidence === 0 || held.evidence + evidence <= held.capacity - SANDBOX_LARGEST_CALL_BYTES);

/**
 * The memory every run's host calls share, granted by lane and then in order. One run, and all runs
 * nobody waits for together, hold at most a share of it: a request its share cannot fit yet is
 * passed over, and one that only waits for the whole is not.
 */
export const makeHostCallMemory = ({ shareBytes, capacityBytes }: SlotPlan["hostCalls"]) => {
	const total = account(capacityBytes);
	const unattended = account(shareBytes);
	const queues: Record<ExecutionLane, Waiter[]> = {
		requested: [],
		background: [],
		interactive: [],
	};

	const charge = (shares: readonly Account[], bytes: number, evidence: number) => {
		for (const held of [total, ...shares]) {
			held.used += bytes;
			held.evidence += evidence;
		}
	};

	const next = () => {
		for (const lane of lanes) {
			const index = queues[lane].findIndex((waiter) =>
				waiter.shares.every((share) => fits(share, waiter)),
			);
			const waiter = queues[lane][index];
			if (waiter !== undefined) {
				return fits(total, waiter) ? queues[lane].splice(index, 1)[0] : undefined;
			}
		}
		return undefined;
	};
	const grant = () => {
		for (let waiter = next(); waiter !== undefined; waiter = next()) {
			charge(waiter.shares, waiter.bytes, waiter.evidence);
			Deferred.doneUnsafe(waiter.granted, Effect.void);
		}
	};

	const open = (lane: ExecutionLane) => {
		const own = account(shareBytes);
		const shares = lane === "interactive" ? [own] : [own, unattended];
		const queue = queues[lane];

		const giveBack = (bytes: number, evidence: number) => {
			charge(shares, -bytes, -evidence);
			grant();
		};

		// Being granted decides the result, not which side of the race finished: memory granted as the
		// patience ran out still belongs to this caller, and dropping it would shrink the pool for good.
		// Runs uninterruptibly except for the wait, so the caller owns the memory as soon as it returns.
		const take = (amount: Amount, patience: Effect.Effect<unknown>, restore: Restore) =>
			Effect.gen(function* () {
				const waiter: Waiter = { ...amount, shares, granted: Deferred.makeUnsafe<void>() };
				queue.push(waiter);
				grant();
				const withdraw = () => {
					const index = queue.indexOf(waiter);
					if (index !== -1) {
						queue.splice(index, 1);
						grant();
					}
					return index !== -1;
				};
				if (queue.includes(waiter)) {
					yield* restore(Effect.raceFirst(Deferred.await(waiter.granted), patience)).pipe(
						Effect.onInterrupt(() =>
							Effect.sync(() => {
								if (!withdraw()) {
									giveBack(amount.bytes, amount.evidence);
								}
							}),
						),
					);
				}
				return !withdraw();
			});

		const permit = (initial: number): HostCallPermit => {
			let held: Amount = { evidence: 0, bytes: initial };
			const shrink = (bytes: number, evidence = 0) => {
				const kept = {
					bytes: Math.min(held.bytes, bytes),
					evidence: Math.min(held.evidence, evidence),
				};
				const freed = { bytes: held.bytes - kept.bytes, evidence: held.evidence - kept.evidence };
				held = kept;
				if (freed.bytes > 0 || freed.evidence > 0) {
					giveBack(freed.bytes, freed.evidence);
				}
			};
			return {
				shrink,
				release: () => shrink(0),
				grow: (amount, patience, restore) =>
					Effect.map(take(amount, patience, restore), (granted) => {
						if (granted) {
							held = {
								bytes: held.bytes + amount.bytes,
								evidence: held.evidence + amount.evidence,
							};
						}
						return granted;
					}),
			};
		};

		return {
			snapshot: () => ({
				used: own.used,
				capacity: own.capacity,
				waiting: queue.filter((waiter) => waiter.shares.includes(own)).length,
			}),
			acquire: (bytes: number, patience: Effect.Effect<unknown>, restore: Restore) =>
				Effect.map(take({ bytes, evidence: 0 }, patience, restore), (granted) =>
					granted ? permit(bytes) : undefined,
				),
		};
	};

	return { open };
};
