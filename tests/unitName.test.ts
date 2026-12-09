// Ship names on cards and lists: the variant's name, not "Warship" for every hull (client/forces.ts unitName).
import { describe, expect, it } from 'vitest';
import { unitName } from '../src/client/forces';
import type { Unit } from '../src/sim/types';

const ship = (variant?: string, type = 'warship') => ({ type, variant }) as unknown as Unit;

describe('unitName', () => {
  it('names a warship by its variant', () => {
    expect(unitName(ship('submarine'))).toBe('Submarine');
    expect(unitName(ship('destroyer'))).toBe('Destroyer');
    expect(unitName(ship('battleship'))).toBe('Battleship');
    expect(unitName(ship('carrier'))).toBe('Carrier');
  });
  it('keeps Warship for the standard hull and the plain names of other units', () => {
    expect(unitName(ship())).toBe('Warship');
    expect(unitName(ship(undefined, 'transportPlane'))).toBe('Cargo plane');
  });
});
