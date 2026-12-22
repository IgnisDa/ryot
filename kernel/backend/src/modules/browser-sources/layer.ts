import { Layer } from "effect";

import { IntegrationsServiceLive } from "#modules/integrations/layer";
import { SandboxRepository } from "#modules/scripts/registry/repository";

import { BrowserSourcesService } from "./service";

export const BrowserSourcesServiceLive = BrowserSourcesService.layer.pipe(
	Layer.provide(Layer.merge(IntegrationsServiceLive, SandboxRepository.layer)),
);
