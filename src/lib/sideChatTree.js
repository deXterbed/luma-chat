// Builds the tab display order and path labels together via a depth-first
// walk of the parent/child tree, so a child tab always sits right after its
// parent (rather than wherever it falls in raw creation order). Top-level
// side chats are "1", "2", ...; each level of branching appends ".N" for its
// position among siblings — e.g. side chat "1"'s children are "1.1", "1.2",
// and "1.1"'s children are "1.1.1", "1.1.2". A side chat whose parent was
// deleted is treated as top-level so it never disappears from the tab bar.
export function buildSideChatTree(sideChats) {
  const idSet = new Set(sideChats.map((sc) => sc.id));
  const childrenByParent = new Map();
  sideChats.forEach((sc) => {
    const key =
      sc.parentSideChatId && idSet.has(sc.parentSideChatId)
        ? sc.parentSideChatId
        : null;
    if (!childrenByParent.has(key)) childrenByParent.set(key, []);
    childrenByParent.get(key).push(sc);
  });
  const labels = {};
  const ordered = [];
  const assign = (parentId, prefix) => {
    (childrenByParent.get(parentId) || []).forEach((sc, i) => {
      const label = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
      labels[sc.id] = label;
      ordered.push(sc);
      assign(sc.id, label);
    });
  };
  assign(null, "");
  return { ordered, labels, childrenByParent };
}

// Builds the rows shown in the tab bar: the root row (top-level side chats),
// then one row per ancestor along the path from root down to the active tab,
// each row listing that ancestor's children. This means a branch's children
// are only visible while you're inside that branch (active tab is it or one
// of its descendants) — switching away collapses the row, keeping the tab
// bar from growing unbounded as chats get nested deeper.
export function buildTabRows(childrenByParent, sideChats, activeId) {
  const idSet = new Set(sideChats.map((sc) => sc.id));
  const byId = new Map(sideChats.map((sc) => [sc.id, sc]));
  const rows = [];
  const rootRow = childrenByParent.get(null) || [];
  if (rootRow.length) rows.push(rootRow);

  const path = [];
  let current = activeId;
  while (current) {
    path.unshift(current);
    const sc = byId.get(current);
    const parent = sc?.parentSideChatId;
    current = parent && idSet.has(parent) ? parent : null;
  }
  path.forEach((id) => {
    const children = childrenByParent.get(id) || [];
    if (children.length) rows.push(children);
  });
  return rows;
}
