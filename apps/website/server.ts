import { TTLCache } from "@isaacs/ttlcache";
import compression from "compression";
import { Effect } from "effect";
import express, { json, static as serveStatic } from "express";
import morgan from "morgan";
import type { ServerBuild } from "react-router";

import type { startWebsite, submitReport } from "./app/entry.server";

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
): entry is ServerBuild["entry"]["module"] & {
	submitReport: typeof submitReport;
	startWebsite: typeof startWebsite;
} =>
	"submitReport" in entry &&
	typeof entry.submitReport === "function" &&
	"startWebsite" in entry &&
	typeof entry.startWebsite === "function";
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
	serveStatic(`${build.assetsBuildDirectory}/assets`, { maxAge: "1y", immutable: true }),
);
app.use(build.publicPath, serveStatic(build.assetsBuildDirectory));
app.use(serveStatic("public", { maxAge: "1h" }));
const receive = build.entry.module.submitReport;
const reports = new TTLCache<string, number>({ max: 10000, ttl: 60_000 });
const reportPath = "/api/ryo-reports";
app.use(reportPath, (_req, res, next) => {
	res.set({
		"Cache-Control": "no-store",
		"Access-Control-Allow-Origin": "*",
		"Access-Control-Allow-Methods": "POST",
		"Access-Control-Allow-Headers": "Content-Type",
	});
	next();
});
app.options(reportPath, (_req, res) => {
	res.sendStatus(204);
});
app.post(
	reportPath,
	(req: express.Request, res: express.Response, next: express.NextFunction) => {
		const key = req.ip ?? "unknown";
		const count = reports.get(key) ?? 0;
		if (count >= 5) {
			res.sendStatus(429);
			return;
		}
		reports.set(key, count + 1);
		next();
	},
	json({ limit: "20kb", inflate: false }),
	(req: express.Request, res: express.Response) => {
		Effect.runFork(
			receive(req.body).pipe(
				Effect.matchCause({
					onFailure: () => res.sendStatus(503),
					onSuccess: (status) => res.sendStatus(status),
				}),
			),
		);
	},
	(_error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
		res.sendStatus(400);
	},
);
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
