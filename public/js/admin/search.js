// Type-to-search for crew pickers and long lists, wired once for the whole admin app.
//  - <select data-search> (and any select with more than 10 options) gets a search box above it: typing narrows the
//    options and picks the first match, so a crew can be found by typing part of its name, tag or Pass ID.
//  - <input data-rowfilter="CSS selector"> hides the matching items (table rows, cards…) in its panel that don't
//    contain the typed text.
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

function enhance(sel) {
  if (sel.dataset.searchReady || sel.disabled || sel.multiple) return;
  if (!sel.hasAttribute('data-search') && sel.options.length <= 10) return;
  sel.dataset.searchReady = '1';
  const all = [...sel.options].map((o) => ({ value: o.value, text: o.textContent, placeholder: o.value === '' }));
  const box = document.createElement('input');
  box.type = 'search'; box.className = 'input sel-search'; box.autocomplete = 'off';
  box.placeholder = '🔍 Type to search…';
  box.setAttribute('aria-label', `Search ${sel.closest('label')?.querySelector('span')?.textContent || 'options'}`);
  sel.before(box);
  const rebuild = () => {
    const q = norm(box.value);
    const keep = sel.value;
    const list = all.filter((o) => o.placeholder || !q || norm(o.text).includes(q));
    sel.replaceChildren(...list.map((o) => { const el = document.createElement('option'); el.value = o.value; el.textContent = o.text; return el; }));
    const hits = list.filter((o) => !o.placeholder);
    if (q && hits.length) sel.value = hits.some((o) => o.value === keep) && hits.length > 1 ? keep : hits[0].value;
    else sel.value = list.some((o) => o.value === keep) ? keep : '';
    box.classList.toggle('bad', !!q && !hits.length);
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  };
  box.addEventListener('input', rebuild);
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sel.focus(); } });
  sel.form?.addEventListener('reset', () => { box.value = ''; setTimeout(rebuild); });
}

// Filter text survives a live re-render of the page (views redraw on every score/SSE event).
const remembered = new Map();
const fkey = (i) => `${location.hash}|${i.dataset.rowfilter}|${i.placeholder}`;
function scan(root) {
  root.querySelectorAll?.('select').forEach(enhance);
  const inputs = [...(root.querySelectorAll?.('[data-rowfilter]') || [])];
  if (root.matches?.('[data-rowfilter]')) inputs.push(root);
  for (const i of inputs) { const v = remembered.get(fkey(i)); if (v && !i.value) { i.value = v; rowFilter(i); } }
}

function rowFilter(input) {
  remembered.set(fkey(input), input.value);
  const q = norm(input.value);
  const scope = input.closest('.panel, .modal, section') || document;
  scope.querySelectorAll(input.dataset.rowfilter).forEach((el) => {
    const text = norm(`${el.dataset.crews || ''} ${el.textContent}`);
    el.classList.toggle('filter-hidden', !!q && !text.includes(q));
  });
}

export function initSearch() {
  scan(document);
  new MutationObserver((muts) => { for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.tagName === 'SELECT') enhance(n); else scan(n); } })
    .observe(document.body, { childList: true, subtree: true });
  document.addEventListener('input', (e) => { const t = e.target.closest?.('[data-rowfilter]'); if (t) rowFilter(t); });
}
