type ReturnPoint = { x: number; y: number; focus: string | null };
type Points = Record<string, ReturnPoint>;
const key = 'daiboon:dashboard:return-points';
let memory: Points = {};

function points() {
  try {
    return JSON.parse(sessionStorage.getItem(key) || '{}') as Points;
  } catch {
    return memory;
  }
}

export function rememberView(route: string, element: Element | null) {
  const anchor = element?.closest<HTMLAnchorElement>('.hook-dashboard a[href]');
  const stored = points();
  memory = Object.fromEntries(Object.entries(stored).filter(([path]) => path !== route).slice(-11));
  memory[route] = { x: window.scrollX, y: window.scrollY, focus: anchor?.getAttribute('href') || null };
  try { sessionStorage.setItem(key, JSON.stringify(memory)); } catch { /* Keep the in-memory snapshot. */ }
}

export function restoreView(route: string) {
  const point = points()[route];
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
  if (point.focus) {
    const anchor = Array.from(document.querySelectorAll<HTMLAnchorElement>('.hook-dashboard a[href]'))
      .find((item) => item.getAttribute('href') === point.focus);
    anchor?.focus({ preventScroll: true });
  }
  window.scrollTo({ left: point.x, top: point.y, behavior: 'instant' });
}
