export function reconcileManagedBlock(current, managed, startMarker, endMarker) {
  const block = managed === null ? "" : `${startMarker}\n${managed.trim()}\n${endMarker}`;
  const start = current.indexOf(startMarker);
  const end = current.indexOf(endMarker);

  if (start === -1 && end === -1) {
    if (managed === null) return current;
    if (current.length === 0) return `${block}\n`;
    const separator = current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
    return `${current}${separator}${block}\n`;
  }
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`invalid managed block markers: ${startMarker}, ${endMarker}`);
  }
  if (current.indexOf(startMarker, start + startMarker.length) !== -1) {
    throw new Error(`duplicate managed block marker: ${startMarker}`);
  }
  if (current.indexOf(endMarker, end + endMarker.length) !== -1) {
    throw new Error(`duplicate managed block marker: ${endMarker}`);
  }

  if (managed === null)
    return removeBlock(current.slice(0, start), current.slice(end + endMarker.length));
  return `${current.slice(0, start)}${block}${current.slice(end + endMarker.length)}`;
}

// Drop the removed block's own line break and one blank separator so no gap remains.
function removeBlock(before, rest) {
  let after = rest.replace(/^\n/, "");
  if (after === "") return before.replace(/\n+$/, "\n").replace(/^\n$/, "");
  if (before === "" || before.endsWith("\n\n")) after = after.replace(/^\n/, "");
  return `${before}${after}`;
}

export function reconcileNamedBlocks(current, blocks) {
  const changed = [];
  let next = current;
  for (const { name, body } of blocks) {
    const reconciled = reconcileManagedBlock(
      next,
      body,
      `<!-- pi-env:${name}:start -->`,
      `<!-- pi-env:${name}:end -->`,
    );
    if (reconciled !== next) changed.push(name);
    next = reconciled;
  }
  return { next, changed };
}
