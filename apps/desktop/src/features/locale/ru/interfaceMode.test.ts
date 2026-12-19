import { expect, it } from 'vitest';
import { lookupRussian } from '../ruCatalog';
import { interfaceModeRu } from './interfaceMode';

it('wins over older entries with the same English text', () => {
  for (const [english, russian] of Object.entries(interfaceModeRu)) expect(lookupRussian(english), english).toBe(russian);
});
