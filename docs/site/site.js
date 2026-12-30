const root = document.documentElement;
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// One switch, shown twice: the big one and the one in the popup
const calls = [
  ['browser_click', 'button “Pay $42.00”', 'Done in 74 ms. The agent gets a fresh look at the page.'],
  ['browser_console_logs', 'lampshop.example/checkout', 'TypeError: cart.total is undefined, checkout.js:88'],
  ['browser_type', 'textbox “Promo code”', 'Typed, then read back to be sure. The log shows •••'],
  ['browser_wait_for', 'text “Order placed”', 'Seen after 640 ms.'],
];
const name = document.querySelector('[data-call-name]');
const target = document.querySelector('[data-call-target]');
const reply = document.querySelector('[data-call-reply]');
const bg = document.querySelector('[data-bg]');
let n = 0;
const isOn = () => root.dataset.power === 'on';

function showCall() {
  const [tool, what, done] = calls[n % calls.length];
  name.textContent = tool;
  target.textContent = what;
  reply.textContent = isOn() ? done : 'Refused. The extension is turned off, so nothing reached the page.';
}
function setPower(on) {
  root.dataset.power = on ? 'on' : 'off';
  for (const el of $$('[data-power-switch]')) {
    if (el.matches('input')) el.checked = on;
    else el.setAttribute('aria-checked', String(on));
  }
  bg.disabled = !on;
  document.querySelector('[data-status]').textContent = on
    ? 'connected, agent may drive this browser'
    : 'disabled, browser is yours';
  n++;
  showCall();
}
for (const el of $$('[data-power-switch]')) {
  el.addEventListener(el.matches('input') ? 'change' : 'click', () => setPower(!isOn()));
}

// The list of jobs: one panel lit at a time
function pickOne(items, button, open) {
  for (const it of items) {
    it.querySelector(button).addEventListener('click', () => {
      for (const o of items) {
        o.classList.toggle(open, o === it);
        o.querySelector(button).setAttribute('aria-expanded', String(o === it));
      }
    });
  }
}
pickOne($$('.slide'), 'h3 button', 'is-lit');
pickOne($$('.stage'), 'h3 button', 'is-open');

// Notes point at the control they explain
const popup = document.querySelector('.popup');
for (const li of $$('.notes li')) {
  const part = popup.querySelector(`[data-part="${li.dataset.for}"]`);
  const point = (on) => () => {
    popup.classList.toggle('has-focus', on);
    part.classList.toggle('is-on', on);
  };
  for (const e of ['mouseenter', 'focus']) li.addEventListener(e, point(true));
  for (const e of ['mouseleave', 'blur']) li.addEventListener(e, point(false));
}

for (const b of $$('.copy')) {
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.previousElementSibling.textContent);
      b.textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren(b.previousElementSibling);
      b.textContent = 'Selected, press copy';
    }
    setTimeout(() => (b.textContent = 'Copy'), 2000);
  });
}

// Second copy of the names, so the band never runs out
const track = document.querySelector('[data-track]');
track.append(...[...track.children].map((c) => c.cloneNode(true)));

for (const group of $$('.notes, .q, .row, .setup-head, .tools-words')) {
  $$('[data-reveal]', group).forEach((el, i) => el.style.setProperty('--i', i));
}
const seen = new IntersectionObserver(
  (es) => es.forEach((e) => e.isIntersecting && (e.target.classList.add('is-in'), seen.unobserve(e.target))),
  { rootMargin: '0px 0px -8% 0px', threshold: 0.05 },
);
$$('[data-reveal]').forEach((el) => seen.observe(el));
