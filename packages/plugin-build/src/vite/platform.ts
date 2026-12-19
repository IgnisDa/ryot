import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { Layer } from "effect";

import { TypeScriptSession } from "../typescript/session";
import { ViteBuildService } from "./vite";

const platformLayer = (session: Layer.Layer<TypeScriptSession>) =>
	Layer.mergeAll(BunPath.layer, BunFileSystem.layer, ViteBuildService.layer, session);

export const compilerPlatformLayer = platformLayer(TypeScriptSession.layer);

export const compilerEnvironmentLayer = platformLayer(TypeScriptSession.environmentLayer);
