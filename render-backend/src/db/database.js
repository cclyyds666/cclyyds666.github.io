import pg from 'pg';

const { Pool } = pg;

/**
 * 创建 Neon (PostgreSQL) 连接池并执行表结构迁移。
 * @param {string} [connectionString=process.env.DATABASE_URL]
 * @returns {{ pool: pg.Pool, migrate: () => Promise<void>, close: () => Promise<void> }}
 */
export function createDatabase(connectionString) {
  const url = connectionString || process.env.DATABASE_URL;

  if (!url) {
    throw new Error(
      'DATABASE_URL 环境变量未设置。请设置 DATABASE_URL 指向 Neon PostgreSQL 数据库。'
    );
  }

  const pool = new Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  });

  /**
   * 执行表结构迁移（建表 + 索引）。
   * 使用 IF NOT EXISTS，多次调用安全。
   */
  async function migrate() {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(`
        CREATE TABLE IF NOT EXISTS users (
          id SERIAL PRIMARY KEY,
          username TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          password_salt TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await client.query(`
        CREATE TABLE IF NOT EXISTS posts (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await client.query(`
        CREATE TABLE IF NOT EXISTS messages (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          content TEXT NOT NULL,
          approved INTEGER NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      // 索引（IF NOT EXISTS 对索引无效，用 DO 块保护）
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_posts_created_at') THEN
            CREATE INDEX idx_posts_created_at ON posts(created_at DESC, id DESC);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_posts_user_id') THEN
            CREATE INDEX idx_posts_user_id ON posts(user_id);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_messages_approved_created_at') THEN
            CREATE INDEX idx_messages_approved_created_at ON messages(approved, created_at DESC, id DESC);
          END IF;
        END;
        $$;
      `);

      // nickname / avatar_url 列迁移（DO 块保护，避免重复列错误）
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'nickname') THEN
            ALTER TABLE users ADD COLUMN nickname TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'avatar_url') THEN
            ALTER TABLE users ADD COLUMN avatar_url TEXT;
          END IF;
        END;
        $$;
      `);

      // visits 表（访问量统计）
      await client.query(`
        CREATE TABLE IF NOT EXISTS visits (
          id SERIAL PRIMARY KEY,
          ip_hash TEXT NOT NULL,
          path TEXT NOT NULL,
          visited_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      // projects 表（首页项目展示，可在 /manage 后台维护）
      await client.query(`
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          glyph TEXT NOT NULL DEFAULT '',
          accent TEXT NOT NULL DEFAULT 'teal',
          featured BOOLEAN NOT NULL DEFAULT FALSE,
          status TEXT NOT NULL DEFAULT '',
          year TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          tags JSONB NOT NULL DEFAULT '[]'::jsonb,
          link TEXT NOT NULL DEFAULT '',
          repo TEXT NOT NULL DEFAULT '',
          image TEXT NOT NULL DEFAULT '',
          detail TEXT NOT NULL DEFAULT '',
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await client.query(`
        ALTER TABLE projects
          ADD COLUMN IF NOT EXISTS portfolio BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS image_alt TEXT NOT NULL DEFAULT '';
        CREATE TABLE IF NOT EXISTS project_imports (
          name TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      // project_photos 表（项目图集，随项目级联删除）
      await client.query(`
        CREATE TABLE IF NOT EXISTS project_photos (
          id SERIAL PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          caption TEXT NOT NULL DEFAULT '',
          alt TEXT NOT NULL DEFAULT '',
          mime TEXT NOT NULL DEFAULT 'image/jpeg',
          data BYTEA NOT NULL,
          thumb_mime TEXT NOT NULL DEFAULT 'image/jpeg',
          thumb_data BYTEA,
          width INTEGER NOT NULL DEFAULT 0,
          height INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_project_photos_project') THEN
            CREATE INDEX idx_project_photos_project ON project_photos(project_id, sort_order, id);
          END IF;
        END;
        $$;
      `);

      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_visits_visited_at') THEN
            CREATE INDEX idx_visits_visited_at ON visits(visited_at DESC);
          END IF;
        END;
        $$;
      `);

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 关闭连接池（应用退出时调用）。
   */
  async function close() {
    await pool.end();
  }

  return { pool, migrate, close };
}
