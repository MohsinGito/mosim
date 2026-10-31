import { el } from '../core/dom';
import type { App, Selection } from '../model/app';
import { openAnimation } from './inspector/animation';
import { buildTree, type TreeNode } from './tree-build';

const same = (a: Selection | null | undefined, b: Selection | null | undefined) =>
  !!a && !!b && a.kind === b.kind && a.name === b.name && (a.slot ?? '') === (b.slot ?? '');

/** Hierarchy tree with search. Selecting a node selects it everywhere; viewport picks reveal their node. */
export function mountTree(root: HTMLElement, app: App) {
  const expanded = new Set(['skeleton', 'bones', 'animations', 'constraints']);
  const search = el('input', { type: 'search', class: 'search', placeholder: 'Search', spellcheck: false });
  const list = el('div', { class: 'tree' });
  root.append(el('div', { class: 'tree-head' }, search), list);
  let tree: TreeNode = buildTree(app.skeleton, app.session.name);
  const firstBone = tree.kids[0]?.kids[0];
  if (firstBone) expanded.add(firstBone.id);

  const reveal = () => {
    const path: TreeNode[] = [];
    const walk = (n: TreeNode): boolean => {
      if (same(n.sel, app.sel) && n.id.charAt(0) !== 'd') return true;
      for (const k of n.kids) if (walk(k)) { path.push(n); return true; }
      return false;
    };
    if (walk(tree)) for (const n of path) expanded.add(n.id);
  };

  const render = () => {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren();
    const matches = (n: TreeNode): boolean => n.label.toLowerCase().includes(q) || n.kids.some(matches);
    const add = (n: TreeNode, depth: number) => {
      if (q && !matches(n)) return;
      const open = q ? true : expanded.has(n.id);
      const sel = same(n.sel, app.sel);
      const twisty = n.kids.length
        ? el('span', { class: `tw${open ? ' open' : ''}`, onclick: (e: MouseEvent) => {
          e.stopPropagation();
          if (expanded.has(n.id)) expanded.delete(n.id); else expanded.add(n.id);
          render();
        } })
        : el('span', { class: 'tw none' });
      const row = el('div', {
        class: `tr${sel ? ' sel' : ''}${n.active ? ' active' : ''}`, style: `padding-left:${4 + depth * 14}px`,
        onclick: () => click(n),
      }, twisty, el('span', { class: `ic ic-${n.icon}` }), el('span', { class: 'lbl' }, n.label),
      n.meta ? el('span', { class: 'meta' }, n.meta) : null);
      list.append(row);
      if (sel) queueMicrotask(() => row.scrollIntoView({ block: 'nearest' }));
      if (open) for (const k of n.kids) add(k, depth + 1);
    };
    add(tree, 0);
  };

  const click = (n: TreeNode) => {
    if (!n.sel) {
      if (expanded.has(n.id)) expanded.delete(n.id); else expanded.add(n.id);
      render();
      return;
    }
    if (n.sel.kind === 'animation') openAnimation(app, n.sel.name);
    app.select(n.sel);
  };

  const rebuild = () => { tree = buildTree(app.skeleton, app.session.name); render(); };
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => e.stopPropagation());
  app.on(['structure', 'skins', 'mode'], rebuild);
  app.on('selection', () => { reveal(); render(); });
  render();
}
