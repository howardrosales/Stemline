/**
 * JSON shapes of the shared song library. `server/library/` builds them and
 * `src/library/api.ts` reads them, so the compiler catches either side drifting.
 */

export interface LibrarySong {
  id: string;
  title: string;
  duration: number;
  bpm: number;
  stemCount: number;
  sizeBytes: number;
  downloads: number;
  createdAt: string;
  hidden: boolean;
  /** Sent to the owner only. */
  reports?: number;
}

/** `GET /api/library` */
export interface LibraryListing {
  songs: LibrarySong[];
  usedBytes: number;
  capBytes: number;
  maxSongBytes: number;
  isOwner: boolean;
}

/** `POST /api/library/uploads` */
export interface UploadTicket {
  id: string;
  token: string;
  chunkBytes: number;
}

/** Any failed request. */
export interface LibraryErrorBody {
  error: string;
  codeRequired?: boolean;
  ownerKeyRejected?: boolean;
}
