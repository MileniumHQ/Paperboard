// The page's line to Builder's service.
import { serviceClient } from "@mileniumhq/paperapi";
import { builderContract } from "../lib/contract";

/** Builder's service: its calls, its pages (`state`) and each page's values (`keyed.values`). */
export const builder = serviceClient(builderContract);
