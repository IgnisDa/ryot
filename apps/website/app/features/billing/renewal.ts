import dayjs, { type Dayjs } from "dayjs";

export const gracePeriodDays = 7;

export const formatDateToNaiveDate = (date: Date | Dayjs) => dayjs(date).format("YYYY-MM-DD");
