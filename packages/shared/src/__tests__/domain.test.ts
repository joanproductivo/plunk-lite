import {describe, expect, it} from 'vitest';

import {DomainSchemas} from '../schemas/index.js';

const projectId = '7f1c2b5e-4a3d-4c8e-9b1a-2d3e4f5a6b7c';

describe('DomainSchemas.create', () => {
  it('trims and lowercases the domain', () => {
    expect(DomainSchemas.create.parse({projectId, domain: '  News.Example.COM '}).domain).toBe('news.example.com');
  });

  it('still refuses what is not a domain', () => {
    for (const domain of ['not a domain', '  ', ' a ', `${'a'.repeat(250)}.com`]) {
      expect(DomainSchemas.create.safeParse({projectId, domain}).success).toBe(false);
    }
  });
});
