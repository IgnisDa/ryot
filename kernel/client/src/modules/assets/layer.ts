import { Layer } from "effect";

import { ManagedAssetsService } from "#/modules/assets/managed-assets";
import { Uploads } from "#/modules/assets/uploads";

export const AssetsLive = Layer.merge(ManagedAssetsService.layer, Uploads.layer);
