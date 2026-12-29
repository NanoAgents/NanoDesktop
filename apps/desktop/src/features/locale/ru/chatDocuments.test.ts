import { describe, expect, it } from 'vitest';
import { lookupRussian } from '../ruCatalog';
import { CHAT_DOCUMENT_ERRORS } from '../../../host-api/chatDocumentsClient';
import { chatDocumentsRu } from './chatDocuments';

describe('Russian copy for the document viewer', () => {
  it('translates the host errors and keeps every placeholder', () => {
    for (const text of [...Object.values(CHAT_DOCUMENT_ERRORS), 'Document']) expect(lookupRussian(text), text).toBeDefined();
    for (const [key, value] of Object.entries(chatDocumentsRu)) {
      expect(value.match(/\{\d\}/g)?.sort() ?? [], key).toEqual(key.match(/\{\d\}/g)?.sort() ?? []);
    }
  });
});
