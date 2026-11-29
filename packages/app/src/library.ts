import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { quoteSchema } from './migrations.js';

export interface Folder {
  id: string;
  title: string;
}

/** Recent views kept per user. */
const RECENT_KEEP = 20;

const isFkViolation = (err: unknown) => (err as { code?: string }).code === '23503';
const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === '23505';

/**
 * Folders, which folder each dashboard is in, and each user's stars and recent views. Dashboards
 * themselves stay in store-postgres' table; these rows refer to them by uid.
 */
export function libraryStore(pool: pg.Pool, schema: string) {
  const s = quoteSchema(schema);

  return {
    /** Everything the home page needs for one user. */
    async forUser(userId: string) {
      const [folders, placement, stars, recent] = await Promise.all([
        pool.query<Folder>(`SELECT id, title FROM ${s}.folders ORDER BY lower(title)`),
        pool.query<{ uid: string; folder_id: string }>(`SELECT uid, folder_id FROM ${s}.dashboard_folders`),
        pool.query<{ uid: string }>(`SELECT uid FROM ${s}.stars WHERE user_id = $1 ORDER BY created_at`, [userId]),
        pool.query<{ uid: string }>(`SELECT uid FROM ${s}.recent WHERE user_id = $1 ORDER BY viewed_at DESC LIMIT 10`, [userId]),
      ]);
      return {
        folders: folders.rows,
        placement: Object.fromEntries(placement.rows.map((r) => [r.uid, r.folder_id])),
        starred: stars.rows.map((r) => r.uid),
        recent: recent.rows.map((r) => r.uid),
      };
    },

    /** Undefined when another folder has that title. */
    async createFolder(title: string): Promise<Folder | undefined> {
      try {
        const { rows } = await pool.query<Folder>(`INSERT INTO ${s}.folders (id, title) VALUES ($1, $2) RETURNING id, title`, [
          randomBytes(9).toString('base64url'),
          title,
        ]);
        return rows[0];
      } catch (err) {
        if (isUniqueViolation(err)) return undefined;
        throw err;
      }
    },

    /** 'missing' | 'taken' | the folder. */
    async renameFolder(id: string, title: string): Promise<Folder | 'missing' | 'taken'> {
      try {
        const { rows } = await pool.query<Folder>(`UPDATE ${s}.folders SET title = $2 WHERE id = $1 RETURNING id, title`, [id, title]);
        return rows[0] ?? 'missing';
      } catch (err) {
        if (isUniqueViolation(err)) return 'taken';
        throw err;
      }
    },

    /** Only an empty folder can go. */
    async deleteFolder(id: string): Promise<'deleted' | 'missing' | 'not-empty'> {
      try {
        const { rowCount } = await pool.query(`DELETE FROM ${s}.folders WHERE id = $1`, [id]);
        return rowCount ? 'deleted' : 'missing';
      } catch (err) {
        if (isFkViolation(err)) return 'not-empty';
        throw err;
      }
    },

    /** folderId null takes it out of any folder. False when the dashboard or folder does not exist. */
    async placeDashboard(uid: string, folderId: string | null): Promise<boolean> {
      try {
        if (folderId === null) {
          await pool.query(`DELETE FROM ${s}.dashboard_folders WHERE uid = $1`, [uid]);
          const { rowCount } = await pool.query(`SELECT 1 FROM ${s}.dashboards WHERE uid = $1`, [uid]);
          return rowCount === 1;
        }
        await pool.query(
          `INSERT INTO ${s}.dashboard_folders (uid, folder_id) VALUES ($1, $2) ON CONFLICT (uid) DO UPDATE SET folder_id = excluded.folder_id`,
          [uid, folderId],
        );
        return true;
      } catch (err) {
        if (isFkViolation(err)) return false;
        throw err;
      }
    },

    /** False when the dashboard does not exist. */
    async star(userId: string, uid: string, on: boolean): Promise<boolean> {
      try {
        if (on) {
          await pool.query(`INSERT INTO ${s}.stars (user_id, uid) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, uid]);
        } else {
          await pool.query(`DELETE FROM ${s}.stars WHERE user_id = $1 AND uid = $2`, [userId, uid]);
        }
        return true;
      } catch (err) {
        if (isFkViolation(err)) return false;
        throw err;
      }
    },

    /** Records a view and keeps the user's latest RECENT_KEEP. False when the dashboard does not exist. */
    async viewed(userId: string, uid: string): Promise<boolean> {
      try {
        await pool.query(
          `WITH v AS (
             INSERT INTO ${s}.recent (user_id, uid) VALUES ($1, $2)
             ON CONFLICT (user_id, uid) DO UPDATE SET viewed_at = now()
           )
           DELETE FROM ${s}.recent WHERE user_id = $1 AND uid <> $2 AND uid NOT IN (
             SELECT uid FROM ${s}.recent WHERE user_id = $1 AND uid <> $2 ORDER BY viewed_at DESC LIMIT ${RECENT_KEEP - 1}
           )`,
          [userId, uid],
        );
        return true;
      } catch (err) {
        if (isFkViolation(err)) return false;
        throw err;
      }
    },
  };
}
