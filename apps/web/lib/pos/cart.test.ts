import type { Product } from '@durby/shared';
import { describe, expect, it } from 'vitest';
import { addProduct, type CartLine, changeLine, putBack } from './cart';

const product = (id: string, price = '6.90') => ({ id, name: id, price }) as Product;
const SOUP = product('soup');
const SALAD = product('salad');
const line = (p: Product, quantity: number, note = '', seat = '') => ({
  product: p,
  station: 'kitchen' as const,
  quantity,
  note,
  seat,
});
const cartOf = (...lines: ReturnType<typeof line>[]): CartLine[] => putBack([], lines);
const shown = (cart: readonly CartLine[]) =>
  cart.map((l) => [l.product.id, l.quantity, l.note, l.seat]);

describe('putting a refused order back into the cart', () => {
  it('adds up the same dish', () => {
    expect(shown(putBack(cartOf(line(SOUP, 1)), [line(SOUP, 3), line(SALAD, 2)]))).toEqual([
      ['soup', 4, '', ''],
      ['salad', 2, '', ''],
    ]);
  });

  it('keeps another note or seat on its own line', () => {
    const cart = putBack(cartOf(line(SOUP, 1)), [line(SOUP, 3, 'no nuts'), line(SOUP, 2, '', '4')]);
    expect(shown(cart)).toEqual([
      ['soup', 1, '', ''],
      ['soup', 3, 'no nuts', ''],
      ['soup', 2, '', '4'],
    ]);
    expect(new Set(cart.map((l) => l.key)).size).toBe(3);
  });

  it('adds up the same note and seat, spaces around them aside', () => {
    expect(
      shown(putBack(cartOf(line(SOUP, 1, 'no nuts ', '2')), [line(SOUP, 3, 'no nuts', '2')])),
    ).toEqual([['soup', 4, 'no nuts ', '2']]);
  });

  it('loses nothing above the most one line can hold', () => {
    expect(shown(putBack(cartOf(line(SOUP, 60)), [line(SOUP, 60)]))).toEqual([
      ['soup', 60, '', ''],
      ['soup', 60, '', ''],
    ]);
  });

  it("shows the cart's price for a dish that is in both", () => {
    const cart = putBack(cartOf(line(product('soup', '7.50'), 1)), [line(SOUP, 3, 'no nuts')]);
    expect(cart.map((l) => l.product.price)).toEqual(['7.50', '7.50']);
  });
});

describe('the cart', () => {
  it('adds a tapped dish to its line, also one with a note', () => {
    const cart = addProduct(cartOf(line(SOUP, 1, 'no nuts')), SOUP, 'kitchen');
    expect(shown(cart)).toEqual([['soup', 2, 'no nuts', '']]);
    expect(shown(addProduct(cart, SALAD, 'kitchen'))).toEqual([
      ['soup', 2, 'no nuts', ''],
      ['salad', 1, '', ''],
    ]);
  });

  it('adds a tapped dish with several lines to the one without note and seat', () => {
    const plain = cartOf(line(SOUP, 3, 'no nuts'), line(SOUP, 1));
    expect(shown(addProduct(plain, SOUP, 'kitchen'))).toEqual([
      ['soup', 3, 'no nuts', ''],
      ['soup', 2, '', ''],
    ]);
    const noted = cartOf(line(SOUP, 3, 'no nuts'), line(SOUP, 1, 'hot'));
    expect(shown(addProduct(noted, SOUP, 'kitchen'))).toEqual([
      ['soup', 3, 'no nuts', ''],
      ['soup', 1, 'hot', ''],
      ['soup', 1, '', ''],
    ]);
  });

  it('stops a line at 99', () => {
    expect(shown(addProduct(cartOf(line(SOUP, 99)), SOUP, 'kitchen'))).toEqual([
      ['soup', 99, '', ''],
    ]);
  });

  it('changes only the line meant, and removes it at zero', () => {
    const cart = cartOf(line(SOUP, 3, 'no nuts'), line(SOUP, 1));
    expect(shown(changeLine(cart, cart[1]!.key, { quantity: 0 }))).toEqual([
      ['soup', 3, 'no nuts', ''],
    ]);
    expect(shown(changeLine(cart, cart[0]!.key, { note: 'hot' }))).toEqual([
      ['soup', 3, 'hot', ''],
      ['soup', 1, '', ''],
    ]);
  });
});
