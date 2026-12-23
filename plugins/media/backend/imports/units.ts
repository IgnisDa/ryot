import { catalogMessage } from "../../shared/messages.generated";

const eventUnits = new Map([
	["review", catalogMessage("activity.figure-reviews")],
	["backlog", catalogMessage("event-schema.backlog.name")],
	["dropped", catalogMessage("event-schema.dropped.name")],
	["on_hold", catalogMessage("event-schema.on-hold.name")],
	["complete", catalogMessage("event-schema.complete.name")],
	["progress", catalogMessage("event-schema.progress.name")],
	["list-state", catalogMessage("event-schema.list-state.name")],
]);

/** What a run report calls the events of a schema, which it counts apart from those of others. */
export const mediaEventUnit = (eventSchemaSlug: string) =>
	eventUnits.get(eventSchemaSlug) ?? catalogMessage("browse.field.activity");
