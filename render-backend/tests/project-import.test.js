import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { parseProjectPayload, seedProjects } from '../src/db/projects.js';

const source = fileURLToPath(new URL('../public/projects.json', import.meta.url));

function fixture(ids = []) {
  const projects = new Map(ids.map(id => [id, '原记录']));
  let imported = false;
  let pending;
  const client = {
    release: vi.fn(),
    async query(sql, params) {
      if (sql === 'BEGIN') pending = new Map();
      else if (sql.startsWith('INSERT INTO project_imports')) return { rowCount: imported ? 0 : 1 };
      else if (sql.startsWith('SELECT COUNT')) return { rows: [{ count: projects.size }] };
      else if (sql.startsWith('INSERT INTO projects')) {
        expect(sql).toContain('ON CONFLICT (id) DO NOTHING');
        if (projects.has(params[0])) return { rowCount: 0 };
        pending.set(params[0], params[1]);
        return { rowCount: 1 };
      } else if (sql === 'COMMIT') {
        pending.forEach((title, id) => projects.set(id, title));
        imported = true;
      } else if (sql !== 'ROLLBACK') throw new Error(sql);
    }
  };
  return { projects, client, connect: async () => client };
}

it('imports only missing embedded records on an existing site and respects deletions', async () => {
  const db = fixture(['unrelated', 'esp32-s3']);
  expect(await seedProjects(db, source)).toBe(2);
  expect([...db.projects.keys()]).toEqual(['unrelated', 'esp32-s3', 'tank-robot', 'maixcam-aiming']);
  expect(db.projects.get('esp32-s3')).toBe('原记录');
  db.projects.clear();
  expect(await seedProjects(db, source)).toBe(0);
  expect(db.projects.size).toBe(0);
});

it('rolls back a failed batch and seeds both sections on a fresh installation', async () => {
  const db = fixture();
  const query = db.client.query;
  db.client.query = vi.fn(async (sql, params) => {
    if (params?.[0] === 'esp32-s3') throw new Error('write failed');
    return query(sql, params);
  });
  await expect(seedProjects(db, source)).rejects.toThrow('write failed');
  expect(db.client.query).toHaveBeenCalledWith('ROLLBACK');
  expect(db.client.release).toHaveBeenCalledOnce();
  expect(db.projects.size).toBe(0);
  db.client.query = query;
  expect(await seedProjects(db, source)).toBe(6);
  expect(await seedProjects(db, source)).toBe(0);
});

it('validates the editable section, role, cover description and date range', () => {
  for (const fields of [{ portfolio: 'false' }, { role: 'a'.repeat(49) }, { imageAlt: 'a'.repeat(121) }, { year: 'a'.repeat(33) }]) {
    expect(parseProjectPayload({ title: '示例', ...fields }).error).toBeTruthy();
  }
});
