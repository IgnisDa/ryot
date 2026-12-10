import { usePageRefresh } from "@ryot-io/plugin-client-sdk/react";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";
import { useState } from "react";

export const usePageNow = () => {
	const [now, setNow] = useState(() => new Date());
	usePageRefresh(() =>
		DateTime.now.pipe(
			Effect.flatMap((currentTime) => Effect.sync(() => setNow(DateTime.toDate(currentTime)))),
		),
	);
	return now;
};
