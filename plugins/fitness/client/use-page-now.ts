import { usePageRefresh } from "@ryot-app/plugin-client-sdk/react";
import { DateTime, Effect } from "@ryot-app/plugin-kit/effect";
import { useState } from "react";

/** The current time, read again whenever the page refreshes. */
export const usePageNow = () => {
	const [now, setNow] = useState(() => new Date());
	usePageRefresh(() =>
		DateTime.now.pipe(
			Effect.flatMap((currentTime) => Effect.sync(() => setNow(DateTime.toDate(currentTime)))),
		),
	);
	return now;
};
