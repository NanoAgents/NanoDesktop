import { describe, expect, it } from 'vitest';
import * as client from './nanoCloudClient';
import * as errors from './nanoCloudErrors';
import * as rich from './nanoCloudRichClient';
import * as richErrors from './nanoCloudRichErrors';

// Browser bundle: the codes and copy moved to pure modules; the native clients re-export them.
describe('pure Nano cloud error modules', () => {
  it('are the very symbols the native clients export', () => {
    expect(client.NANO_CLOUD_ERROR_COPY).toBe(errors.NANO_CLOUD_ERROR_COPY);
    expect(client.NanoCloudOperationError).toBe(errors.NanoCloudOperationError);
    expect(client.nanoCloudError).toBe(errors.nanoCloudError);
    expect(rich.NANO_CLOUD_RICH_ERROR_COPY).toBe(richErrors.NANO_CLOUD_RICH_ERROR_COPY);
    expect(rich.NanoCloudRichOperationError).toBe(richErrors.NanoCloudRichOperationError);
    expect(rich.nanoCloudRichError).toBe(richErrors.nanoCloudRichError);
    expect(rich.nanoCloudRichErrorCopy).toBe(richErrors.nanoCloudRichErrorCopy);
  });

  it('keep one error class whichever module decoded the refusal', () => {
    const refusal = errors.nanoCloudError(JSON.stringify({ code: 'stale-fence' }));
    expect(refusal).toBeInstanceOf(client.NanoCloudOperationError);
    expect(client.nanoCloudError(refusal)).toBe(refusal);
    expect(refusal.message).toBe(client.NANO_CLOUD_ERROR_COPY['stale-fence']);

    const busy = richErrors.nanoCloudRichError({ code: 'turn-busy' });
    expect(busy).toBeInstanceOf(rich.NanoCloudRichOperationError);
    expect(rich.nanoCloudRichError(busy)).toBe(busy);
    expect(busy.message).toBe(rich.NANO_CLOUD_RICH_ERROR_COPY['turn-busy']);
    // A conversations code keeps its conversations copy in the rich family.
    expect(richErrors.nanoCloudRichErrorCopy('stale-fence')).toBe(errors.NANO_CLOUD_ERROR_COPY['stale-fence']);
  });

  it('import no transport', async () => {
    const { readFile } = await import('node:fs/promises');
    for (const name of ['nanoCloudErrors.ts', 'nanoCloudRichErrors.ts']) {
      const text = await readFile(new URL(`./${name}`, import.meta.url), 'utf8');
      const imports = [...text.matchAll(/from '([^']+)'/g)].map((match) => match[1]);
      expect(imports.filter((path) => !path.startsWith('../../../../contracts/'))).toEqual(
        name === 'nanoCloudErrors.ts' ? ['./nanoCloudWire'] : ['./nanoCloudErrors', './nanoCloudRichWire'],
      );
    }
  });
});
