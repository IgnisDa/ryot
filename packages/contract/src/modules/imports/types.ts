export type ImportRunSource = string;

export type ImportRunFailureStage =
	| "event_policy"
	| "source_fetch"
	| "database_commit"
	| "provider_details"
	| "provider_resolution"
	| "input_transformation";
