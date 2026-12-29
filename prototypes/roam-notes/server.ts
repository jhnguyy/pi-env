import { defineFacet } from "@earendil-works/p4/v1";
import { switchesValue } from "@earendil-works/p4/v1/harness";
import { serveToolSwitches } from "@earendil-works/p4/v1/server/harness";
import { notes, tools, verbs } from "./plugin.ts";

const switches = notes.thingValue(tools, "switches", switchesValue(verbs));
export default defineFacet((host) => serveToolSwitches(host, tools, verbs, switches));
