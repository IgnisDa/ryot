import {
	CreateOrUpdateUserWorkoutDocument,
	SetLot,
	UserExerciseDetailsDocument,
	UserUnitSystem,
	UserWorkoutDetailsDocument,
	type UserWorkoutInput,
} from "@ryot/generated/graphql/backend/graphql";
import {
	getFirstExerciseId,
	getGraphqlClient,
	getUserWorkoutsList,
	registerTestUser,
} from "src/utils";
import { beforeAll, describe, expect, it } from "vitest";

describe("Workout creation and edits", () => {
	const url = process.env.API_BASE_URL as string;
	const client = getGraphqlClient(url);
	const headers = (key: string) => ({ Authorization: `Bearer ${key}` });
	let ownerKey: string;
	let otherKey: string;
	let exerciseId: string;

	beforeAll(async () => {
		[ownerKey] = await registerTestUser(url);
		[otherKey] = await registerTestUser(url);
		exerciseId = await getFirstExerciseId(url, ownerKey);
	});

	const saveWorkout = async (
		key: string,
		name: string,
		overrides: Partial<UserWorkoutInput> = {},
	) => {
		const input = {
			name,
			supersets: [],
			startTime: new Date().toISOString(),
			endTime: new Date(Date.now() + 3600000).toISOString(),
			exercises: [
				{
					notes: [],
					exerciseId,
					unitSystem: UserUnitSystem.Metric,
					sets: [
						{ lot: SetLot.Normal, statistic: { reps: "10", weight: "50" } },
					],
				},
			],
			...overrides,
		};
		const { createOrUpdateUserWorkout } = await client.request(
			CreateOrUpdateUserWorkoutDocument,
			{ input },
			headers(key),
		);
		return createOrUpdateUserWorkout;
	};

	const getOwnerWorkout = async (workoutId: string) => {
		const { userWorkoutDetails } = await client.request(
			UserWorkoutDetailsDocument,
			{ workoutId },
			headers(ownerKey),
		);
		return userWorkoutDetails.response.details;
	};

	const getExerciseDetails = async (key: string) => {
		const { userExerciseDetails } = await client.request(
			UserExerciseDetailsDocument,
			{ exerciseId },
			headers(key),
		);
		return userExerciseDetails;
	};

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

	it("rolls back the workout and exercise history when the replacement insert fails", async () => {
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

	it("lets the owner edit a workout under the same ID", async () => {
		const id = await saveWorkout(ownerKey, "Before");

		expect(await saveWorkout(ownerKey, "After", { updateWorkoutId: id })).toBe(
			id,
		);
		expect(await getOwnerWorkout(id)).toMatchObject({ id, name: "After" });
	});
});
