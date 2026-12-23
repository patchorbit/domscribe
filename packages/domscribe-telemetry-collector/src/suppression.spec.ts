import { hideSmallCounts } from './suppression.js';

describe('hideSmallCounts', () => {
  it('should hide counts from 1 to 9 and keep 10', () => {
    expect(hideSmallCounts({ active: 10, new: 9 })).toEqual({
      active: 10,
      new: '<10',
    });
  });

  it('should hide the next smallest value when subtraction would reveal one', () => {
    const counts = {
      active: 100,
      'os#linux': 65,
      'os#macos': 30,
      'os#other': 5,
    };

    expect(hideSmallCounts(counts)).toEqual({
      active: 100,
      'os#linux': 65,
      'os#macos': '<10',
      'os#other': '<10',
    });
  });

  it.each([
    ['1 each', 1],
    ['9 each', 9],
  ])('should hide one more when two hidden values must be %s', (_name, n) => {
    const counts = {
      active: 100 + 2 * n,
      'node#20': n,
      'node#22': n,
      'node#24': 40,
      'node#26': 60,
    };

    expect(hideSmallCounts(counts)).toMatchObject({
      'node#24': '<10',
      'node#26': 60,
    });
  });

  it('should hide no more when two small values already hide each other', () => {
    const counts = { active: 60, 'os#linux': 50, 'os#macos': 7, 'os#other': 3 };

    expect(hideSmallCounts(counts)).toMatchObject({ 'os#linux': 50 });
  });

  it('should also hide a value tied with the next smallest', () => {
    // Otherwise 19 hidden with nothing hidden above 10 can only be 9 and 10.
    const counts = {
      active: 29,
      'os#linux': 10,
      'os#macos': 10,
      'os#other': 9,
    };

    expect(hideSmallCounts(counts)).toEqual({
      active: 29,
      'os#linux': '<10',
      'os#macos': '<10',
      'os#other': '<10',
    });
  });

  it('should keep other values of a field whose values overlap', () => {
    // One report can name several agents, so they do not add up to the total.
    const counts = { active: 60, 'agent#codex': 50, 'agent#cursor': 5 };

    expect(hideSmallCounts(counts)).toEqual({
      active: 60,
      'agent#codex': 50,
      'agent#cursor': '<10',
    });
  });
});
