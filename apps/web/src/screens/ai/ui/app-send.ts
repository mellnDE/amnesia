/**
 * When a mini app's `vault.send` goes out at once (W1-01, S-97). The shim in the frame checks the activation too, but
 * the app's own code runs in the same document and can post `vault-app-send` itself, so the host decides: directly
 * only if the user is working in this very frame right now – the frame has the focus (a cross-origin frame cannot take
 * it without the user's click) and the page holds a transient user activation (a click or key press in the frame
 * reaches its ancestors) – and at most once per activation window. Anything else is shown as a chip that only the
 * user's click on "Senden" sends.
 */
export const APP_SEND_GAP_MS = 5_000;

export function appSendMode(s: { focused: boolean; active: boolean; sinceLastDirect: number }): 'direct' | 'confirm' {
  return s.focused && s.active && s.sinceLastDirect >= APP_SEND_GAP_MS ? 'direct' : 'confirm';
}
