import { STORAGE_KEYS } from '../src/shared/types.js';

const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

function render(enabled: boolean, connStatus: string | undefined): void {
  (el('enabled') as HTMLInputElement).checked = enabled;
  const status = el('status');
  const on = enabled && connStatus === 'connected';
  let text: string;
  if (!enabled) text = 'disabled — browser is yours';
  else if (on) text = 'connected — agent may drive this browser';
  else if (connStatus === 'replaced')
    text = 'replaced by another client (duplicate extension or other Chrome profile?) — toggle off/on to take over';
  else if (connStatus === 'unauthorized') text = 'server rejected the token — fix it, then toggle off/on';
  else text = 'enabled — waiting for server';
  status.innerHTML = `<span class="dot ${on ? 'on' : 'off'}"></span>`;
  status.append(text);
}

async function refresh(): Promise<void> {
  const [s, l] = await Promise.all([
    chrome.storage.session.get(STORAGE_KEYS.CONN_STATUS),
    chrome.storage.local.get(STORAGE_KEYS.ENABLED),
  ]);
  render(l[STORAGE_KEYS.ENABLED] === true, s[STORAGE_KEYS.CONN_STATUS] as string | undefined);
}

async function init(): Promise<void> {
  const local = await chrome.storage.local.get([STORAGE_KEYS.SERVER_URL, STORAGE_KEYS.EXT_TOKEN]);
  (el('server-url') as HTMLInputElement).value = local[STORAGE_KEYS.SERVER_URL] ?? 'ws://localhost:8765';
  (el('ext-token') as HTMLInputElement).value = local[STORAGE_KEYS.EXT_TOKEN] ?? '';

  await refresh();
  chrome.storage.session.onChanged.addListener(() => void refresh());

  const save = async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.SERVER_URL]:
        (el('server-url') as HTMLInputElement).value.trim() || 'ws://localhost:8765',
      [STORAGE_KEYS.EXT_TOKEN]: (el('ext-token') as HTMLInputElement).value,
    });
  };
  (el('server-url') as HTMLInputElement).addEventListener('change', save);
  (el('ext-token') as HTMLInputElement).addEventListener('change', save);

  // toggle = gesture duy nhất: bật thì save server-url/token trước khi nối;
  // sendMessage -> SW syncConnection (storage change riêng không trigger SW)
  (el('enabled') as HTMLInputElement).addEventListener('change', async (ev) => {
    const on = (ev.target as HTMLInputElement).checked;
    if (on) await save();
    await chrome.storage.local.set({ [STORAGE_KEYS.ENABLED]: on });
    await chrome.runtime.sendMessage({ type: 'popup_enabled_changed' });
    render(on, undefined);
  });
}

void init();
