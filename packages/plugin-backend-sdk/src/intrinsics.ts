import type { SandboxHostCapability } from "@ryot-app/contract/modules/scripts/wire";

import type * as Filesystem from "./filesystem";
import type * as Http from "./http";
import type * as Imports from "./imports";
import type * as Youtubei from "./youtubei";

type SandboxSdkIntrinsicMapping = {
	readonly [Module in keyof SandboxSdkIntrinsicSources]: Partial<
		Record<keyof SandboxSdkIntrinsicSources[Module], SandboxHostCapability>
	>;
};

type SandboxSdkIntrinsicSources = {
	readonly "@ryot-app/plugin-backend-sdk/http": typeof Http;
	readonly "@ryot-app/plugin-backend-sdk/imports": typeof Imports;
	readonly "@ryot-app/plugin-backend-sdk/youtubei": typeof Youtubei;
	readonly "@ryot-app/plugin-backend-sdk/filesystem": typeof Filesystem;
};

export const SANDBOX_SDK_INTRINSICS = {
	"@ryot-app/plugin-backend-sdk/http": { httpCallJson: "httpCall" },
	"@ryot-app/plugin-backend-sdk/youtubei": {
		createYoutubeMusicClient: "httpCall",
		createYoutubeHistoryClient: "httpCall",
	},
	"@ryot-app/plugin-backend-sdk/filesystem": {
		writeScratchChunks: "scratch",
		readArtifact: "artifact-read",
		readArtifactRange: "artifact-read",
		readNamedArtifact: "artifact-read",
	},
	"@ryot-app/plugin-backend-sdk/imports": {
		writeImportCapture: "scratch",
		readImportCapture: "artifact-read",
		importRecordReader: "artifact-read",
		mergeImportRecords: "artifact-read",
	},
} as const satisfies SandboxSdkIntrinsicMapping;
