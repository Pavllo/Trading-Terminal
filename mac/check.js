//// demo 5
sessionStorage.setItem('pulse.demo', '1'); setTimeout(() => location.reload(), 50);
return navigator.userAgent;
//// facts 1
window.bad = []; addEventListener('error', (e) => bad.push(e.message)); addEventListener('unhandledrejection', (e) => bad.push(String(e.reason)));
const mac = window.webkit?.messageHandlers?.pulse, hello = mac ? await mac.postMessage({ kind: 'hello' }) : null;
return JSON.stringify({ version: (await (await fetch('/api/app')).json()).version, hello, secure: isSecureContext, clipboard: !!navigator.clipboard, speech: 'webkitSpeechRecognition' in window, fullscreen: document.fullscreenEnabled, size: [innerWidth, innerHeight, devicePixelRatio], candles: pulse.cell.chart.orchestrator.bars.length });
//// draw 1
const at = pulse.cell.chart.orchestrator.bars.at(-1);
const made = pulse.cell.chart.drawings.add('hline', { paneId: 'price', anchors: [{ time: at.time, price: at.close - 0.0005 }] });
return `${made?.id}, kept before: ${Object.keys(localStorage).join()}`;
//// footprint 2.5
pulse.cell.setPriceStyle('footprint'); const bars = pulse.cell.chart.orchestrator.bars; pulse.cell.chart.setVisibleRange({ from: bars.at(-9).time, to: bars.at(-1).time + 9e5 });
return pulse.cell.priceStyle;
//// tpo 2.5
pulse.cell.setPriceStyle('tpo'); const bars = pulse.cell.chart.orchestrator.bars; pulse.cell.chart.setVisibleRange({ from: bars.at(-120).time, to: bars.at(-1).time + 36e5 });
return pulse.cell.priceStyle;
//// pine 5
pulse.cell.setPriceStyle('candles'); pulse.ws.context().togglePanel('pulse.pine', true);
await new Promise((r) => setTimeout(r, 600));
document.querySelector('.p-pine .name').click();
await new Promise((r) => setTimeout(r, 400));
[...document.querySelectorAll('[role=menuitem]')].find((e) => e.textContent.trim() === 'New strategy').click();
await new Promise((r) => setTimeout(r, 400));
[...document.querySelectorAll('.p-pine button')].find((b) => b.textContent.trim() === 'Add to chart' || b.textContent.trim() === 'Update on chart').click();
return 'started';
//// pineresult 0.5
return document.querySelector('.p-pine .out').innerText.replace(/\s+/g, ' ').slice(0, 300);
//// order 1
pulse.ws.context().togglePanel('pulse.order', true);
return true;
//// quant 1
pulse.ws.context().togglePanel('pulse.quant', true);
return true;
//// journal 1
pulse.ws.context().togglePanel('pulse.journal', true);
return true;
//// replay 1.5
pulse.ws.context().togglePanel('pulse.watchlist', true);
const b = pulse.cell.chart.orchestrator.bars, all = b.length;
await pulse.ws.replay.start({ from: b[b.length - 60].time });
for (let i = 0; i < 10; i++) { pulse.ws.replay.step(); await new Promise((r) => setTimeout(r, 40)); }
return `${all} candles, ${pulse.cell.chart.orchestrator.bars.length} in replay`;
//// sixteen 5
pulse.ws.replay.stop(); await new Promise((r) => setTimeout(r, 1000));
pulse.ws.setLayout('g4x4');
return pulse.ws.cells().length;
//// one 2
const filled = pulse.ws.cells().filter((c) => c.chart.orchestrator.bars.length > 100).length;
pulse.ws.setLayout('1');
return `${filled} with candles`;
//// picture 2
[...document.querySelectorAll('button')].find((b) => /picture|screenshot/i.test(b.getAttribute('aria-label') ?? b.title)).click();
await new Promise((r) => setTimeout(r, 400));
[...document.querySelectorAll('[role=menuitem]')].find((e) => e.textContent.trim().startsWith('Download picture')).click();
return true;
//// bridge 2
Object.assign(document.createElement('a'), { href: '/PulseBridge.mq5', download: '' }).click();
return true;
//// window 2
window.other = open('/?workspace=none', '_blank');
return !!window.other;
//// closewindow 1
other.close();
return true;
//// hide 1
window.seen = []; window.off = pulse.market.watch('EURUSD', () => seen.push(Date.now()));
return document.visibilityState;
//// counting 50
return document.visibilityState;
//// hidden 0.2
off(); const gaps = seen.slice(1).map((t, i) => t - seen[i]);
return `${document.visibilityState}, ${seen.length} prices in ${Math.round((seen.at(-1) - seen[0]) / 1000)} s, longest gap ${Math.max(...gaps)} ms`;
//// show 1
return document.visibilityState;
//// errors 0.2
return JSON.stringify(bad);
