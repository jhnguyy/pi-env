import { defineFacet, Translations } from "@earendil-works/p4/v1";
import { DescriptionIcon } from "@earendil-works/p4/v1/web";
import { switchesPage } from "@earendil-works/p4/v1/web/harness";
import { mutations, notes, reader, reads, writer } from "./plugin.ts";

const words = notes.messages({
  en: {
    reader: "Notes reader",
    writer: "Notes writer",
    readNote: "Allow agents here and below to read or search the configured Notes service.",
    writeNote: "Allow agents here and below to change or delete notes in the configured service.",
    hidden: "These tools are unavailable here and below.",
    read: "Read notes",
    search: "Search notes",
    write: "Create or replace a file",
    edit: "Edit a file",
    append: "Append text or a dated item",
    delete: "Delete a file",
  },
});

export default defineFacet((_host, self) => {
  self.contribute(Translations, words.translations);
  const common = { icon: DescriptionIcon, hiddenLine: words.message("hidden") };
  switchesPage(self, reader, {
    ...common,
    title: words.message("reader"),
    note: words.message("readNote"),
    switches: reads,
    labels: { read: { label: words.message("read") }, search: { label: words.message("search") } },
  });
  switchesPage(self, writer, {
    ...common,
    title: words.message("writer"),
    note: words.message("writeNote"),
    switches: mutations,
    labels: {
      write: { label: words.message("write") },
      edit: { label: words.message("edit") },
      append: { label: words.message("append") },
      delete: { label: words.message("delete") },
    },
  });
});
