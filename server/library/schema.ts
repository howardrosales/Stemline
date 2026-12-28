import { customType, integer, pgTable, primaryKey, real, text, timestamp } from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const librarySongs = pgTable('library_songs', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  duration: real('duration').notNull(),
  bpm: real('bpm').notNull(),
  stemCount: integer('stem_count').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  /** 'uploading' until every chunk has arrived and the bundle passed validation. */
  status: text('status').notNull().default('uploading'),
  /** SHA-256 of the audio only, so renaming a song does not sneak in a duplicate. */
  audioHash: text('audio_hash'),
  uploadToken: text('upload_token').notNull(),
  downloads: integer('downloads').notNull().default(0),
  /** Hashed addresses of people who reported the song, comma separated. */
  reporters: text('reporters').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const libraryChunks = pgTable(
  'library_chunks',
  {
    songId: text('song_id')
      .notNull()
      .references(() => librarySongs.id, { onDelete: 'cascade' }),
    idx: integer('idx').notNull(),
    data: bytea('data').notNull(),
  },
  (t) => [primaryKey({ columns: [t.songId, t.idx] })]
);

/** Run on first use so a fresh Cloud SQL database needs no manual setup. Never drops data. */
export const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS library_songs (
    id text PRIMARY KEY,
    title text NOT NULL,
    duration real NOT NULL,
    bpm real NOT NULL,
    stem_count integer NOT NULL,
    size_bytes integer NOT NULL,
    status text NOT NULL DEFAULT 'uploading',
    audio_hash text,
    upload_token text NOT NULL,
    downloads integer NOT NULL DEFAULT 0,
    reporters text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS library_chunks (
    song_id text NOT NULL REFERENCES library_songs(id) ON DELETE CASCADE,
    idx integer NOT NULL,
    data bytea NOT NULL,
    PRIMARY KEY (song_id, idx)
  )`,
];
