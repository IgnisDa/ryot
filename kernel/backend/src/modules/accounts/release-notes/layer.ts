import { Layer } from "effect";

import { AuthServiceLive } from "#modules/accounts/auth/layer";

import { ReleaseNotesCatalog } from "./catalog";
import { ReleaseNotesService } from "./service";

export const ReleaseNotesServiceLive = ReleaseNotesService.layer.pipe(
	Layer.provide(Layer.merge(AuthServiceLive, ReleaseNotesCatalog.layer)),
);
