const root = document.documentElement;
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// One switch, shown twice: on the demo window and in the popup
const bg = document.querySelector('[data-bg]');
function setPower(on) {
  root.dataset.power = on ? 'on' : 'off';
  for (const el of $$('[data-power-switch]')) el.checked = on;
  bg.disabled = !on;
  document.querySelector('.refused').hidden = on;
  document.querySelector('[data-status]').textContent = on
    ? 'connected, agent may drive this browser'
    : 'disabled, browser is yours';
}
for (const el of $$('[data-power-switch]')) el.addEventListener('change', () => setPower(el.checked));
// a reload may restore the checkbox the visitor left off
setPower(document.querySelector('[data-power-switch]').checked);

// the menu links point into this page, so nothing else would close it
const menu = document.getElementById('menu');
menu.addEventListener('click', () => menu.matches(':popover-open') && menu.hidePopover());

// Tabs: the button's name decides which [data-for] parts show
for (const group of $$('[data-tabs]')) {
  const host = document.getElementById(group.dataset.tabs);
  const parts = $$('[data-for]', group.closest('section'));
  const pick = (name) => {
    host.dataset.view = name;
    for (const b of $$('button', group)) b.setAttribute('aria-pressed', String(b.dataset.tab === name));
    for (const p of parts) p.hidden = p.dataset.for !== name;
  };
  for (const b of $$('button', group)) b.addEventListener('click', () => pick(b.dataset.tab));
  pick(host.dataset.view);
}

for (const b of $$('.copy')) {
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.previousElementSibling.textContent);
      b.textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren(b.previousElementSibling);
      b.textContent = 'Selected';
    }
    setTimeout(() => (b.textContent = 'Copy'), 2000);
  });
}

const seen = new IntersectionObserver(
  (es) => es.forEach((e) => e.isIntersecting && (e.target.classList.add('is-in'), seen.unobserve(e.target))),
  { rootMargin: '0px 0px -8% 0px', threshold: 0.05 },
);
$$('[data-reveal]').forEach((el) => seen.observe(el));
