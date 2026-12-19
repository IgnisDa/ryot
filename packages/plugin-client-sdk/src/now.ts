import {
	addCalendarDays,
	localDateOf,
	startOfLocalDay,
} from "@ryot-io/contract/modules/analytics/calendar";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { useEffect, useState } from "react";

import { useUserPreferences } from "./queries/account";
import { useRyotSchedule } from "./queries/provider";
import { usePageRefreshRequest } from "./refresh/page-registry";

/** The schedule's current epoch milliseconds, read again every `intervalMs` while `running`. */
export const useNow = (intervalMs: number, running = true) => {
	const schedule = useRyotSchedule();
	const [now, setNow] = useState(() => schedule.now());
	useEffect(() => {
		if (!running) {
			return undefined;
		}
		let cancel = () => {};
		const tick = () => {
			setNow(schedule.now());
			cancel = schedule.after(intervalMs, tick);
		};
		tick();
		return () => cancel();
	}, [intervalMs, running, schedule]);
	return now;
};

/** Today's `YYYY-MM-DD` in the user's time zone; the page refreshes when the day turns. */
export const useLocalToday = () => {
	const timeZone = useUserPreferences().data?.timeZone ?? UTC;
	const schedule = useRyotSchedule();
	const requestPageRefresh = usePageRefreshRequest();
	const [now, setNow] = useState(() => schedule.now());
	const today = localDateOf(now, timeZone);
	useEffect(() => {
		const next = Date.parse(startOfLocalDay(addCalendarDays(today, 1), timeZone));
		return schedule.after(next - now, () => {
			setNow(schedule.now());
			requestPageRefresh();
		});
	}, [schedule, now, requestPageRefresh, timeZone, today]);
	return today;
};
