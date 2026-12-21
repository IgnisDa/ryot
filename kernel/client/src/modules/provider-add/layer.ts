import { Layer } from "effect";

import { EntitiesApi } from "#/api/entities";
import { ProviderAddService } from "#/modules/provider-add/service";

export const ProviderAddLive = ProviderAddService.layer.pipe(Layer.provide(EntitiesApi.layer));
