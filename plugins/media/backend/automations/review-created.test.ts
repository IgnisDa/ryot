import { expect } from "bun:test";

import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import {
	entityRecord,
	eventAutomationContext,
	hostSuccess,
	returnedChanges,
	ryotqlRows,
} from "../../tests/backend/automations/automation-test-utils";
import definition from "./review-created.sandbox";

const { manifest } = definition;

it.live(
	"emits a review signal using the inline event identity and current entity name",
	() =>
		Effect.gen(function* () {
			const result = yield* definition.run(
				yield* eventAutomationContext({
					id: "review-event-1",
					entitySchemaSlug: "book",
					eventSchemaSlug: "review",
					properties: { rating: 80 },
				}),
				defineSandboxTestHost(manifest, {
					executeRyotql: () =>
						hostSuccess(
							ryotqlRows("entities", [entityRecord({ name: "Dune", entitySchemaSlug: "book" })]),
						),
				}),
			);
			expect(returnedChanges(result).signals).toEqual([
				{
					schemaSlug: "review.created",
					discriminator: "review-event-1",
					properties: {
						entityName: "Dune",
						entityId: "entity-1",
						entitySchemaSlug: "book",
						reviewEventId: "review-event-1",
					},
				},
			]);
			expect(definition.trigger).toMatchObject({ causationSources: ["api"] });
		}),
	testTimeout,
);
