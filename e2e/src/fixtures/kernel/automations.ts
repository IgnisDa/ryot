import type { ContractPayload } from "@ryot-io/contract/client";
import type { AutomationTrigger } from "@ryot-io/contract/modules/automations/lifecycle";
import type { SignalSchemaReference } from "@ryot-io/contract/modules/plugins/references";
import { notificationSubscriptionsRecipe } from "@ryot-io/ryotql-recipes/notification-subscriptions";
import { Effect } from "effect";

import type { HarnessTarget } from "~/support/harness-target";

import type { Client } from "./auth";
import { getApiClient } from "./contract-client";
import { pollUntil } from "./polling";
import { collectRyotQLRecipeItems } from "./ryotql";

type AutomationTriggerFilter = Omit<
	ContractPayload<"testSupport", "listAutomationTriggers">,
	"offset"
>;

const collectAutomationRecords = <Item, Error, Requirements>(
	fetch: (offset: number) => Effect.Effect<ReadonlyArray<Item>, Error, Requirements>,
) =>
	Effect.gen(function* () {
		const records: Item[] = [];
		let hasFullPage = true;
		while (hasFullPage) {
			const page = yield* fetch(records.length);
			records.push(...page);
			hasFullPage = page.length === 100;
		}
		return records;
	});

export const listNotificationSubscriptions = (client: Client) =>
	collectRyotQLRecipeItems(
		client,
		notificationSubscriptionsRecipe,
		{},
		"notificationSubscriptions",
	);

const listAutomationTriggers = (payload: AutomationTriggerFilter, target?: HarnessTarget) =>
	collectAutomationRecords((offset) =>
		getApiClient(target).adminCall((c) =>
			c.testSupport.listAutomationTriggers({ payload: { ...payload, offset } }),
		),
	);

type SignalTrigger = AutomationTrigger & { readonly payload: SignalPayload };
type SignalPayload = Extract<
	NonNullable<AutomationTrigger["payload"]>,
	{ readonly category: "signal" }
>;

type SignalTriggerFilter = Pick<SignalPayload, "actorUserId"> & {
	signalSchema: SignalSchemaReference;
} & Partial<Pick<SignalPayload, "subjectEntityId">>;

const isSignalTrigger = (trigger: AutomationTrigger): trigger is SignalTrigger =>
	trigger.payload?.category === "signal";

export const listSignalTriggers = (filter: SignalTriggerFilter, target?: HarnessTarget) =>
	listAutomationTriggers({ actorUserId: filter.actorUserId }, target).pipe(
		Effect.map((triggers) =>
			triggers.filter(
				(trigger): trigger is SignalTrigger =>
					isSignalTrigger(trigger) &&
					trigger.payload.signalSchemaSlug === filter.signalSchema.slug &&
					trigger.payload.signalSchemaPluginId ===
						(filter.signalSchema.owner.kind === "kernel"
							? null
							: filter.signalSchema.owner.pluginId) &&
					trigger.payload.actorUserId === filter.actorUserId &&
					(filter.subjectEntityId === undefined ||
						trigger.payload.subjectEntityId === filter.subjectEntityId),
			),
		),
	);

export const pollSignalTrigger = (filter: SignalTriggerFilter, target?: HarnessTarget) =>
	pollUntil(
		`signal trigger for '${filter.signalSchema.slug}'`,
		Effect.gen(function* () {
			const [trigger] = yield* listSignalTriggers(filter, target);
			return trigger ?? null;
		}),
	);
