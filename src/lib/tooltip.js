const SELECTOR = '[data-tip]';
const SHOW_DELAY = 180;

let tip = null;
let active = null;
let timer = null;
let ready = false;

function ensureTip() {
  if (tip) return tip;
  tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  document.body.append(tip);
  return tip;
}

function hide() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (active) {
    active.removeAttribute('aria-describedby');
    active = null;
  }
  if (tip) tip.classList.remove('show');
}

function place(target) {
  const text = target.dataset.tip || '';
  if (!text || !target.isConnected) return;
  const el = ensureTip();
  el.textContent = text;
  el.classList.add('show');
  const rect = target.getBoundingClientRect();
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  const pad = 8;
  const left = Math.max(pad, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - pad));
  let top = rect.top - height - 6;
  if (top < pad) top = Math.min(rect.bottom + 6, window.innerHeight - height - pad);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(Math.max(pad, top))}px`;
  target.setAttribute('aria-describedby', 'xvd-tooltip');
  el.id = 'xvd-tooltip';
}

function schedule(target) {
  if (active === target) return;
  hide();
  active = target;
  timer = setTimeout(() => {
    timer = null;
    if (active === target) place(target);
  }, SHOW_DELAY);
}

function targetOf(node) {
  return node instanceof Element ? node.closest(SELECTOR) : null;
}

export function initTooltips() {
  if (ready) return;
  ready = true;

  document.addEventListener('mouseover', (event) => {
    const target = targetOf(event.target);
    if (!target || target === active) return;
    if (active && active.contains(event.relatedTarget)) return;
    schedule(target);
  });

  document.addEventListener('mouseout', (event) => {
    const target = targetOf(event.target);
    if (!target) return;
    if (event.relatedTarget && target.contains(event.relatedTarget)) return;
    if (active === target) hide();
  });

  document.addEventListener('focusin', (event) => {
    const target = targetOf(event.target);
    if (!target) return;
    if (event.target.matches('input:not([type="checkbox"]), textarea, select')) return;
    if (typeof event.target.matches === 'function' && !event.target.matches(':focus-visible')) return;
    schedule(target);
  });

  document.addEventListener('focusout', (event) => {
    const target = targetOf(event.target);
    if (target && active === target) hide();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide();
  });

  document.addEventListener('scroll', hide, true);
  document.addEventListener('pointerdown', hide, true);
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
}
