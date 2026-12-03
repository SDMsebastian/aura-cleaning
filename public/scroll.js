// Desktop wheel: one flick glides to the next (or previous) section. Inside a section taller than
// the screen the wheel scrolls normally until the next section's top comes into view.
const fine = matchMedia('(hover: hover) and (pointer: fine) and (min-width: 1024px)');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const tops = () => [...document.querySelectorAll('main > section:not([hidden]), footer.closing')]
  .map(el => Math.round(el.getBoundingClientRect().top + scrollY)); // sections pad their own top for the fixed nav

let busy = false, lastWheel = 0;
const ease = t => (t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
function glide(to) {
  const from = scrollY, dist = to - from, ms = Math.min(1000, 550 + Math.abs(dist) * .15), t0 = performance.now();
  busy = true;
  const step = now => {
    const p = Math.min(1, (now - t0) / ms);
    scrollTo({ top: from + dist * ease(p), behavior: 'instant' });
    if (p < 1) requestAnimationFrame(step);
    else { const wait = () => (performance.now() - lastWheel > 220 ? (busy = false) : setTimeout(wait, 60)); wait(); } // let trackpad momentum die out
  };
  requestAnimationFrame(step);
}

addEventListener('wheel', e => {
  lastWheel = performance.now();
  if (!fine.matches || calm.matches || e.ctrlKey || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
  if (e.target.closest?.('select, textarea, input, dialog, .nav__sheet')) return;
  if (busy) return e.preventDefault();
  const y = Math.round(scrollY), vh = innerHeight, list = tops();
  if (e.deltaY > 0) {
    const next = list.find(t => t > y + 2);
    if (next != null && next - y <= vh) { e.preventDefault(); glide(next); }
  } else {
    const prev = list.filter(t => t < y - 2).pop();
    if (prev != null && y - prev <= vh) { e.preventDefault(); glide(prev); }
  }
}, { passive: false });
