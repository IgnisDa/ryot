import { PLUGIN_PACKAGE_ID } from "./plugin-identity";

export const fitnessRoute = (path: string) => ({
	path,
	search: {},
	packageId: PLUGIN_PACKAGE_ID,
	kind: "plugin-route" as const,
});

export const workoutEditorResumeTarget = {
	search: "",
	path: "/workout-editor",
	packageId: PLUGIN_PACKAGE_ID,
	kind: "plugin-route" as const,
};
