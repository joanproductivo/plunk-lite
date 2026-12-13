import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

import {beforeEach, describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';

const [update, remove] = readFileSync(
  fileURLToPath(
    new URL(
      '../../../../../packages/db/prisma/migrations/20261213120000_plunk_lite_lowercase_domains/migration.sql',
      import.meta.url,
    ),
  ),
  'utf8',
)
  .split(';')
  .filter(statement => /UPDATE|DELETE/.test(statement));

/**
 * Plunk Lite: domains become lowercase. When no row of one is, in any project, one takes that name;
 * the rest of its project go, and those of other projects stay as they were.
 */
describe('lowercase domains migration', () => {
  const prisma = getPrismaClient();
  let projects: Record<'A' | 'B' | 'C', string>;

  beforeEach(async () => {
    const [a, b, c] = [
      await factories.createProject(),
      await factories.createProject(),
      await factories.createProject(),
    ];
    projects = {A: a.id, B: b.id, C: c.id};
  });

  const migrate = async () => [await prisma.$executeRawUnsafe(update!), await prisma.$executeRawUnsafe(remove!)];

  it('leaves each domain with a row in lowercase, and nothing to do on a second run', async () => {
    // [row, project, domain, verified, age in days]
    const rows: [string, 'A' | 'B' | 'C', string, boolean, number][] = [
      ['plain', 'A', 'plain.com', true, 5],
      ['capitals', 'A', 'Capitals.com', true, 5],
      ['spaces', 'A', ' spaces.com ', true, 5],
      // The same project with the lowercase one: that one stays, though it is newer and not verified
      ['same-old', 'A', 'Same.com', true, 9],
      ['same-lower', 'A', 'same.com', false, 1],
      // The same project without it: the verified one stays
      ['two-old', 'A', 'Two.com', false, 9],
      ['two-verified', 'A', 'TWO.com', true, 1],
      // Two projects without it: the verified one takes the name
      ['cross-old', 'A', 'Cross.com', false, 9],
      ['cross-verified', 'B', 'CROSS.com', true, 1],
      // Two projects, one with it already
      ['shared', 'B', 'shared.com', true, 1],
      ['shared-other', 'C', 'Shared.com', true, 9],
    ];
    await prisma.domain.createMany({
      data: rows.map(([id, project, domain, verified, age]) => ({
        id,
        projectId: projects[project],
        domain,
        verified,
        createdAt: new Date(Date.now() - age * 86_400_000),
      })),
    });

    expect(await migrate()).toEqual([4, 2]);

    const left = await prisma.domain.findMany({select: {id: true, domain: true}});
    expect(Object.fromEntries(left.map(row => [row.id, row.domain]))).toEqual({
      'plain': 'plain.com',
      'capitals': 'capitals.com',
      'spaces': 'spaces.com',
      'same-lower': 'same.com',
      'two-verified': 'two.com',
      'cross-old': 'Cross.com',
      'cross-verified': 'cross.com',
      'shared': 'shared.com',
      'shared-other': 'Shared.com',
    });
    expect(await migrate()).toEqual([0, 0]);
  });
});
