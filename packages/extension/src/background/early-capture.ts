/** R39: the document_start console capture script exists only while the extension is enabled (D49). */
const ID = 'bea-early-capture';

export async function syncEarlyCapture(enabled: boolean): Promise<void> {
  const registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [ID] })).length > 0;
  if (enabled && !registered) {
    await chrome.scripting.registerContentScripts([
      {
        id: ID,
        js: ['capture-early.js'],
        // match patterns of the pages it runs in, not a connection
        matches: ['http://*/*', 'https://*/*'], // NOSONAR
        runAt: 'document_start',
        allFrames: true,
      },
    ]);
  } else if (!enabled && registered) {
    await chrome.scripting.unregisterContentScripts({ ids: [ID] });
  }
}
