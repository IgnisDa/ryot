import { redirect } from "react-router";
import { $path } from "safe-routes";
import { withFragment } from "ufo";

export const loader = () => redirect(withFragment($path("/"), "pricing"));
