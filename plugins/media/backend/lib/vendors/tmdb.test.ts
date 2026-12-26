import { describe, expect, it } from "bun:test";

import { collectPeople } from "./tmdb";

describe("TMDB credits", () => {
	it("retains crew entries with missing jobs without a role and keeps every nonempty job", () => {
		expect(
			collectPeople(
				[],
				[
					{ id: 1, name: "Executive", department: "Production", job: "Executive Producer" },
					{ id: 2, name: "Grip", job: "Key Grip", department: "Crew" },
					{ id: 3, name: "No Job", department: "Camera" },
				],
			),
		).toEqual([
			{
				externalId: "1",
				name: "Executive",
				providerSlug: "person.tmdb",
				relationshipProperties: {
					creditKinds: ["crew"],
					departments: ["Production"],
					roles: ["Executive Producer"],
				},
			},
			{
				name: "Grip",
				externalId: "2",
				providerSlug: "person.tmdb",
				relationshipProperties: {
					roles: ["Key Grip"],
					creditKinds: ["crew"],
					departments: ["Crew"],
				},
			},
			{
				name: "No Job",
				externalId: "3",
				providerSlug: "person.tmdb",
				relationshipProperties: { roles: [], creditKinds: ["crew"], departments: ["Camera"] },
			},
		]);
	});

	it("classifies cast as actors instead of using a person's career department", () => {
		expect(
			collectPeople(
				[
					{
						id: 1,
						order: 0,
						character: "Hero",
						name: "Director Actor",
						known_for_department: "Directing",
					},
				],
				[{ id: 1, job: "Director", name: "Director Actor", department: "Directing" }],
			),
		).toEqual([
			{
				externalId: "1",
				name: "Director Actor",
				providerSlug: "person.tmdb",
				relationshipProperties: {
					order: 0,
					isGuest: false,
					character: "Hero",
					isUncredited: false,
					roles: ["Director"],
					roleCodes: ["actor"],
					creditKinds: ["cast", "crew"],
					departments: ["Acting", "Directing"],
				},
			},
		]);
	});

	it("merges duplicate cast, crew, and creator metadata without losing characters", () => {
		expect(
			collectPeople(
				[
					{
						id: 1,
						order: 8,
						name: "Actor",
						known_for_department: "Acting",
						character: "Hero (Uncredited)",
					},
					{ id: 1, order: 0, name: "Actor", character: "Villain", known_for_department: "Acting" },
				],
				[{ id: 1, name: "Actor", department: "Production", job: "Executive Producer" }],
				[{ id: 1, name: "Actor" }],
			),
		).toEqual([
			{
				name: "Actor",
				externalId: "1",
				providerSlug: "person.tmdb",
				relationshipProperties: {
					order: 0,
					isGuest: false,
					isUncredited: false,
					creditKinds: ["crew", "cast"],
					roles: ["Executive Producer"],
					roleCodes: ["creator", "actor"],
					departments: ["Acting", "Production"],
					character: "Hero (Uncredited) / Villain",
				},
			},
		]);
	});

	it("distinguishes confirmed guest and regular cast from an ambiguous aggregate credit", () => {
		const people = collectPeople(
			[
				{
					id: 1,
					order: 4,
					name: "Older Credit",
					total_episode_count: 12,
					known_for_department: "Acting",
					roles: [
						{ episode_count: 10, character: "Older Role" },
						{ episode_count: 2, character: "Guest Role" },
					],
				},
				{
					id: 2,
					order: 5,
					name: "Guest",
					total_episode_count: 2,
					known_for_department: "Acting",
					roles: [{ episode_count: 2, character: "Guest Star" }],
				},
				{
					id: 3,
					name: "Regular",
					total_episode_count: 1,
					known_for_department: "Acting",
					roles: [{ character: "Regular" }],
				},
			],
			[],
			[],
			{
				currentRegularCast: new Set(["3"]),
				guestStarAppearances: new Map([
					["1", 2],
					["2", 2],
					["3", 1],
				]),
			},
		);

		expect(
			people.map(({ externalId, relationshipProperties }) => [
				externalId,
				relationshipProperties["isGuest"],
			]),
		).toEqual([
			["1", undefined],
			["2", true],
			["3", false],
		]);
		expect(people[0]?.relationshipProperties["character"]).toBe("Older Role / Guest Role");
	});
});
