import type { Disposer } from '../core/lifecycle';
import { h } from './dom';

export type Snap = 'peek' | 'half' | 'full';
const ORDER: Snap[] = ['peek', 'half', 'full'];

/** Bottom sheet on phones, side panel from 900px. CSS owns the sizes; this owns the snapping. */
export class Sheet {
  #snap: Snap = 'peek';
  readonly #handle: HTMLButtonElement;

  constructor(private readonly root: HTMLElement, d: Disposer, private readonly onChange: () => void) {
    this.#handle = h('button', { class: 'handle', type: 'button', 'aria-label': 'Resize panel' });
    root.prepend(this.#handle);
    let drag: { y: number; height: number; moved: boolean } | null = null;
    d.listen(this.#handle, 'pointerdown', (e: PointerEvent) => {
      drag = { y: e.clientY, height: root.offsetHeight, moved: false };
      this.#handle.setPointerCapture(e.pointerId);
    });
    d.listen(this.#handle, 'pointermove', (e: PointerEvent) => {
      if (!drag) return;
      const dy = drag.y - e.clientY;
      if (Math.abs(dy) > 6) drag.moved = true;
      if (!drag.moved) return;
      root.classList.add('dragging');
      root.style.height = `${Math.max(90, Math.min(innerHeight * 0.92, drag.height + dy))}px`;
    });
    const end = () => {
      if (!drag) return;
      const { moved } = drag;
      drag = null;
      root.classList.remove('dragging');
      if (!moved) return;
      const f = root.offsetHeight / innerHeight;
      root.style.height = '';
      this.set(f < 0.38 ? 'peek' : f < 0.72 ? 'half' : 'full');
      this.#handle.addEventListener('click', (e) => e.stopImmediatePropagation(), { capture: true, once: true });
    };
    d.listen(this.#handle, 'pointerup', end);
    d.listen(this.#handle, 'pointercancel', end);
    d.listen(this.#handle, 'click', () => this.set(ORDER[(ORDER.indexOf(this.#snap) + 1) % 3]!));
    this.set('peek');
  }

  get snap() {
    return this.#snap;
  }

  set(s: Snap): void {
    this.#snap = s;
    this.root.dataset.snap = s;
    this.#handle.setAttribute('aria-expanded', String(s !== 'peek'));
    this.onChange();
  }
}
