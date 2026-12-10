import { STORAGE_KEYS } from '../src/shared/types.js';

/** Injected by compile.mjs (esbuild define): HH:MM:SS of the build. */
declare const __BUILD_TIME__: string;
declare const __BEA_REVISION__: string;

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
  // background tabs (R5, D46): opt-in, read by the SW on every page command
  const bg = el('background-tabs') as HTMLInputElement;
  bg.checked = (await chrome.storage.local.get(STORAGE_KEYS.BACKGROUND_TABS))[STORAGE_KEYS.BACKGROUND_TABS] === true;
  bg.addEventListener('change', () => void chrome.storage.local.set({ [STORAGE_KEYS.BACKGROUND_TABS]: bg.checked }));

  (el('server-url') as HTMLInputElement).addEventListener('change', save);
  (el('ext-token') as HTMLInputElement).addEventListener('change', save);

  // toggle = single consent gesture: save server-url/token before connecting;
  // sendMessage -> SW syncConnection (storage change alone does not trigger SW)
  (el('enabled') as HTMLInputElement).addEventListener('change', async (ev) => {
    const on = (ev.target as HTMLInputElement).checked;
    if (on) await save();
    await chrome.storage.local.set({ [STORAGE_KEYS.ENABLED]: on });
    await chrome.runtime.sendMessage({ type: 'popup_enabled_changed' });
    render(on, undefined);
  });
}

// side panel with every agent command (D32). sidePanel.open() must be called
// synchronously inside the click — any await before it drops the user gesture
// and Chrome rejects silently — so the window id is fetched up front.
let windowId: number | undefined;
void chrome.windows.getCurrent().then((w) => {
  windowId = w.id;
});

/** Fallback when the side panel cannot open: same page in a normal tab. */
function openLogInTab(reason: string): void {
  console.error('[bea] side panel unavailable:', reason);
  void chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') }).then(() => window.close());
}

el('open-log').addEventListener('click', () => {
  try {
    if (!chrome.sidePanel?.open) return openLogInTab('chrome.sidePanel API missing in this browser');
    if (windowId == null) return openLogInTab('current window not resolved yet');
    chrome.sidePanel.open({ windowId }).then(
      () => window.close(),
      (e: unknown) => openLogInTab(e instanceof Error ? e.message : String(e)),
    );
  } catch (e) {
    openLogInTab(e instanceof Error ? e.message : String(e));
  }
});

// version + build time in the header: proves a reload picked up the new build
el('title').textContent += ` v${chrome.runtime.getManifest().version} · build ${__BUILD_TIME__} · rev ${__BEA_REVISION__}`;

void init();
