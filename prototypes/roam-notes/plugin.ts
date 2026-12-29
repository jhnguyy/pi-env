import { plugin } from "@earendil-works/p4/v1";
import { toolSwitches } from "@earendil-works/p4/v1/harness";

export const notes = plugin("fixture.notes");
export const verbs = ["read"] as const;
export const tools = notes.thing("tools", toolSwitches(verbs, "Notes fixture"));
