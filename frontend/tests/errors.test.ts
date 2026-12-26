import { ConvexError } from 'convex/values';
import { expect, test } from 'vitest';
import { requestError } from '../src/lib/errors';

const hidden = '[CONVEX M(coordination:submitNetwork)] [Request ID: d5e95437f4d72fc5] Server Error\n  Called by client';

test('a refused request shows the reason, not "Server Error"', () => {
  const refused = Object.assign(new ConvexError(hidden), { data: 'You already joined this campaign.' });
  expect(requestError(refused)).toBe('You already joined this campaign.');
  expect(requestError(new Error(hidden))).toBe('Something went wrong on the server. Try again. (Request d5e95437f4d72fc5)');
  expect(requestError(new Error('Choose an available clinic.'))).toBe('Choose an available clinic.');
  expect(requestError(undefined)).toBe('Request failed.');
});
