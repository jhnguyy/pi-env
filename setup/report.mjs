// Dependency-free so the pre-install runtime step can report through the same owner.

export function section(title) {
  console.log(`\n${title}`);
  console.log("-".repeat(title.length));
}

export function ok(message) {
  console.log(`  ✓  ${message}`);
}

export function changed(message) {
  console.log(`  →  ${message}`);
}

export function note(message) {
  console.log(`  —  ${message}`);
}

export function displayPath(path, home) {
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}
