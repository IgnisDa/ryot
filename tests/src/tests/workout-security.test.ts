import {
	CreateCustomMetadataDocument,
	CreateOrUpdateUserWorkoutDocument,
	MediaLot,
	SetLot,
	UserExerciseDetailsDocument,
	UserExercisesListDocument,
	UserUnitSystem,
	UserWorkoutDetailsDocument,
	type UserWorkoutInput,
} from "@ryot/generated/graphql/backend/graphql";
import {
	orderedExerciseIds,
	overlapWorkoutSaves,
	recordTestViewing,
} from "src/setup/security-database";
import {
	getGraphqlClient,
	getUserWorkoutsList,
	registerTestUser,
} from "src/utils";
import { beforeAll, describe, expect, it } from "vitest";

describe("Workout creation and edits", () => {
	const url = process.env.API_BASE_URL as string;
	const client = getGraphqlClient(url);
	const headers = (key: string) => ({ Authorization: `Bearer ${key}` });
	let ownerId: string;
	let ownerKey: string;
	let otherId: string;
	let otherKey: string;
	let thirdId: string;
	let secondId: string;
	let exerciseId: string;

	beforeAll(async () => {
		[ownerKey, ownerId] = await registerTestUser(url);
		[otherKey, otherId] = await registerTestUser(url);
		const { userExercisesList } = await client.request(
			UserExercisesListDocument,
			{ input: { search: { query: "" } } },
			headers(ownerKey),
		);
		const ids = userExercisesList.response.items;
		expect(ids.length).toBeGreaterThanOrEqual(3);
		[exerciseId, secondId, thirdId] = orderedExerciseIds(ids.slice(0, 3));
	});

	const exercise = (exerciseId: string) => ({
		notes: [],
		exerciseId,
		unitSystem: UserUnitSystem.Metric,
		sets: [{ lot: SetLot.Normal, statistic: { reps: "10", weight: "50" } }],
	});

	const saveWorkout = async (
		key: string,
		name: string,
		overrides: Partial<UserWorkoutInput> = {},
	) => {
		const input = {
			name,
			supersets: [],
			exercises: [exercise(exerciseId)],
			startTime: new Date().toISOString(),
			endTime: new Date(Date.now() + 3600000).toISOString(),
			...overrides,
		};
		const { createOrUpdateUserWorkout } = await client.request(
			CreateOrUpdateUserWorkoutDocument,
			{ input },
			headers(key),
		);
		return createOrUpdateUserWorkout;
	};

	const getOwnerWorkout = async (workoutId: string, key = ownerKey) => {
		const { userWorkoutDetails } = await client.request(
			UserWorkoutDetailsDocument,
			{ workoutId },
			headers(key),
		);
		return userWorkoutDetails.response.details;
	};

	const getExerciseDetails = async (key: string, id = exerciseId) => {
		const { userExerciseDetails } = await client.request(
			UserExerciseDetailsDocument,
			{ exerciseId: id },
			headers(key),
		);
		return userExerciseDetails;
	};

	it("includes only the workout owner's media during the workout", async () => {
		const startTime = new Date(Date.now() - 60000).toISOString();
		const recordMedia = async (key: string, userId: string) => {
			const { createCustomMetadata } = await client.request(
				CreateCustomMetadataDocument,
				{
					input: {
						lot: MediaLot.Movie,
						title: "Workout movie",
						movieSpecifics: { runtime: 90 },
						assets: {
							s3Images: [],
							s3Videos: [],
							remoteImages: [],
							remoteVideos: [],
						},
					},
				},
				headers(key),
			);
			recordTestViewing(userId, createCustomMetadata.id);
			return createCustomMetadata.id;
		};
		const own = await recordMedia(ownerKey, ownerId);
		await recordMedia(otherKey, otherId);
		const workoutId = await saveWorkout(ownerKey, "Media", { startTime });
		const { userWorkoutDetails } = await client.request(
			UserWorkoutDetailsDocument,
			{ workoutId },
			headers(ownerKey),
		);
		expect(userWorkoutDetails.response.metadataConsumed).toEqual([own]);
	});

	it("rejects another user's edit and leaves the original workout with its owner", async () => {
		const id = await saveWorkout(ownerKey, "Original");

		await expect(
			saveWorkout(otherKey, "Replacement", { updateWorkoutId: id }),
		).rejects.toThrow("Workout does not exist for user");
		expect(await getOwnerWorkout(id)).toMatchObject({ id, name: "Original" });
		expect(await getUserWorkoutsList(url, otherKey)).toHaveLength(0);
		expect((await getExerciseDetails(otherKey)).history ?? []).toHaveLength(0);
	});

	it("returns the same error for a missing workout", async () => {
		await expect(
			saveWorkout(otherKey, "Edit", { updateWorkoutId: "wor_missing" }),
		).rejects.toThrow("Workout does not exist for user");
	});

	it.each([
		{ duration: 2_147_483_648 },
		{ duration: -2_147_483_649 },
		{ startTime: "1900-01-01T00:00:00Z", endTime: "2000-01-01T00:00:00Z" },
	])("rejects out-of-range workout durations %j", async (overrides) => {
		await expect(saveWorkout(ownerKey, "Invalid", overrides)).rejects.toThrow(
			"Workout duration is out of range",
		);
	});

	it("rolls back the workout and exercise history when the workout update fails", async () => {
		const id = await saveWorkout(ownerKey, "Original");
		const before = await getExerciseDetails(ownerKey);

		await expect(
			saveWorkout(ownerKey, "Replacement", {
				updateWorkoutId: id,
				templateId: "missing-template",
			}),
		).rejects.toThrow("template_to_workout_foreign_key");

		expect(await getOwnerWorkout(id)).toMatchObject({ id, name: "Original" });
		expect(await getExerciseDetails(ownerKey)).toEqual(before);
	});

	it("keeps the workout ID, duration and links from later workouts on edit", async () => {
		const id = await saveWorkout(ownerKey, "Before", { duration: 1200 });
		const repeat = await saveWorkout(ownerKey, "Repeat", { repeatedFrom: id });

		expect(await saveWorkout(ownerKey, "After", { updateWorkoutId: id })).toBe(
			id,
		);
		expect(await getOwnerWorkout(id)).toMatchObject({
			id,
			name: "After",
			duration: 1200,
		});
		expect((await getOwnerWorkout(repeat)).repeatedFrom).toBe(id);
	});

	it("lets a waiting owner edit update the same workout after the first edit commits", async () => {
		const id = await saveWorkout(ownerKey, "Original");
		const edit = (name: string) =>
			saveWorkout(ownerKey, name, { updateWorkoutId: id });
		const saved = await overlapWorkoutSaves(
			ownerId,
			exerciseId,
			() => edit("First"),
			() => edit("Second"),
		);
		expect(saved).toEqual([id, id]);
		expect(await getOwnerWorkout(id)).toMatchObject({ id, name: "Second" });
	});

	it("saves a repeat while an edit of the original waits on a shared exercise", async () => {
		const [key, userId] = await registerTestUser(url);
		const exercises = [exerciseId, secondId].map(exercise);
		const id = await saveWorkout(key, "Original", { exercises });

		const [repeatId, editedId] = await overlapWorkoutSaves(
			userId,
			secondId,
			() => saveWorkout(key, "Repeat", { exercises, repeatedFrom: id }),
			() => saveWorkout(key, "Edited", { updateWorkoutId: id }),
			exerciseId,
		);

		expect(editedId).toBe(id);
		expect((await getOwnerWorkout(id, key)).name).toBe("Edited");
		expect((await getOwnerWorkout(repeatId, key)).repeatedFrom).toBe(id);
	});

	it("preserves exercise order and history when concurrent saves use opposite orders", async () => {
		const reverse = [thirdId, secondId];
		const forward = [secondId, thirdId, secondId];
		const saveForward = () =>
			saveWorkout(ownerKey, "Forward", { exercises: forward.map(exercise) });
		const saveReverse = () =>
			saveWorkout(ownerKey, "Reverse", { exercises: reverse.map(exercise) });
		const initial = await Promise.all([saveForward(), saveReverse()]);
		const [reverseId, forwardId] = await overlapWorkoutSaves(
			ownerId,
			thirdId,
			saveReverse,
			saveForward,
			secondId,
		);
		const third = await getExerciseDetails(ownerKey, thirdId);
		const second = await getExerciseDetails(ownerKey, secondId);
		expect(second.history).toHaveLength(6);
		expect(third.history).toHaveLength(4);
		const checkOrder = async (workoutId: string, order: string[]) => {
			const workout = await getOwnerWorkout(workoutId);
			expect(workout.information.exercises.map((ex) => ex.id)).toEqual(order);
			for (const [idx, id] of order.entries()) {
				const { history } = id === secondId ? second : third;
				expect(history).toContainEqual(
					expect.objectContaining({ idx, workoutId }),
				);
			}
		};
		await checkOrder(initial[0], forward);
		await checkOrder(initial[1], reverse);
		await checkOrder(forwardId, forward);
		await checkOrder(reverseId, reverse);
	});
});
