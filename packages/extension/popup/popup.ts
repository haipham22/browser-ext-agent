import { STORAGE_KEYS } from '../src/shared/types.js';

/** Injected by compile.mjs (esbuild define): HH:MM:SS of the build. */
declare const __BUILD_TIME__: string;
declare const __BEA_REVISION__: string;

const DEFAULT_URL = 'ws://localhost:8765';
const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

function validateWsUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim() || DEFAULT_URL;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL. Use ws://host:port (example: ws://localhost:8765).' };
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return { ok: false, error: 'URL must start with ws:// or wss://.' };
  }
  return { ok: true, url: trimmed };
}

function render(enabled: boolean, connStatus: string | undefined, compatIssue?: string): void {
  (el('enabled') as HTMLInputElement).checked = enabled;
  const status = el('status');
  const on = enabled && connStatus === 'connected';
  let dotCls = 'off';
  let text: string;
  if (!enabled) {
    text = 'disabled, browser is yours';
  } else if (on) {
    dotCls = 'on';
    text = 'connected, agent may drive this browser';
  } else if (connStatus === 'replaced') {
    dotCls = 'err';
    text = 'replaced by another client (duplicate extension or other Chrome profile?). Toggle off/on to take over.';
  } else if (connStatus === 'unauthorized') {
    dotCls = 'err';
    text = 'server rejected the token. Update it above or toggle off/on.';
  } else if (connStatus === 'outdated') {
    dotCls = 'err';
    text = `connected, but the agent's calls fail: ${compatIssue ?? 'extension and server versions differ'}`;
  } else {
    dotCls = 'wait';
    text = 'enabled, waiting for server';
  }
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
    await chrome.storage.local.set({
      [STORAGE_KEYS.SERVER_URL]: check.url,
      [STORAGE_KEYS.EXT_TOKEN]: tokenInput.value,
    });
    if (reconnectIfEnabled && enabledInput.checked) {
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
