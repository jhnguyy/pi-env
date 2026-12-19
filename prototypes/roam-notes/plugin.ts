import { admin, plugin } from "@earendil-works/p4/v1";
import { toolSwitches } from "@earendil-works/p4/v1/harness";

export const notes = plugin("workbench.notes");
export const reads = ["read", "search"] as const;
export const mutations = ["write", "edit", "append", "delete"] as const;

function access<const N extends string>(verbs: readonly [N, ...N[]]) {
  // toolSwitches normally seeds an all-on grant in Global. A person must place ours explicitly.
  const { seed: _seed, ticks, ...kind } = toolSwitches(verbs, "Notes");
  return {
    ...kind,
    make: { for: "people", atLeast: admin },
    ticks: { ...ticks, edit: { ...ticks.edit, for: "people", atLeast: admin } },
  } as const;
}

export const reader = notes.thing("reader", access(reads));
export const writer = notes.thing("writer", access(mutations));
