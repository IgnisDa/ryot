import { catalogMessage } from "../../shared/messages.generated";

/** What a run report calls each kind of record a fitness import counts. */
export const fitnessImportUnits = {
	"workout-sets": catalogMessage("property.sets"),
	exercises: catalogMessage("property.exercises"),
	workouts: catalogMessage("client.workouts.title"),
	measurements: catalogMessage("client.measurements.title"),
};
