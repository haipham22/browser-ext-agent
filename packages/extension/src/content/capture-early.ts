/**
 * R39: registered by the SW only while the user has the extension enabled (D49 holds: off = not injected),
 * at document_start — so logs and errors written while the page loads reach the buffer content.js reads.
 */
import { startCapture } from './console-capture.js';
import { watchDialogs } from './dialog-watch.js';
import { watchPasswordFields } from './password-watch.js';

watchPasswordFields();
watchDialogs();
// console-main.js runs in the top frame only
if (globalThis.top === globalThis.self && document.documentElement) startCapture();
