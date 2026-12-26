import {describe, expect, it} from 'vitest';

import {customDataChanges, parseCustomValue, reservedField} from '../customData';
import {jsonEqual} from '../json';

describe('parseCustomValue', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['42', 42],
    ['-3.5', -3.5],
    // Codes and phone numbers keep their zeros, their plus sign and all their digits
    ['08001', '08001'],
    ['007', '007'],
    ['+34600111222', '+34600111222'],
    ['9007199254740993', '9007199254740993'],
    ['1e5', '1e5'],
    ['0x10', '0x10'],
    ['', ''],
    ['yes', 'yes'],
  ])('reads %j as %j', (text, value) => {
    expect(parseCustomValue(text)).toBe(value);
  });
});

describe('customDataChanges', () => {
  it('sends only what changed', () => {
    const saved = {code: '007', address: {city: 'Reus'}, plan: 'free'};
    expect(customDataChanges(saved, {code: '007', address: {city: 'Reus'}, plan: 'pro'})).toEqual({plan: 'pro'});
  });

  it('removes a field taken out or emptied with null', () => {
    expect(customDataChanges({plan: 'free', city: 'Reus'}, {city: ''})).toEqual({plan: null, city: null});
    expect(customDataChanges({plan: 'free'}, null)).toEqual({plan: null});
  });

  it('leaves out a new field without a value, which could be one the API has just added', () => {
    expect(customDataChanges({plan: 'free'}, {plan: 'free', score: ''})).toEqual({});
  });

  it('tells a changed type apart, and reads names of Object.prototype as plain names', () => {
    expect(customDataChanges({code: '7'}, {code: 7})).toEqual({code: 7});
    expect(customDataChanges(null, {constructor: 'x'})).toEqual({constructor: 'x'});
  });

  it('changes nothing for the same data', () => {
    expect(customDataChanges({a: null, b: ''}, {a: null, b: ''})).toEqual({});
  });
});

describe('reservedField', () => {
  it('names a field the API would ignore, but not one being removed', () => {
    expect(reservedField({plan: 'pro', email: 'x'})).toBe('email');
    expect(reservedField({plan: 'pro', id: null})).toBeUndefined();
    expect(reservedField(null)).toBeUndefined();
  });
});

describe('jsonEqual', () => {
  it('ignores the order of keys and reads undefined as absent', () => {
    expect(jsonEqual({a: 1, b: [1, {c: 2}]}, {b: [1, {c: 2}], a: 1, d: undefined})).toBe(true);
  });

  it.each([
    [{a: 1}, {a: '1'}],
    [
      [1, 2],
      [2, 1],
    ],
    [[], {}],
    [null, {}],
    [{a: null}, {}],
  ])('tells %j from %j', (a, b) => {
    expect(jsonEqual(a, b)).toBe(false);
  });
});
