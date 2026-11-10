// A path's last segment, for display. Never the absolute path: folder chips sit
// in screenshots this repo ships in its README, and the agent log is a file a
// user might share, so both would carry the username. The sessions table keeps
// the real paths. Splitting on both separators means either platform's paths
// work anywhere; `|| path` keeps "/" and "" from rendering as a blank label.
export function basename(path) {
  return (path || "").split(/[\\/]/).filter(Boolean).pop() || path;
}

// Mirrors `RootSet::alias` in `tauri/src/tools/fs.rs` — keep the two in sync:
// the folder's basename, qualified by its parent only when two attached folders
// share one (`work/api` vs `personal/api`). `root` is matched against these
// server-side, and the tool schemas are static, so the prompt is where the model
// learns them.
export function rootAliases(roots) {
  const segments = (path) => (path || "").split(/[\\/]/).filter(Boolean);
  return roots.map((path) => {
    const base = basename(path);
    if (roots.filter((other) => basename(other) === base).length === 1)
      return base;
    const parent = segments(path).slice(-2, -1)[0];
    return parent ? `${parent}/${base}` : base;
  });
}
