// Pictures of the chart: download, copy, or only a selected part.
import { registerWidgetAction } from '@luxalgo/vela/plugin';
import { app } from './app.ts';
import { el, openMenu, saveFile } from './dom.ts';

const toBlob = (c: HTMLCanvasElement) => new Promise<Blob>((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error('No image'))), 'image/png'));
async function canvasOf(url: string): Promise<HTMLCanvasElement> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = el<HTMLCanvasElement>('canvas', { width: img.width, height: img.height });
  c.getContext('2d')!.drawImage(img, 0, 0);
  return c;
}
/** Every chart on screen in one picture. */
export async function wholePicture(): Promise<HTMLCanvasElement> {
  const url = app.ws.screenshot();
  if (!url) throw new Error('No image');
  return canvasOf(url);
}
const name = () => `${app.symbol} ${app.cell.timeframe} ${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.png`;
async function download(c: HTMLCanvasElement): Promise<void> { saveFile(name(), await toBlob(c)); }
export async function copyPicture(c: HTMLCanvasElement): Promise<void> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': toBlob(c) })]);
    app.toast('The picture is copied.', 'success');
  } catch {
    await download(c);
    app.toast('This browser does not allow copying pictures, so it was downloaded.');
  }
}

/** Lets the person drag a rectangle over the charts. */
export async function selectPart(): Promise<{ canvas: HTMLCanvasElement; box: DOMRect } | null> {
  const whole = await wholePicture(), frame = gridBox();
  const cover = el('div', { class: 'p-cover', tabIndex: -1 }), box = el('div', { class: 'p-cut' }), hint = el('p', {}, 'Drag over the part you want. Esc cancels.');
  cover.append(hint, box);
  app.ws.root.append(cover);
  cover.focus();
  return new Promise((done) => {
    const end = (r: { canvas: HTMLCanvasElement; box: DOMRect } | null) => { cover.remove(); done(r); };
    cover.onkeydown = (e) => { if (e.key === 'Escape') end(null); };
    cover.onpointerdown = (e) => {
      const x = e.clientX, y = e.clientY;
      hint.hidden = true;
      cover.setPointerCapture(e.pointerId);
      const rect = (m: PointerEvent) => new DOMRect(Math.min(x, m.clientX), Math.min(y, m.clientY), Math.abs(m.clientX - x), Math.abs(m.clientY - y));
      cover.onpointermove = (m) => { const r = rect(m); Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` }); };
      cover.onpointerup = (m) => {
        const r = rect(m), k = whole.width / frame.width;
        if (r.width < 8 || r.height < 8) return end(null);
        const canvas = el<HTMLCanvasElement>('canvas', { width: Math.round(r.width * k), height: Math.round(r.height * k) });
        const c = canvas.getContext('2d')!;
        c.fillStyle = app.theme.ground;
        c.fillRect(0, 0, canvas.width, canvas.height);
        c.drawImage(whole, -(r.x - frame.x) * k, -(r.y - frame.y) * k);
        end({ canvas, box: r });
      };
    };
  });
}
/** The area that the whole picture covers. */
export function gridBox(): DOMRect {
  const boxes = app.ws.cells().map((c) => c.host.getBoundingClientRect());
  const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
  return new DOMRect(x, y, Math.max(...boxes.map((b) => b.right)) - x, Math.max(...boxes.map((b) => b.bottom)) - y);
}
const attempt = (work: () => Promise<unknown>) => void work().catch(() => app.toast('The picture could not be made.', 'error'));

registerWidgetAction({
  id: 'screenshot', target: 'topbar', align: 'right', icon: 'camera', iconOnly: true, label: 'Take a picture',
  run: (ctx) => {
    const at = ctx.host.querySelector<HTMLElement>('[data-action-id="screenshot"], [data-id="screenshot"], [aria-label="Take a picture"]') ?? ctx.host;
    openMenu(at, [
      { id: 'download', label: 'Download picture', run: () => attempt(async () => download(await wholePicture())) },
      { id: 'copy', label: 'Copy picture', run: () => attempt(async () => copyPicture(await wholePicture())) },
      { id: 'part', label: 'Copy a part…', separatorBefore: true, run: () => attempt(async () => { const p = await selectPart(); if (p) await copyPicture(p.canvas); }) },
      { id: 'part-save', label: 'Download a part…', run: () => attempt(async () => { const p = await selectPart(); if (p) await download(p.canvas); }) },
    ]);
  },
});
