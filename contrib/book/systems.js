// A page with steps for several systems (manual/start/setup.md): one is chosen at its top, and only
// its parts show from then on, on the next visit too. Those are `<div class="on" data-on="debian">`
// (or several, with spaces between). Without this script they all show, each with its `data-name`.
(() => {
  const place = document.querySelector('.systems');
  if (!place) return;
  const KEY = 'webde.manual.system';
  const names = Object.fromEntries([...place.querySelectorAll('a')].map((a) => [a.hash.slice(1), a.textContent]));
  const asked = () => { const id = location.hash.slice(1); return id in names ? id : null; };
  let kept = null;
  try { kept = localStorage.getItem(KEY); } catch { /* no storage: it isn't remembered */ }

  const group = document.createElement('fieldset');
  group.className = 'systems';
  const legend = document.createElement('legend');
  legend.textContent = place.dataset.question;
  group.append(legend);
  const choose = (id) => {
    for (const part of document.querySelectorAll('.on')) part.hidden = !part.dataset.on.split(' ').includes(id);
    group.querySelector(`input[value="${id}"]`).checked = true;
  };
  for (const [id, name] of Object.entries(names)) {
    const label = document.createElement('label'), input = document.createElement('input');
    Object.assign(input, { type: 'radio', name: 'system', value: id });
    input.addEventListener('change', () => {
      choose(id);
      try { localStorage.setItem(KEY, id); } catch { /* as above */ }
    });
    label.append(input, name);
    group.append(label);
  }
  place.replaceWith(group);
  document.documentElement.classList.add('one-system');
  choose(asked() ?? (kept in names ? kept : Object.keys(names)[0]));
  // (A link to one of them: setup.html#arch.)
  addEventListener('hashchange', () => { const id = asked(); if (id) choose(id); });
})();
