import { Schema } from "effect";

import { api, output, required } from "../github/actions";

const branch = encodeURIComponent(required("DEFAULT_BRANCH"));
const runs = api(
	"/actions/workflows/performance.yml/runs?event=schedule&status=success&per_page=10&branch=" +
		branch,
	Schema.Struct({ workflow_runs: Schema.Array(Schema.Struct({ id: Schema.Finite })) }),
);
const current = Number(required("GITHUB_RUN_ID"));
const run = runs.workflow_runs.find((item) => item.id < current);
if (run) {
	const { artifacts } = api(
		"/actions/runs/" + run.id + "/artifacts?name=benchmark-report",
		Schema.Struct({ artifacts: Schema.Array(Schema.Struct({ expired: Schema.Boolean })) }),
	);
	if (artifacts.some((item) => !item.expired)) {
		output({ run: run.id });
	}
}
