// Turns flat observation rows into a tree using parent_id.
// Children are ordered by started_at. A row whose parent is missing becomes a root,
// so nothing silently disappears from the viewer.
export function buildTree(rows) {
  const nodes = new Map(rows.map((row) => [row.id, { ...row, children: [] }]));
  const roots = [];
  for (const node of nodes.values()) {
    const parent = node.parent_id ? nodes.get(node.parent_id) : undefined;
    (parent && parent !== node ? parent.children : roots).push(node);
  }
  const byStart = (a, b) => (a.started_at < b.started_at ? -1 : a.started_at > b.started_at ? 1 : 0);
  const sortDeep = (list) => {
    list.sort(byStart);
    list.forEach((n) => sortDeep(n.children));
    return list;
  };
  return sortDeep(roots);
}
