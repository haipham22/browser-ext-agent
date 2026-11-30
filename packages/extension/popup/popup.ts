import { STORAGE_KEYS } from '../src/shared/types.js';

const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

function render(enabled: boolean, connected: boolean): void {
  (el('enabled') as HTMLInputElement).checked = enabled;
  const dot = document.querySelector('.dot');
  const status = el('status');
  if (enabled && connected) {
    dot?.classList.remove('off');
    dot?.classList.add('on');
    status.innerHTML = '<span class="dot on"></span>connected — agent may drive this browser';
  } else {
    dot?.classList.remove('on');
    dot?.classList.add('off');
    status.innerHTML = '<span class="dot off"></span>' +
      (enabled ? 'enabled — waiting for server' : 'disabled — browser is yours');
  }
}

async function init(): Promise<void> {
  const local = await chrome.storage.local.get([STORAGE_KEYS.SERVER_URL, STORAGE_KEYS.EXT_TOKEN]);
  (el('server-url') as HTMLInputElement).value = local[STORAGE_KEYS.SERVER_URL] ?? 'ws://localhost:8765';
  (el('ext-token') as HTMLInputElement).value = local[STORAGE_KEYS.EXT_TOKEN] ?? '';

  const sess = await chrome.storage.session.get([STORAGE_KEYS.CONNECTED]);
  const enabled = await chrome.storage.local.get(STORAGE_KEYS.ENABLED);
  render(
    enabled[STORAGE_KEYS.ENABLED] === true,
    sess[STORAGE_KEYS.CONNECTED] === true,
  );

  chrome.storage.session.onChanged.addListener(() => {
    void Promise.all([
      chrome.storage.session.get(STORAGE_KEYS.CONNECTED),
      chrome.storage.local.get(STORAGE_KEYS.ENABLED),
    ]).then(([s, l]) => render(l[STORAGE_KEYS.ENABLED] === true, s[STORAGE_KEYS.CONNECTED] === true));
  });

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
    render(on, false);
  });
}

void init();
