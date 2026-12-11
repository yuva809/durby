// @vitest-environment jsdom
import type { FloorPlanLayout } from '@durby/shared';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlanView, TableShapeBox } from './plan-canvas';

vi.mock('../../../app/labels-provider', async () =>
  (await import('../../../test/mocks')).labelsMock(),
);

afterEach(cleanup);

const label = () => screen.getByTestId('table-label');
const body = () => screen.getByTestId('table-body');

describe('a table at an angle (Feature C)', () => {
  it('turns a narrow table 90° and keeps its label upright, sized from the turned bounds', () => {
    render(
      <TableShapeBox
        shape="long"
        color="neutral"
        look={{ width: 40, height: 200, rotation: 90, seats: 6, chairs: true }}
      >
        <span>Long table</span>
      </TableShapeBox>,
    );
    expect(body().style.transform).toBe('rotate(90deg)');
    expect(screen.getByTestId('table-chairs').style.transform).toBe('rotate(90deg)');
    // Upright: no turn on the label, and it is 200 wide and 40 high around the same centre: 500% × 20% of the
    // unrotated 40 × 200 box, from -200% left and 40% top.
    const style = label().style;
    expect(style.transform).toBe('');
    expect(parseFloat(style.width)).toBeCloseTo(500);
    expect(parseFloat(style.height)).toBeCloseTo(20);
    expect(parseFloat(style.left)).toBeCloseTo(-200);
    expect(parseFloat(style.top)).toBeCloseTo(40);
  });

  it('draws one chair per seat, filled for the party, and none when told (compact)', () => {
    const { rerender } = render(
      <TableShapeBox
        shape="square"
        color="neutral"
        look={{ width: 80, height: 80, seats: 4, chairs: true, filled: 3 }}
      >
        T1
      </TableShapeBox>,
    );
    const chairs = [...screen.getByTestId('table-chairs').querySelectorAll<SVGRectElement>('rect')];
    expect(chairs).toHaveLength(4);
    expect(chairs.filter((c) => c.getAttribute('data-filled') === 'true')).toHaveLength(3);
    rerender(
      <TableShapeBox
        shape="square"
        color="neutral"
        look={{ width: 80, height: 80, seats: 4, chairs: false }}
      >
        T1
      </TableShapeBox>,
    );
    expect(screen.queryByTestId('table-chairs')).toBeNull();
  });
});

describe('an old (version 1) plan', () => {
  const OLD: FloorPlanLayout = {
    room: { width: 1000, height: 600 },
    tables: [
      {
        key: 't-1',
        x: 100,
        y: 100,
        width: 80,
        height: 160,
        tableId: null,
        create: { name: 'T1', seats: 4, shape: 'long' },
      },
    ],
    pieces: [{ key: 'bar-1', kind: 'bar', x: 0, y: 500, width: 300, height: 60 }],
  };

  it('draws every box where it was, with nothing turned', () => {
    render(
      <PlanView
        layout={OLD}
        label="Room"
        renderTable={(item) => (
          <TableShapeBox
            shape="long"
            color="neutral"
            look={{
              width: item.width,
              height: item.height,
              rotation: item.rotation,
              seats: 4,
              chairs: true,
            }}
          >
            T1
          </TableShapeBox>
        )}
      />,
    );
    const placed = screen.getByTestId('plan-table');
    expect([placed.style.left, placed.style.top, placed.style.width]).toEqual([
      '10%',
      `${(100 / 600) * 100}%`,
      '8%',
    ]);
    expect(body().style.transform).toBe('');
    expect(screen.getByTestId('table-chairs').style.transform).toBe('');
    expect(label().style).toMatchObject({
      left: '0%',
      top: '0%',
      width: '100%',
      height: '100%',
      transform: '',
    });
    const piece = screen.getByTestId('plan-piece');
    expect(piece.style.left).toBe('0%');
    expect(
      within(piece).getByText('Bar').closest('[data-rotation]')?.getAttribute('data-rotation'),
    ).toBe('0');
  });
});
