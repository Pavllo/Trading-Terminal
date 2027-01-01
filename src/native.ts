// What the page needs in WebKit, above all in the plain window of the Mac app (mac/main.swift).
type Ask = { postMessage(message: { kind: string; [more: string]: unknown }): Promise<unknown> };
const mac = (window as unknown as { webkit?: { messageHandlers?: { pulse?: Ask } } }).webkit?.messageHandlers?.pulse;
const tell = (message: Parameters<Ask['postMessage']>[0]) => void mac?.postMessage(message).catch((e: unknown) => console.warn('Mac app:', e));

/** The window's title bar takes the ground colour of the theme. */
export const colorWindow = (color: string): void => tell({ kind: 'color', color });

/** Notifications from the app itself. WebKit has none for a page inside an app. */
class Notice extends EventTarget {
  static permission: NotificationPermission = 'default';
  static async requestPermission(): Promise<NotificationPermission> {
    return (Notice.permission = (await mac!.postMessage({ kind: 'ask' })) as NotificationPermission);
  }
  onclick: (() => void) | null = null;
  private readonly id = crypto.randomUUID();
  constructor(title: string, { body = '' }: NotificationOptions = {}) {
    super();
    addEventListener('pulse-notice', this.clicked);
    tell({ kind: 'notify', id: this.id, title, body });
  }
  close(): void { removeEventListener('pulse-notice', this.clicked); }
  private readonly clicked = (e: Event) => { if ((e as CustomEvent<string>).detail === this.id) this.onclick?.(); };
}

if (mac) {
  (window as unknown as { Notification: unknown }).Notification = Notice;
  void mac.postMessage({ kind: 'hello' }).then((reply) => {
    const { permission, experts } = reply as { permission: NotificationPermission; experts: boolean };
    Notice.permission = permission;
    const step = document.querySelector('#setup li');
    if (experts && step) step.replaceChildren('Save ', step.querySelector('a')!, '. MT5’s ', Object.assign(document.createElement('b'), { textContent: 'MQL5/Experts' }), ' folder is already chosen.');
  });
}

// WebKit keeps showing what was on a canvas whose size is set to 0, which is how the chart library puts a layer away.
if (navigator.vendor.startsWith('Apple')) {
  const width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width')!;
  Object.defineProperty(HTMLCanvasElement.prototype, 'width', {
    ...width,
    set(this: HTMLCanvasElement, value: number) {
      const was = width.get!.call(this) as number;
      width.set!.call(this, value);
      if (!value !== !was) this.style.visibility = value ? '' : 'hidden';
    },
  });
}
