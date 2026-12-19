import { defineFacet } from "@earendil-works/p4/v1";
import { switchesValue } from "@earendil-works/p4/v1/harness";
import { serveToolSwitches } from "@earendil-works/p4/v1/server/harness";
import { notes, reader, reads, writer, mutations } from "./plugin.ts";

const readerSwitches = notes.thingValue(reader, "reader-switches", switchesValue(reads));
const writerSwitches = notes.thingValue(writer, "writer-switches", switchesValue(mutations));
export default defineFacet((host) => {
  serveToolSwitches(host, reader, reads, readerSwitches);
  serveToolSwitches(host, writer, mutations, writerSwitches);
});
