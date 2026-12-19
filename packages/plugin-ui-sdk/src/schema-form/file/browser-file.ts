import { chooseBrowserFile } from "../../file-button";
import {
	DEFAULT_UPLOAD_CONTENT_TYPE,
	fileAcceptAttribute,
	type SchemaFileCandidate,
	type SchemaFilePicker,
	type SchemaFilePickOutcome,
} from "./upload";

const CANCELED = { kind: "canceled" } as const;

export const browserFileCandidate = (file: File): SchemaFileCandidate => ({
	source: file,
	name: file.name,
	size: file.size,
	contentType: file.type === "" ? DEFAULT_UPLOAD_CONTENT_TYPE : file.type,
});

const pickBrowserFile = (accept: string): Promise<SchemaFilePickOutcome> =>
	// oxlint-disable-next-line effecttsgo/new-promise -- The browser file input reports selection and cancellation only through DOM events.
	new Promise((resolve) => {
		chooseBrowserFile(accept, (file) =>
			resolve(file === null ? CANCELED : { kind: "picked", file: browserFileCandidate(file) }),
		);
	});

export const pickBrowserUploadFile: SchemaFilePicker = (options) =>
	pickBrowserFile(fileAcceptAttribute(options.allowedFileExtensions));

export const pickBrowserMediaFile = () => pickBrowserFile("image/*,video/*");
