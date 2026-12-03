// Project the published corpus into the Mac reader's book_map structure.
export function projectCorpusMap(field, bundle, works) {
  if (bundle.id !== field.id || bundle.entity_id !== field.entity_id) throw Error('Corpus release identity changed.');
  const panes = new Map([...bundle.route_panes, ...bundle.panes].map(p => [p.id, p]));
  const root = bundle.panes.find(p => p.layer === 'CB' && p.unit_id === field.entity_id);
  if (!root) return null;
  const editions = new Map();
  for (const work of works) {
    for (const unit of work.units.filter(u => u.layer === 'WB')) {
      const key = JSON.stringify([work.seal, unit.id, unit.revision]);
      if (!editions.has(key)) editions.set(key, []);
      editions.get(key).push(work);
    }
  }
  const pins = new Map(bundle.source_units.map(unit => [unit.unit_id, unit.revisions]));
  const nodes = new Map(), lanes = new Map(), counts = new Map(), scopes = new Map(), visiting = new Set();
  const routes = {};
  function visit(scope) {
    if (scopes.has(scope)) return scopes.get(scope);
    const pane = panes.get(scope);
    if (!pane || visiting.has(scope)) throw Error('Incomplete published corpus graph.');
    visiting.add(scope);
    let id = null;
    if (pane.layer === 'WB') {
      const matches = new Set((pins.get(pane.unit_id) || []).filter(pin => pin.revision_id === pane.version)
        .flatMap(pin => editions.get(JSON.stringify([pin.seal_id, pane.unit_id, pane.version])) || []));
      if (matches.size === 1) {
        const [work] = matches;
        id = work.id;
        nodes.set(id, {id, work:id, unit:pane.unit_id, kind:'WB', title:work.title, author:work.author,
          shortAuthor:(work.author || '').split(' (')[0].split(' ').at(-1), year:work.original_year ?? null, path:[]});
        routes[id] = {unit:pane.unit_id, scope};
      }
    } else {
      const children = [...new Set((pane.origin_pane_ids || []).map(visit).filter(Boolean))];
      if (children.length) {
        id = pane.unit_id;
        const kind = pane.layer, lane = kind === 'MC' ? 'MC:' + (id.match(/_L(\d+)_/)?.[1] || 1) : kind;
        const number = (counts.get(lane) || 0) + 1;
        counts.set(lane,number); lanes.set(lane,kind);
        const items = new Map(pane.items.map(item => [item.id, item]));
        const parents = pane.origin_pane_ids.map(key => ({scope:key,node:scopes.get(key),items:new Set(panes.get(key).items.map(i=>i.id))}));
        const sections = pane.sections.map(section => ({name:section.name, number:section.number,
          items:section.item_ids.map(key => {
            const item = items.get(key);
            if (!item) throw Error('Missing published corpus item.');
            const ownersByNode = new Map();
            for (const ref of item.source_trace || []) {
              const owners = parents.filter(parent=>parent.items.has(ref));
              if (owners.length===1 && owners[0].node)ownersByNode.set(owners[0].node,owners[0].scope);
            }
            return {id:key, text:item.text, address:item.address, source_trace:item.source_trace||[],
              sources:[...ownersByNode.keys()],source_scopes:[...ownersByNode.values()]};
          })}));
        const short = kind === 'CB' ? field.title : lane.replace(':',' L') + ' · ' + number;
        nodes.set(id,{id,kind,lane,number,short,title:pane.title || short,children,
          sheet:{scope,title:pane.title,version:pane.version,sections}});
      }
    }
    visiting.delete(scope); scopes.set(scope,id); return id;
  }
  if (!visit(root.id)) return null;
  function paths(id, parents) {
    const node = nodes.get(id);
    if (node.kind === 'WB') node.path = [...new Set([...node.path, ...parents])];
    else for (const child of node.children) paths(child, [id,...parents]);
  }
  paths(root.unit_id,['library']);
  const books = [...nodes.values()].filter(n => n.kind === 'WB');
  const positions = new Map([...nodes.keys()].map((id,i) => [id,i]));
  books.sort((a,b) => positions.get(a.path[0]) - positions.get(b.path[0]) ||
    (a.year ?? Infinity) - (b.year ?? Infinity) || a.title.localeCompare(b.title));
  const years = books.map(book => book.year).filter(Number.isFinite);
  nodes.set('library',{id:'library',kind:'LIB',title:'The Library',short:'Library',children:[root.unit_id]});
  lanes.set('LIB','LIB');
  return {field:field.id,corpus:field.entity_id,title:field.title,planned:false,routes,
    books:books.map(b => b.id),minYear:years.length ? Math.min(...years) : null,maxYear:years.length ? Math.max(...years) : null,
    columns:[...lanes].map(([id,kind]) => ({id,kind,label:id.replace('MC:','M')})), nodes:[...nodes.values()]};
}
