import compression from "compression";
import express from "express";
import morgan from "morgan";
import type { ServerBuild } from "react-router";

import type { startWebsite } from "./app/entry.server";

process.env.NODE_ENV ??= "production";

const buildPath = "./build/server/index.js";
const { createRequestHandler } = await import("@react-router/express");
const build: unknown = await import(buildPath);

const isServerBuild = (value: unknown): value is ServerBuild =>
	typeof value === "object" &&
	value !== null &&
	"routes" in value &&
	"assetsBuildDirectory" in value;

if (!isServerBuild(build)) {
	throw new Error(`${buildPath} is not a React Router server build`);
}

const hasStartup = (
	entry: ServerBuild["entry"]["module"],
): entry is ServerBuild["entry"]["module"] & { startWebsite: typeof startWebsite } =>
	"startWebsite" in entry && typeof entry.startWebsite === "function";
if (!hasStartup(build.entry.module)) {
	throw new Error("Missing website startup");
}
await build.entry.module.startWebsite();
const app = express();

app.disable("x-powered-by");
app.set("trust proxy", process.env.TRUSTED_PROXIES ?? "loopback, linklocal, uniquelocal");
app.use(compression());
app.use(
	`${build.publicPath}assets`,
	express.static(`${build.assetsBuildDirectory}/assets`, { maxAge: "1y", immutable: true }),
);
app.use(build.publicPath, express.static(build.assetsBuildDirectory));
app.use(express.static("public", { maxAge: "1h" }));
app.use(morgan("tiny"));
app.all("/{*splat}", createRequestHandler({ build, mode: process.env.NODE_ENV }));

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";
const server = app.listen(port, host, () => {
	console.log(`[website] Listening on ${host}:${port}`);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
	process.once(signal, () => server.close());
}
