import { ORDER_LINE_MAX_QUANTITY, type PrepStation, type Product } from '@durby/shared';
import type { QueuedLine } from '../offline/queue-db';

/**
 * A line of a table's cart. A dish can have several: one per note and seat, after a refused order went back into the
 * cart (docs/modules/pos.md → Offline orders).
 */
export interface CartLine extends QueuedLine {
  /** Tells lines of the same dish apart on this page. */
  key: number;
}

const nextKey = (cart: readonly CartLine[]) => Math.max(0, ...cart.map((l) => l.key)) + 1;
const isPlain = (l: QueuedLine) => l.note.trim() === '' && l.seat.trim() === '';

/** One more of a dish tapped in the menu: on its only line, or of several on the one without note and seat. */
export function addProduct(
  cart: readonly CartLine[],
  product: Product,
  station: PrepStation,
): CartLine[] {
  const own = cart.filter((l) => l.product.id === product.id);
  const plain = own.filter(isPlain);
  const target =
    own.length === 1
      ? own[0]
      : (plain.find((l) => l.quantity < ORDER_LINE_MAX_QUANTITY) ?? plain[0]);
  if (!target) {
    return [...cart, { key: nextKey(cart), product, station, quantity: 1, note: '', seat: '' }];
  }
  return changeLine(cart, target.key, {
    quantity: Math.min(target.quantity + 1, ORDER_LINE_MAX_QUANTITY),
  });
}

export function changeLine(
  cart: readonly CartLine[],
  key: number,
  patch: Partial<Omit<CartLine, 'key'>>,
): CartLine[] {
  return cart.map((l) => (l.key === key ? { ...l, ...patch } : l)).filter((l) => l.quantity > 0);
}

/**
 * A refused order's lines back into the cart, on top of what is there. Same dish, note and seat add up; anything else
 * gets its own line, so no dish is lost and no note reaches another guest's plate.
 */
export function putBack(cart: readonly CartLine[], lines: readonly QueuedLine[]): CartLine[] {
  let next = [...cart];
  for (const line of lines) {
    const same = next.find(
      (l) =>
        l.product.id === line.product.id &&
        l.note.trim() === line.note.trim() &&
        l.seat.trim() === line.seat.trim() &&
        l.quantity + line.quantity <= ORDER_LINE_MAX_QUANTITY,
    );
    if (same) {
      next = changeLine(next, same.key, { quantity: same.quantity + line.quantity });
    } else {
      // The cart's product is the newer one: its price is what the api will charge.
      const product = cart.find((l) => l.product.id === line.product.id)?.product ?? line.product;
      next = [...next, { ...line, product, key: nextKey(next) }];
    }
  }
  return next;
}
