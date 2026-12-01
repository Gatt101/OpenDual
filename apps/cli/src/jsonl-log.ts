import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { EventSink } from "@opendual/core/types";

// ponytail: synchronous append, one line per event. Fine for one local owner; batch writes if runs get chatty.
export function jsonlSink(path: string): EventSink {
  mkdirSync(dirname(path), { recursive: true });
  return (event) => appendFileSync(path, `${JSON.stringify(event)}\n`);
}
