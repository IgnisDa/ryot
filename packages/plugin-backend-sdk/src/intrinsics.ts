import type { SandboxHostCapability } from "@ryot-io/contract/modules/scripts/wire";

import type * as Browser from "./browser";
import type * as Filesystem from "./filesystem";
import type * as Graphql from "./graphql";
import type * as Http from "./http";
import type * as Imports from "./imports";
import type * as Youtubei from "./youtubei";

type SandboxSdkIntrinsicMapping = {
	readonly [Module in keyof SandboxSdkIntrinsicSources]: Partial<
		Record<keyof SandboxSdkIntrinsicSources[Module], SandboxHostCapability>
	>;
};

type SandboxSdkIntrinsicSources = {
	readonly "@ryot-io/plugin-backend-sdk/http": typeof Http;
	readonly "@ryot-io/plugin-backend-sdk/graphql": typeof Graphql;
	readonly "@ryot-io/plugin-backend-sdk/imports": typeof Imports;
	readonly "@ryot-io/plugin-backend-sdk/browser": typeof Browser;
	readonly "@ryot-io/plugin-backend-sdk/youtubei": typeof Youtubei;
	readonly "@ryot-io/plugin-backend-sdk/filesystem": typeof Filesystem;
};

export const SANDBOX_SDK_INTRINSICS = {
	"@ryot-io/plugin-backend-sdk/http": { httpCallJson: "httpCall" },
	"@ryot-io/plugin-backend-sdk/graphql": { graphqlRequest: "httpCall" },
	"@ryot-io/plugin-backend-sdk/browser": { readBrowserDelivery: "artifact-read" },
	"@ryot-io/plugin-backend-sdk/youtubei": {
		createYoutubeMusicClient: "httpCall",
		createYoutubeHistoryClient: "httpCall",
	},
	"@ryot-io/plugin-backend-sdk/filesystem": {
		writeScratchChunks: "scratch",
		readArtifact: "artifact-read",
		readArtifactRange: "artifact-read",
		readNamedArtifact: "artifact-read",
	},
	"@ryot-io/plugin-backend-sdk/imports": {
		writeImportCapture: "scratch",
		readImportCapture: "artifact-read",
		importRecordReader: "artifact-read",
		mergeImportRecords: "artifact-read",
		readWebhookDelivery: "artifact-read",
	},
} as const satisfies SandboxSdkIntrinsicMapping;
