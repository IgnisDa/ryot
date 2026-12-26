import { classifyTraktExportName } from "./trakt-files";
import { youtubeTakeoutFile } from "./youtube-files";

type ImportArchive = {
	/** The setting that holds the uploaded ZIP. */
	readonly uploadKey: string;
	/** Files an export is unusable without. */
	readonly required?: readonly string[];
	readonly includes: (fileName: string) => boolean;
};

export const archiveFileName = (path: string) => path.split(/[\\/]/).pop() ?? "";

const netflixFiles = ["MyList.csv", "Ratings.csv", "ViewingActivity.csv"];

const archives: Readonly<Record<string, ImportArchive>> = {
	youtube: {
		uploadKey: "uploadToken",
		includes: (fileName) => youtubeTakeoutFile(fileName) !== null,
	},
	netflix: {
		required: netflixFiles,
		uploadKey: "uploadToken",
		includes: (fileName) => netflixFiles.includes(fileName),
	},
	"trakt-export": {
		uploadKey: "exportUploadToken",
		includes: (fileName) => classifyTraktExportName(fileName) !== undefined,
	},
	spotify: {
		uploadKey: "uploadToken",
		includes: (fileName) => /^Streaming_History_(Audio|Video)_[^/]*\.json$/.test(fileName),
	},
};

/** How a source reads the files of an uploaded ZIP, or undefined when it takes no ZIP. */
export const importArchive = (source: string) => archives[source];
