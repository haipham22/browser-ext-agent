import { STORAGE_KEYS } from '../src/shared/types.js';
import { DEFAULT_URL, statusView, validateWsUrl } from './popup-status.js';

/** Injected by compile.mjs (esbuild define): HH:MM:SS of the build. */
declare const __BUILD_TIME__: string;
declare const __BEA_REVISION__: string;

const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

function render(enabled: boolean, connStatus: string | undefined, compatIssue?: string): void {
  (el('enabled') as HTMLInputElement).checked = enabled;
  // nothing acts while the agent is off: the sub-option is moot, its saved value is kept for the next switch-on
  (el('background-tabs') as HTMLInputElement).disabled = !enabled;
  const status = el('status');
  const { dot: dotCls, text } = statusView(enabled, connStatus, compatIssue);
  status.innerHTML = `<span class="dot ${dotCls}"></span>`;
  status.append(text);
  // the state shows in the text colour too, not only in the 8 px dot (R32)
  status.dataset.state = enabled ? dotCls : 'off';
}

async function refresh(): Promise<void> {
  const [s, l] = await Promise.all([
    chrome.storage.session.get([STORAGE_KEYS.CONN_STATUS, STORAGE_KEYS.COMPAT_ISSUE]),
    chrome.storage.local.get(STORAGE_KEYS.ENABLED),
  ]);
  render(
    l[STORAGE_KEYS.ENABLED] === true,
    s[STORAGE_KEYS.CONN_STATUS] as string | undefined,
    s[STORAGE_KEYS.COMPAT_ISSUE] as string | undefined,
  );
}

async function init(): Promise<void> {
  const [local, win] = await Promise.all([
    chrome.storage.local.get([STORAGE_KEYS.SERVER_URL, STORAGE_KEYS.EXT_TOKEN]),
    chrome.windows.getCurrent(),
  ]);
  windowId = win.id;
  const urlInput = el('server-url') as HTMLInputElement;
  const tokenInput = el('ext-token') as HTMLInputElement;
  const urlErr = el('url-error');
  const enabledInput = el('enabled') as HTMLInputElement;

  const initialUrl = (local[STORAGE_KEYS.SERVER_URL] as string | undefined) ?? DEFAULT_URL;
  urlInput.value = initialUrl;
  urlInput.title = initialUrl;
  tokenInput.value = (local[STORAGE_KEYS.EXT_TOKEN] as string | undefined) ?? '';

  await refresh();
  chrome.storage.session.onChanged.addListener(() => void refresh());

  let saved = JSON.stringify([initialUrl, tokenInput.value]);
  const save = async (reconnectIfEnabled = false): Promise<boolean> => {
    const check = validateWsUrl(urlInput.value);
    urlInput.setAttribute('aria-invalid', String(!check.ok));
    if (!check.ok) {
      urlErr.textContent = check.error;
      return false;
    }
    urlErr.textContent = '';
    urlInput.value = check.url;
    urlInput.title = check.url;
    const endpoint = JSON.stringify([check.url, tokenInput.value]);
    // the pause timer and 'change' fire for the same text: a second reconnect dropped the first command's answer
    const changed = endpoint !== saved;
    saved = endpoint;
    await chrome.storage.local.set({
      [STORAGE_KEYS.SERVER_URL]: check.url,
      [STORAGE_KEYS.EXT_TOKEN]: tokenInput.value,
    });
    if (changed && reconnectIfEnabled && enabledInput.checked) {
      await chrome.runtime.sendMessage({ type: 'popup_endpoint_changed' });
    }
    return true;
  };

  // background tabs (R5, D46): opt-in, read by the SW on every page command
  const bg = el('background-tabs') as HTMLInputElement;
  bg.checked = (await chrome.storage.local.get(STORAGE_KEYS.BACKGROUND_TABS))[STORAGE_KEYS.BACKGROUND_TABS] === true;
  bg.addEventListener('change', () => void chrome.storage.local.set({ [STORAGE_KEYS.BACKGROUND_TABS]: bg.checked }));

  urlInput.addEventListener('change', () => void save(true));
  tokenInput.addEventListener('change', () => void save(true));
  // R41: closing the popup fires no 'change', so a value typed without leaving the field was lost
  let typing: ReturnType<typeof setTimeout> | undefined;
  for (const input of [urlInput, tokenInput]) {
    input.addEventListener('input', () => {
      clearTimeout(typing);
      typing = setTimeout(() => void save(true), 600);
    });
  }
  // closed within the pause: save what is there now
  window.addEventListener('pagehide', () => {
    if (typing === undefined) return;
    clearTimeout(typing);
    void save(true);
  });

  // toggle = single consent gesture: save server-url/token before connecting;
  // sendMessage -> SW syncConnection (storage change alone does not trigger SW)
  const toggleConnection = async (): Promise<void> => {
    const on = enabledInput.checked;
    if (on && !(await save(false))) {
      enabledInput.checked = false;
      return;
    }
    await chrome.storage.local.set({ [STORAGE_KEYS.ENABLED]: on });
    await chrome.runtime.sendMessage({ type: 'popup_enabled_changed' });
    render(on, undefined);
  };
  enabledInput.addEventListener('change', () => void toggleConnection());
}

// side panel with every agent command (D32). sidePanel.open() must be called
// synchronously inside the click — any await before it drops the user gesture
// and Chrome rejects silently — so the window id is fetched up front.
let windowId: number | undefined;

/** Fallback when the side panel cannot open: same page in a normal tab. */
function openLogInTab(reason: string): void {
  console.error('[bea] side panel unavailable:', reason);
  void chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') }).then(() => window.close());
}

el('open-log').addEventListener('click', () => {
  try {
    if (!chrome.sidePanel?.open) {
      openLogInTab('chrome.sidePanel API missing in this browser');
      return;
    }
    if (windowId == null) {
      openLogInTab('current window not resolved yet');
      return;
    }
    chrome.sidePanel.open({ windowId }).then(
      () => window.close(),
      (e: unknown) => openLogInTab(e instanceof Error ? e.message : String(e)),
    );
  } catch (e) {
    openLogInTab(e instanceof Error ? e.message : String(e));
  }
});

// version + build time in subtle meta line: proves a reload picked up the new build
el('meta').textContent = `v${chrome.runtime.getManifest().version} · build ${__BUILD_TIME__} · rev ${__BEA_REVISION__}`;

await init();
